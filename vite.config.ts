import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { execFile, execFileSync } from "node:child_process";
import path from "node:path";
import packageJson from "./package.json" with { type: "json" };

/**
 * The client build. `vite build` writes a static site to `build/`, and the
 * Rust server serves it (`COUNTERPOISE_STATIC_DIR`). `vite` serves the same
 * client for development on port 3000 and sends `/api` to the Rust server.
 */

/**
 * The Rust server that the dev proxy sends `/api` to. A shell variable wins,
 * then the `.env` files of `envDir` (as `proxy.ts` of the Next server read it
 * after Next loaded them), then the default port.
 */
export function rustApiTarget(mode: string, envDir: string): string {
  return loadEnv(mode, envDir, "").RUST_API_URL || "http://127.0.0.1:4000";
}

/** The public pages of the page gate in `rust-api/server/src/security.rs`. */
const PUBLIC_PAGES = new Set(["/login", "/register"]);

/**
 * Development only: send a page request without a session cookie to /login,
 * as the page gate of the Rust server does in production. Without this, a
 * signed-out page loads and each API call fails with 401.
 */
function devPageGate(): Plugin {
  return {
    name: "counterpoise-dev-page-gate",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const accept = request.headers.accept ?? "";
        const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
        const isPageRequest =
          request.method === "GET" && accept.includes("text/html") && !pathname.startsWith("/api/");
        const hasSession = /(?:^|;\s*)counterpoise_session=[^;]+/.test(request.headers.cookie ?? "");
        if (isPageRequest && !PUBLIC_PAGES.has(pathname) && !hasSession) {
          response.statusCode = 307;
          response.setHeader("Location", "/login");
          response.end();
          return;
        }
        next();
      });
    },
  };
}

const BUILD_CORE_WASM = path.resolve(import.meta.dirname, "scripts/build-core-wasm.mjs");

/**
 * The inputs of the browser core, as `scripts/build-core-wasm.mjs` hashes
 * them: the core's sources and manifests, and the lock file.
 */
export const CORE_WASM_INPUTS = [
  "rust-api/core/src",
  "rust-api/core/Cargo.toml",
  "rust-api/Cargo.toml",
  "rust-api/Cargo.lock",
];

/** Whether a changed file is an input of the browser core. */
export function isCoreWasmInput(file: string, root: string): boolean {
  const relative = path.relative(root, file).split(path.sep).join("/");
  return CORE_WASM_INPUTS.some((input) => relative === input || relative.startsWith(`${input}/`));
}

/**
 * The browser copy of the Rust core, `lib/wasm/generated/`, is not in git.
 * Build it before the first module is read, for `vite` and for `vite build`.
 * The script starts no tool when the core did not change, and with
 * `CORE_WASM_PREBUILT=1` (the image build) it uses the module it was given.
 *
 * While `vite` serves, a change to the core builds it again, so that the
 * browser never runs an older core than the Rust server (which a restart
 * rebuilds). The build runs off the event loop, one at a time: a change
 * during a build starts one more build after it. Vite then reloads the
 * page, because the generated files are in its module graph
 * (`lib/initialize-core.ts`). A build that fails keeps the last module and
 * prints the error.
 */
export function buildCoreWasm(): Plugin {
  return {
    name: "counterpoise-build-core-wasm",
    buildStart() {
      execFileSync(process.execPath, [BUILD_CORE_WASM], { stdio: "inherit" });
    },
    configureServer(server) {
      const root = server.config.root;
      const logger = server.config.logger;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let building = false;
      let again = false;
      const build = () => {
        if (building) {
          again = true;
          return;
        }
        building = true;
        logger.info("Rust core changed: building the browser core", { timestamp: true });
        execFile(process.execPath, [BUILD_CORE_WASM], { cwd: root }, (error, _stdout, stderr) => {
          building = false;
          if (error) {
            logger.error(`The browser core did not build; the page keeps the last one.\n${stderr}`, {
              timestamp: true,
            });
          }
          if (again) {
            again = false;
            build();
          }
        });
      };
      server.watcher.add(CORE_WASM_INPUTS.map((input) => path.resolve(root, input)));
      server.watcher.on("all", (_event, file) => {
        if (!isCoreWasmInput(file, root)) return;
        clearTimeout(timer);
        timer = setTimeout(build, 300);
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // The `.env` files and the name that the deploy uses for the build commit.
  const env = loadEnv(mode, process.cwd(), "NEXT_PUBLIC_");
  const inline = (value: string | undefined) => (value ? JSON.stringify(value) : "undefined");

  return {
    plugins: [buildCoreWasm(), react(), tailwindcss(), devPageGate()],
    resolve: { alias: { "@": path.resolve(import.meta.dirname, ".") } },
    define: {
      "process.env.NEXT_PUBLIC_APP_VERSION": JSON.stringify(packageJson.version),
      // The deploy sets it, so that an open page sees a new commit of the
      // same version (client/version-check.ts).
      "process.env.NEXT_PUBLIC_BUILD_COMMIT": inline(env.NEXT_PUBLIC_BUILD_COMMIT),
    },
    server: {
      port: 3000,
      strictPort: true,
      // Keep the browser's Host header. The cross-origin write check of the
      // Rust server compares it with the Origin. `ws` passes the upgrade of
      // the book socket through.
      proxy: { "/api": { target: rustApiTarget(mode, process.cwd()), changeOrigin: false, ws: true } },
    },
    build: {
      outDir: "build",
      emptyOutDir: true,
    },
  };
});
