import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/**
 * A software passkey authenticator for the HTTP tests of the passkey routes.
 * It makes the standard WebAuthn JSON (base64url fields) that a browser or
 * ASAuthorization gives: a "none" attestation with an ES256 (P-256) key, and
 * assertions that it signs with that key. The flags say that the user was
 * present and verified.
 */

export const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const fromB64url = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));
const sha256 = (data: Uint8Array | string) => new Uint8Array(createHash("sha256").update(data).digest());

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor> | { [key: string]: Cbor };

/** The CBOR encoding of the few types that a WebAuthn attestation needs. */
export function cbor(value: Cbor): Uint8Array {
  const head = (major: number, length: number): number[] => {
    if (length < 24) return [(major << 5) | length];
    if (length < 0x100) return [(major << 5) | 24, length];
    if (length < 0x10000) return [(major << 5) | 25, length >> 8, length & 0xff];
    return [(major << 5) | 26, (length >>> 24) & 0xff, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff];
  };
  if (typeof value === "number") {
    return Uint8Array.from(value >= 0 ? head(0, value) : head(1, -1 - value));
  }
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return Uint8Array.from([...head(3, bytes.length), ...bytes]);
  }
  if (value instanceof Uint8Array) return Uint8Array.from([...head(2, value.length), ...value]);
  const entries = value instanceof Map ? [...value.entries()] : Object.entries(value);
  return Uint8Array.from([...head(5, entries.length), ...entries.flatMap(([k, v]) => [...cbor(k), ...cbor(v)])]);
}

const uint32 = (value: number) => [(value >>> 24) & 0xff, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];

/** User present, user verified. */
const UP_UV = 0x01 | 0x04;
/** Attested credential data follows. */
const AT = 0x40;

type CreationOptions = {
  publicKey: { challenge: string; rp: { id: string }; user: { id: string } };
};
type RequestOptions = { publicKey: { challenge: string; rpId: string } };

/** Changes to one ceremony, for the tests of a refusal. */
export type Tamper = {
  origin?: string;
  challenge?: string;
  type?: string;
  signCount?: number;
  userHandle?: string;
};

export class SoftAuthenticator {
  readonly credentialId = new Uint8Array(randomBytes(16));
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;
  /** The user handle that registration stored with the passkey. */
  userHandle = "";
  signCount = 0;

  constructor() {
    ({ privateKey: this.privateKey, publicKey: this.publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }));
  }

  private coseKey(): Uint8Array {
    const jwk = this.publicKey.export({ format: "jwk" });
    return cbor(new Map<Cbor, Cbor>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, fromB64url(jwk.x!)],
      [-3, fromB64url(jwk.y!)],
    ]));
  }

  private clientData(type: string, challenge: string, rpId: string, tamper: Tamper): Uint8Array {
    return new TextEncoder().encode(JSON.stringify({
      type: tamper.type ?? type,
      challenge: tamper.challenge ?? challenge,
      origin: tamper.origin ?? `https://${rpId}`,
      crossOrigin: false,
    }));
  }

  /** The credential of `navigator.credentials.create` for these options. */
  create(options: CreationOptions, tamper: Tamper = {}) {
    const { challenge, rp, user } = options.publicKey;
    this.userHandle = user.id;
    const id = this.credentialId;
    const authData = Uint8Array.from([
      ...sha256(rp.id),
      UP_UV | AT,
      ...uint32(this.signCount),
      ...new Uint8Array(16), // AAGUID
      id.length >> 8, id.length & 0xff,
      ...id,
      ...this.coseKey(),
    ]);
    const clientDataJSON = this.clientData("webauthn.create", challenge, rp.id, tamper);
    return {
      id: b64url(id),
      rawId: b64url(id),
      type: "public-key",
      response: {
        attestationObject: b64url(cbor({ fmt: "none", attStmt: {}, authData })),
        clientDataJSON: b64url(clientDataJSON),
        transports: ["internal"],
      },
      extensions: {},
    };
  }

  /** The assertion of `navigator.credentials.get` for these options. */
  get(options: RequestOptions, tamper: Tamper = {}) {
    const { challenge, rpId } = options.publicKey;
    const signCount = tamper.signCount ?? ++this.signCount;
    const authData = Uint8Array.from([...sha256(rpId), UP_UV, ...uint32(signCount)]);
    const clientDataJSON = this.clientData("webauthn.get", challenge, rpId, tamper);
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientDataJSON)]), this.privateKey);
    return {
      id: b64url(this.credentialId),
      rawId: b64url(this.credentialId),
      type: "public-key",
      response: {
        authenticatorData: b64url(authData),
        clientDataJSON: b64url(clientDataJSON),
        signature: b64url(signature),
        userHandle: tamper.userHandle ?? this.userHandle,
      },
      extensions: {},
    };
  }
}
