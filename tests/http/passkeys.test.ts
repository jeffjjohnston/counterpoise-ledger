import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generateApiKey, hashApiKey } from "../helpers/api-keys";
import { createUser, resetTestDatabase, setupTestDatabase } from "../helpers/db-utils";
import { exec, insert, rows, scalar } from "../helpers/sql";
import { onWorker, sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";
import { b64url, SoftAuthenticator } from "../helpers/webauthn";
import { randomBytes } from "node:crypto";

// Passkey sign-in for the iOS app (rust-api/server/src/routes/passkeys.rs).
// A software authenticator makes the credentials, so each ceremony runs
// against the real webauthn-rs checks. On the Worker (npm run
// test:http:worker) the registration test also proves that the patched
// webauthn-rs-core does not trap on wasm32 (rust-api/vendor/webauthn-rs-core).

const RP_ID = "passkeys.example";

describe("passkeys", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    await setupTestDatabase();
    ({ baseUrl, stop } = await startHttpTestServer({ COUNTERPOISE_PASSKEY_RP_ID: RP_ID }));
  }, 120_000);
  beforeEach(resetTestDatabase);
  afterAll(async () => { await stop?.(); });

  const post = (body?: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  /** Registers a passkey of the client's user and gives its authenticator. */
  async function register(client: Awaited<ReturnType<typeof sessionHttpClient>>, name = "iPhone") {
    const options = await (await client.request("/api/auth/passkeys/registration/options", post({ name }))).json();
    const authenticator = new SoftAuthenticator();
    const response = await client.request("/api/auth/passkeys/registration", post(authenticator.create(options)));
    expect(response.status).toBe(200);
    return { authenticator, passkey: await response.json() };
  }

  async function signInOptions(client: Awaited<ReturnType<typeof sessionHttpClient>>) {
    const response = await client.anonymous("/api/auth/passkeys/login/options", post());
    expect(response.status).toBe(200);
    return response.json();
  }

  it("registers a passkey, signs in with it, lists it and deletes it", async () => {
    const client = await sessionHttpClient(baseUrl);
    const optionsResponse = await client.request("/api/auth/passkeys/registration/options", post({ name: " iPhone " }));
    expect(optionsResponse.status).toBe(200);
    const options = await optionsResponse.json();
    expect(options.publicKey.rp).toEqual({ name: "Counterpoise", id: RP_ID });
    expect(options.publicKey.user).toMatchObject({ name: "testuser", displayName: "testuser" });
    expect(options.publicKey.authenticatorSelection).toMatchObject({
      residentKey: "required", requireResidentKey: true, userVerification: "required",
    });
    expect(options.publicKey.excludeCredentials).toBeUndefined();

    const authenticator = new SoftAuthenticator();
    const registered = await client.request("/api/auth/passkeys/registration", post(authenticator.create(options)));
    expect(registered.status).toBe(200);
    const passkey = await registered.json();
    expect(passkey).toMatchObject({ name: "iPhone", lastUsedAt: null });
    expect(await scalar("SELECT credential_id FROM passkeys WHERE id = $1", [passkey.id]))
      .toBe(b64url(authenticator.credentialId));

    // A second registration excludes the first passkey and keeps the handle.
    const again = await (await client.request("/api/auth/passkeys/registration/options", post())).json();
    expect(again.publicKey.excludeCredentials).toEqual([
      expect.objectContaining({ type: "public-key", id: b64url(authenticator.credentialId) }),
    ]);
    expect(again.publicKey.user.id).toBe(options.publicKey.user.id);

    const signIn = await signInOptions(client);
    expect(signIn.publicKey).toMatchObject({ rpId: RP_ID, allowCredentials: [], userVerification: "required" });
    expect(signIn.mediation).toBeUndefined();
    const login = await client.anonymous("/api/auth/passkeys/login", post(authenticator.get(signIn)));
    expect(login.status).toBe(200);
    expect(await login.json()).toEqual({ id: 1, username: "testuser" });
    const setCookie = login.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/^__Host-counterpoise_session=[a-f0-9]{64};/);
    expect(setCookie).toContain("; HttpOnly");
    const cookie = setCookie.split(";")[0];
    const me = await client.anonymous("/api/auth/me", { headers: { cookie } });
    expect(await me.json()).toMatchObject({ id: 1, username: "testuser" });

    const listed = await (await client.request("/api/auth/passkeys")).json();
    expect(listed).toEqual([expect.objectContaining({ id: passkey.id, name: "iPhone" })]);
    expect(listed[0].lastUsedAt).not.toBeNull();
    // The sign counter is stored after each use.
    expect(JSON.parse(await scalar<string>("SELECT credential FROM passkeys WHERE id = $1", [passkey.id])).cred.counter)
      .toBe(authenticator.signCount);

    const deleted = await client.request(`/api/auth/passkeys/${passkey.id}`, { method: "DELETE" });
    expect(await deleted.json()).toEqual({ success: true });
    expect(await (await client.request("/api/auth/passkeys")).json()).toEqual([]);
    const missing = await client.request(`/api/auth/passkeys/${passkey.id}`, { method: "DELETE" });
    expect([missing.status, await missing.json()]).toEqual([404, { error: "Passkey not found" }]);
    // The session that the passkey started stays; the passkey signs in no more.
    expect((await client.anonymous("/api/auth/me", { headers: { cookie } })).status).toBe(200);
    const after = await client.anonymous("/api/auth/passkeys/login", post(authenticator.get(await signInOptions(client))));
    expect([after.status, await after.json()]).toEqual([401, { error: "Passkey sign-in failed" }]);
  });

  it("names a passkey from the body, or Passkey when there is none", async () => {
    const client = await sessionHttpClient(baseUrl);
    const named = async (init: RequestInit) => {
      const options = await (await client.request("/api/auth/passkeys/registration/options", init)).json();
      const response = await client.request("/api/auth/passkeys/registration", post(new SoftAuthenticator().create(options)));
      return (await response.json()).name;
    };
    expect(await named({ method: "POST" })).toBe("Passkey");
    expect(await named(post({}))).toBe("Passkey");
    expect(await named(post({ name: null }))).toBe("Passkey");
    for (const [body, message] of [
      [{ name: "  " }, "name: must not be blank"],
      [{ name: "x".repeat(101) }, "name: must be 100 characters or fewer"],
      [{ name: 7 }, "name: must be a string"],
      [[], "The request body must be a JSON object"],
    ] as const) {
      const response = await client.request("/api/auth/passkeys/registration/options", post(body));
      expect([response.status, await response.json()], JSON.stringify(body)).toEqual([400, { error: message }]);
    }
  });

  it("registers and lists only with a cookie session, never with an API key", async () => {
    const key = generateApiKey();
    await insert("api_keys", { userId: 1, name: "App", keyHash: await hashApiKey(key), keyPrefix: key.slice(0, 8) });
    const bearer = { authorization: `Bearer ${key}` };
    for (const [method, path] of [
      ["POST", "/api/auth/passkeys/registration/options"],
      ["POST", "/api/auth/passkeys/registration"],
      ["GET", "/api/auth/passkeys"],
      ["DELETE", "/api/auth/passkeys/1"],
    ]) {
      for (const headers of [{}, bearer]) {
        const response = await fetch(`${baseUrl}${path}`, { method, headers });
        expect([response.status, await response.json()], `${method} ${path}`).toEqual([401, { error: "Not authenticated" }]);
      }
    }
  });

  it("refuses a registration with a used, expired, foreign or wrong challenge, or a wrong origin", async () => {
    const client = await sessionHttpClient(baseUrl);
    const options = () => client.request("/api/auth/passkeys/registration/options", post()).then((r) => r.json());
    const refused = async (credential: unknown, as = client) => {
      const response = await as.request("/api/auth/passkeys/registration", post(credential));
      return [response.status, await response.json()];
    };
    const invalid = [400, { error: "The passkey challenge is not valid or has expired" }];

    const used = await options();
    const authenticator = new SoftAuthenticator();
    expect((await client.request("/api/auth/passkeys/registration", post(authenticator.create(used)))).status).toBe(200);
    expect(await refused(new SoftAuthenticator().create(used))).toEqual(invalid);

    const expired = await options();
    await exec("UPDATE passkey_challenges SET expires_at = '2000-01-01 00:00:00'");
    expect(await refused(new SoftAuthenticator().create(expired))).toEqual(invalid);

    const unknown = await options();
    expect(await refused(new SoftAuthenticator().create(unknown, { challenge: b64url(randomBytes(32)) }))).toEqual(invalid);

    // Another user's challenge is not this user's to finish.
    const bob = await createUser({ username: "bob" });
    const bobClient = await sessionHttpClient(baseUrl, bob.id);
    const bobs = await bobClient.request("/api/auth/passkeys/registration/options", post()).then((r) => r.json());
    expect(await refused(new SoftAuthenticator().create(bobs))).toEqual(invalid);

    const wrongOrigin = await options();
    expect(await refused(new SoftAuthenticator().create(wrongOrigin, { origin: "https://evil.example" })))
      .toEqual([400, { error: "The passkey could not be verified" }]);
    const wrongType = await options();
    expect(await refused(new SoftAuthenticator().create(wrongType, { type: "webauthn.get" })))
      .toEqual([400, { error: "The passkey could not be verified" }]);

    expect(await refused({ id: "x" })).toEqual([400, { error: "Invalid passkey credential" }]);
    expect(await refused(new SoftAuthenticator().create(await options(), { challenge: "%%%" })))
      .toEqual([400, { error: "Invalid passkey credential" }]);

    // The same credential for another user: the credential ID is unique.
    const sameKey = await bobClient.request("/api/auth/passkeys/registration/options", post()).then((r) => r.json());
    expect(await refused(authenticator.create(sameKey), bobClient))
      .toEqual([409, { error: "This passkey is already registered" }]);
    expect(await scalar("SELECT COUNT(*) FROM passkeys")).toBe(1);
  });

  it("refuses a sign-in with a used, expired or wrong challenge, a wrong origin, handle or counter", async () => {
    const client = await sessionHttpClient(baseUrl);
    const { authenticator } = await register(client);
    const refused = async (assertion: unknown) => {
      const response = await client.anonymous("/api/auth/passkeys/login", post(assertion));
      expect(response.headers.get("set-cookie")).toBeNull();
      return [response.status, await response.json()];
    };
    const failed = [401, { error: "Passkey sign-in failed" }];

    const used = await signInOptions(client);
    expect((await client.anonymous("/api/auth/passkeys/login", post(authenticator.get(used)))).status).toBe(200);
    expect(await refused(authenticator.get(used))).toEqual(failed);

    const expired = await signInOptions(client);
    await exec("UPDATE passkey_challenges SET expires_at = '2000-01-01 00:00:00'");
    expect(await refused(authenticator.get(expired))).toEqual(failed);

    expect(await refused(authenticator.get(await signInOptions(client), { challenge: b64url(randomBytes(32)) })))
      .toEqual(failed);
    expect(await refused(authenticator.get(await signInOptions(client), { origin: "https://evil.example" })))
      .toEqual(failed);
    expect(await refused(authenticator.get(await signInOptions(client), { userHandle: b64url(randomBytes(16)) })))
      .toEqual(failed);
    // A counter that does not go up can be a cloned authenticator.
    expect(await refused(authenticator.get(await signInOptions(client), { signCount: 1 }))).toEqual(failed);
    // A passkey that the server does not know.
    expect(await refused(new SoftAuthenticator().get(await signInOptions(client)))).toEqual(failed);
    // A registration challenge does not start a sign-in.
    const registration = await client.request("/api/auth/passkeys/registration/options", post()).then((r) => r.json());
    expect(await refused(authenticator.get({ publicKey: { challenge: registration.publicKey.challenge, rpId: RP_ID } })))
      .toEqual(failed);

    expect(await client.anonymous("/api/auth/passkeys/login", post({ id: "x" })).then(async (r) => [r.status, await r.json()]))
      .toEqual([400, { error: "Invalid passkey credential" }]);
    // Each finish deleted its challenge, and the expired one went with the
    // next insert. Two stay: the one that the random challenge stood in
    // for, and the registration challenge.
    expect(await rows("SELECT kind FROM passkey_challenges ORDER BY kind"))
      .toEqual([{ kind: "authentication" }, { kind: "registration" }]);
  });

  it("lets one client hold at most 10 waiting sign-in challenges", async () => {
    const ipHeader = onWorker ? "cf-connecting-ip" : "x-forwarded-for";
    const from = (ip: string) => fetch(`${baseUrl}/api/auth/passkeys/login/options`, {
      method: "POST", headers: { [ipHeader]: ip },
    });
    for (let i = 0; i < 10; i++) expect((await from("198.51.100.20")).status).toBe(200);
    const refused = await from("198.51.100.20");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("300");
    // Another client still gets a challenge.
    expect((await from("198.51.100.21")).status).toBe(200);
    // The table holds a digest of the client's key, never the address.
    const keys = await rows<{ clientKey: string }>("SELECT DISTINCT client_key FROM passkey_challenges");
    expect(keys).toHaveLength(2);
    for (const { clientKey } of keys) expect(clientKey).toMatch(/^[0-9a-f]{64}$/);
  });

  it("deletes only the user's own passkey", async () => {
    const client = await sessionHttpClient(baseUrl);
    const { passkey } = await register(client);
    const bob = await createUser({ username: "bob" });
    const bobClient = await sessionHttpClient(baseUrl, bob.id);
    const response = await bobClient.request(`/api/auth/passkeys/${passkey.id}`, { method: "DELETE" });
    expect([response.status, await response.json()]).toEqual([404, { error: "Passkey not found" }]);
    const invalid = await client.request("/api/auth/passkeys/abc", { method: "DELETE" });
    expect([invalid.status, await invalid.json()]).toEqual([400, { error: "Invalid passkey ID" }]);
    expect(await scalar("SELECT COUNT(*) FROM passkeys")).toBe(1);
  });
});

