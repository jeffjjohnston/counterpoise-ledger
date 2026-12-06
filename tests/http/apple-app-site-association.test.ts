import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDatabase } from "../helpers/db-utils";
import { startHttpTestServer } from "../helpers/http-parity";

// The universal-link side of the Access handoff (routes/access_handoff.rs):
// Apple's CDN reads the association with no session, and the https callback
// page answers with no session either.
describe("apple-app-site-association", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    await setupTestDatabase();
    ({ baseUrl, stop } = await startHttpTestServer({
      APPLE_APP_IDS: "ABCDE12345.com.example.ios,ABCDE12345.com.example.mac",
    }));
  }, 120_000);
  afterAll(async () => { await stop?.(); });

  it("lists the apps for webcredentials, as JSON, with no session", async () => {
    const response = await fetch(`${baseUrl}/.well-known/apple-app-site-association`, { redirect: "manual" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      webcredentials: { apps: ["ABCDE12345.com.example.ios", "ABCDE12345.com.example.mac"] },
    });
  });

  it("answers the https callback with a page and no cache", async () => {
    const response = await fetch(`${baseUrl}/api/auth/access-handoff/done`, { redirect: "manual" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toContain("Return to the Counterpoise app");
  });
});
