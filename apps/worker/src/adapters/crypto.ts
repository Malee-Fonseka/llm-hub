import { timingSafeEqual } from "../lib/compare.js";
import { fromB64url, fromBase64, toB64url, utf8Bytes, type Bytes } from "../lib/encoding.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { otpauthUrl, TOTP_SECRET_BYTES, verifyTotp } from "../lib/totp.js";
import type { Crypto } from "../services/ports.js";

// The `Crypto` port over WebCrypto (SECURITY §2/§6). Imported keys are cached per key string:
// importing on every call would cost CPU against the 10 ms budget. The cache holds at most the
// few secrets of this Worker (pepper, TOTP key).

const AES_KEY_BYTES = 32;
const IV_BYTES = 12;

const aesKeys = new Map<string, Promise<CryptoKey>>();
const hmacKeys = new Map<string, Promise<CryptoKey>>();

function aesKey(keyB64: string): Promise<CryptoKey> {
  let key = aesKeys.get(keyB64);
  if (key === undefined) {
    const raw = fromBase64(keyB64);
    if (raw.length !== AES_KEY_BYTES) throw new Error("AES key must be 32 bytes (base64)");
    key = crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    aesKeys.set(keyB64, key);
  }
  return key;
}

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = hmacKeys.get(secret);
  if (key === undefined) {
    key = crypto.subtle.importKey(
      "raw",
      utf8Bytes(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    hmacKeys.set(secret, key);
  }
  return key;
}

function randomBytes(n: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(n));
}

export const webCrypto: Crypto = {
  randomBytes,
  randomToken: (bytes = 32) => toB64url(randomBytes(bytes)),
  async sha256(data) {
    const bytes = typeof data === "string" ? utf8Bytes(data) : data;
    return toB64url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  },
  async hmacSha256(key, data) {
    const mac = await crypto.subtle.sign("HMAC", await hmacKey(key), utf8Bytes(data));
    return toB64url(new Uint8Array(mac));
  },
  async aesGcmEncrypt(keyB64, plaintext) {
    const iv = randomBytes(IV_BYTES);
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      await aesKey(keyB64),
      plaintext,
    );
    return `${toB64url(iv)}.${toB64url(new Uint8Array(sealed))}`;
  },
  async aesGcmDecrypt(keyB64, sealed) {
    const [iv, data, extra] = sealed.split(".");
    if (iv === undefined || data === undefined || extra !== undefined) {
      throw new Error("sealed value must be iv.ciphertext");
    }
    const ivBytes = fromB64url(iv);
    if (ivBytes.length !== IV_BYTES) throw new Error("bad IV length");
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ivBytes },
      await aesKey(keyB64),
      fromB64url(data),
    );
    return new Uint8Array(plain);
  },
  timingSafeEqual: (a, b) => timingSafeEqual(utf8Bytes(a), utf8Bytes(b)),
  hashPassword: (password) => hashPassword(password),
  verifyPassword: (password, stored) => verifyPassword(password, stored),
  newTotpSecret: () => randomBytes(TOTP_SECRET_BYTES),
  verifyTotp,
  otpauthUrl: (account, secret) => otpauthUrl(account, secret),
};