describe("passkeys while COUNTERPOISE_PASSKEY_RP_ID is not set", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    await setupTestDatabase();
    ({ baseUrl, stop } = await startHttpTestServer({}));
  }, 120_000);
  beforeEach(resetTestDatabase);
  afterAll(async () => { await stop?.(); });

  it("answers 404 on each passkey route, with or without a session", async () => {
    const client = await sessionHttpClient(baseUrl);
    for (const [method, path] of [
      ["POST", "/api/auth/passkeys/registration/options"],
      ["POST", "/api/auth/passkeys/registration"],
      ["GET", "/api/auth/passkeys"],
      ["DELETE", "/api/auth/passkeys/1"],
      ["POST", "/api/auth/passkeys/login/options"],
      ["POST", "/api/auth/passkeys/login"],
    ]) {
      for (const response of [await client.request(path, { method }), await client.anonymous(path, { method })]) {
        expect([response.status, await response.json()], `${method} ${path}`)
          .toEqual([404, { error: "Passkeys are off" }]);
      }
    }
  });
});

describe("a COUNTERPOISE_PASSKEY_RP_ID that is not a domain", () => {
  it("stops the native server at start", async ({ skip }) => {
    if (onWorker) skip();
    await setupTestDatabase();
    await expect(startHttpTestServer({ COUNTERPOISE_PASSKEY_RP_ID: "https://passkeys.example" }))
      .rejects.toThrow(/COUNTERPOISE_PASSKEY_RP_ID must be a domain/);
  }, 120_000);
});
