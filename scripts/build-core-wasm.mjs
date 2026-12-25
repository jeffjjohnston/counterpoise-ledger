// Builds the browser copy of ledger-core into lib/wasm/generated/.
//
//   node scripts/build-core-wasm.mjs [--force]
//
// A BUILD ONLY WHEN AN INPUT CHANGED. The script records a hash of the
// inputs beside the output. When the hash is the same and each output file
// is there, it starts no tool. So each command that needs the module (the
// Vitest global setup, the Vite plugin, `npm run core:wasm:build`) can call
// it each time: after a change to the Rust core the next call builds, and
// otherwise the call costs some milliseconds. --force builds always.
//
// The hash is of file contents, not of times: a branch change gives each
// file a new time. It does not include the toolchain, so use --force after
// a change of rustc, wasm-bindgen or wasm-opt.
//
// Before a build it checks the tools that it runs from PATH, and names the
// install command of each one that is missing: wasm-bindgen at the exact
// version that rust-api/core/Cargo.toml pins, wasm-opt (Binaryen), and with
// Homebrew Rust, wasm-ld (Homebrew's lld). WASM_BINDGEN and WASM_OPT name
// other binaries.
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const outDir = resolve(root, "lib/wasm/generated");
const wasmPath = resolve(outDir, "ledger_core_bg.wasm");
const stampPath = resolve(outDir, "inputs.sha256");
const OUTPUTS = ["ledger_core_bg.wasm", "ledger_core.js", "ledger_core.d.ts", "core-bytes.ts"];
mkdirSync(outDir, { recursive: true });

/** Each file below `dir`, in a fixed order. */
function filesBelow(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((entry) => {
      const path = resolve(dir, entry.name);
      return entry.isDirectory() ? filesBelow(path) : [path];
    });
}

/** A hash of each file that can change the module: the core, the manifests
 * that select its dependencies, and this script. */
function inputsHash() {
  const hash = createHash("sha256");
  const inputs = [
    import.meta.filename,
    resolve(root, "rust-api/Cargo.toml"),
    resolve(root, "rust-api/Cargo.lock"),
    resolve(root, "rust-api/core/Cargo.toml"),
    ...filesBelow(resolve(root, "rust-api/core/src")),
  ];
  for (const path of inputs) {
    const content = readFileSync(path);
    hash.update(`${relative(root, path)}\0${content.length}\0`).update(content);
  }
  return hash.digest("hex");
}

function isFresh(hash) {
  return existsSync(stampPath) && readFileSync(stampPath, "utf8").trim() === hash
    && OUTPUTS.every((file) => existsSync(resolve(outDir, file)));
}

/** The wasm-bindgen version that the core pins. The CLI must be the same. */
function pinnedBindgenVersion() {
  const manifest = readFileSync(resolve(root, "rust-api/core/Cargo.toml"), "utf8");
  const pinned = manifest.match(/^wasm-bindgen = \{ version = "=([^"]+)"/m)?.[1];
  if (!pinned) throw new Error("rust-api/core/Cargo.toml pins no wasm-bindgen version");
  return pinned;
}

/** The first line that `tool --version` prints, or null when it does not run. */
function versionOf(tool) {
  const result = spawnSync(tool, ["--version"], { encoding: "utf8" });
  return result.error || result.status !== 0 ? null : result.stdout.trim().split("\n")[0];
}

/** One line for each tool that the build needs and cannot run. */
function missingTools(homebrewRust) {
  const problems = [];
  const bindgen = process.env.WASM_BINDGEN ?? "wasm-bindgen";
  const pinned = pinnedBindgenVersion();
  const install = `cargo install wasm-bindgen-cli --version ${pinned} --locked`;
  const found = versionOf(bindgen);
  if (found === null) {
    problems.push(`wasm-bindgen is not on PATH. Install it: ${install}`);
  } else if (found.split(/\s+/)[1] !== pinned) {
    problems.push(`${bindgen} is "${found}"; the core needs ${pinned}. Install it: ${install}`);
  }
  if (versionOf(process.env.WASM_OPT ?? "wasm-opt") === null) {
    problems.push("wasm-opt is not on PATH. Install Binaryen: `brew install binaryen`, "
      + "your distribution's binaryen package, or `bash scripts/install-wasm-opt.sh`");
  }
  if (homebrewRust && versionOf("wasm-ld") === null) {
    problems.push("wasm-ld is not on PATH, and Homebrew Rust links with it. Install it: brew install lld");
  }
  return problems;
}

const prebuilt = process.env.CORE_WASM_PREBUILT === "1";
// The image stage that sets CORE_WASM_PREBUILT has no Rust sources to hash.
const hash = prebuilt ? null : inputsHash();
if (hash !== null && !process.argv.includes("--force") && isFresh(hash)) process.exit(0);

if (!prebuilt) {
  const configPaths = [
    "/opt/homebrew/opt/rust-wasm/share/rust-wasm/cargo-config.toml",
    "/usr/local/opt/rust-wasm/share/rust-wasm/cargo-config.toml",
  ];
  const sysroot = execFileSync("rustc", ["--print", "sysroot"], { encoding: "utf8" }).trim();
  const homebrewRust = sysroot.includes("/Cellar/rust/");
  const cargoConfig = homebrewRust ? configPaths.find(existsSync) : undefined;
  const problems = missingTools(homebrewRust);
  if (homebrewRust && !cargoConfig) {
    problems.push("Homebrew Rust needs the wasm32 target of rust-wasm. Install it: brew install rust-wasm");
  }
  if (problems.length > 0) {
    console.error("The browser copy of the Rust core cannot be built (guides/testing.md):");
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  // A build that stops half way must not look fresh on the next call. A
  // missing tool, above, leaves the last build as it was.
  rmSync(stampPath, { force: true });
  const cargoArgs = [
    ...(cargoConfig ? ["--config", cargoConfig] : []),
    "build", "--locked", "--release", "-p", "ledger-core", "--features", "wasm",
    "--target", "wasm32-unknown-unknown", "--manifest-path", "rust-api/Cargo.toml",
  ];
  execFileSync("cargo", cargoArgs, { cwd: root, stdio: "inherit" });
  execFileSync(process.env.WASM_BINDGEN ?? "wasm-bindgen", [
    "--target", "web", "--out-dir", outDir,
    resolve(root, "rust-api/target/wasm32-unknown-unknown/release/ledger_core.wasm"),
  ], { cwd: root, stdio: "inherit" });
  const optimizedPath = `${wasmPath}.optimized`;
  execFileSync(process.env.WASM_OPT ?? "wasm-opt", [
    "--enable-bulk-memory", "--enable-nontrapping-float-to-int",
    "-Oz", wasmPath, "-o", optimizedPath,
  ], { cwd: root, stdio: "inherit" });
  renameSync(optimizedPath, wasmPath);
} else if (!existsSync(wasmPath) || !existsSync(resolve(outDir, "ledger_core.js"))) {
  throw new Error("CORE_WASM_PREBUILT=1 requires the generated WASM and JavaScript bindings");
}

const base64 = readFileSync(wasmPath).toString("base64");
writeFileSync(resolve(outDir, "core-bytes.ts"),
  `// Generated by scripts/build-core-wasm.mjs.\nexport const CORE_WASM_BASE64 = ${JSON.stringify(base64)};\n`);
// Written last: the stamp says that every output above is complete.
if (hash !== null) writeFileSync(stampPath, `${hash}\n`);
