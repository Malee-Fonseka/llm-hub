import { describe, expect, it } from "vitest";
import { webCrypto } from "../src/adapters/crypto.js";
import { timingSafeEqual, xorEqual } from "../src/lib/compare.js";
import {
  fromB64url,
  fromBase32,
  fromBase64,
  toB64url,
  toBase32,
  utf8Bytes,
} from "../src/lib/encoding.js";
import {
  formatPasswordHash,
  hashPassword,
  parsePasswordHash,
  pbkdf2Sha256,
  PBKDF2_ITERATIONS,
  verifyPassword,
} from "../src/lib/password.js";
import { hotp, otpauthUrl, TOTP_STEP_MS, totpCounter, verifyTotp } from "../src/lib/totp.js";

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const RFC_SECRET = utf8Bytes("12345678901234567890");
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i)));

describe("encoding", () => {
  it.each([
    ["", ""],
    ["f", "MY======"],
    ["fo", "MZXQ===="],
    ["foo", "MZXW6==="],
    ["foob", "MZXW6YQ="],
    ["fooba", "MZXW6YTB"],
    ["foobar", "MZXW6YTBOI======"],
  ])("base32 of %j is %s (RFC 4648 §10)", (text, encoded) => {
    expect(toBase32(utf8Bytes(text))).toBe(encoded);
    expect(new TextDecoder().decode(fromBase32(encoded))).toBe(text);
  });

  it("decodes base32 typed by hand: lowercase, spaces, no padding", () => {
    expect(new TextDecoder().decode(fromBase32("mzxw 6ytb oi"))).toBe("foobar");
    expect(() => fromBase32("MZXW1")).toThrow();
    expect(toBase32(RFC_SECRET, false)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  });

  it("round-trips base64url and rejects bad input", () => {
    const bytes = new Uint8Array(256).map((_, i) => i);
    const encoded = toB64url(bytes);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(fromB64url(encoded)).toEqual(bytes);
    expect(() => fromB64url("a+b")).toThrow();
    expect(() => fromB64url("abcde")).toThrow();
    expect(fromBase64(KEY)).toHaveLength(32);
    expect(() => fromBase64("not base64!")).toThrow();
  });
});

describe("HOTP (RFC 4226 Appendix D)", () => {
  const expected = [
    "755224",
    "287082",
    "359152",
    "969429",
    "338314",
    "254676",
    "287922",
    "162583",
    "399871",
    "520489",
  ];
  it.each(expected.map((code, counter) => [counter, code]))("counter %i → %s", async (c, code) => {
    expect(await hotp(RFC_SECRET, c)).toBe(code);
  });
});

describe("TOTP", () => {
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("RFC 6238 Appendix B (SHA-1): T=%i → %s", async (seconds, code) => {
    expect(await hotp(RFC_SECRET, totpCounter(seconds * 1000), 8)).toBe(code);
  });

  const now = 1_800_000_000_000;
  const c = totpCounter(now);

  it("accepts the current step ±1 and returns the matched counter", async () => {
    for (const d of [-1, 0, 1]) {
      expect(await verifyTotp(RFC_SECRET, await hotp(RFC_SECRET, c + d), now)).toBe(c + d);
    }
    for (const d of [-2, 2]) {
      expect(await verifyTotp(RFC_SECRET, await hotp(RFC_SECRET, c + d), now)).toBeUndefined();
    }
  });

  it("refuses a replayed or older counter", async () => {
    const code = await hotp(RFC_SECRET, c);
    expect(await verifyTotp(RFC_SECRET, code, now, c)).toBeUndefined();
    expect(await verifyTotp(RFC_SECRET, await hotp(RFC_SECRET, c - 1), now, c)).toBeUndefined();
    expect(await verifyTotp(RFC_SECRET, await hotp(RFC_SECRET, c + 1), now, c)).toBe(c + 1);
    expect(await verifyTotp(RFC_SECRET, code, now, null)).toBe(c);
  });

  it.each(["", "12345", "1234567", "12345a", " 123456"])("refuses the code %j", async (code) => {
    expect(await verifyTotp(RFC_SECRET, code, now)).toBeUndefined();
  });

  it("uses 30 s steps", () => {
    expect(totpCounter(TOTP_STEP_MS - 1)).toBe(0);
    expect(totpCounter(TOTP_STEP_MS)).toBe(1);
  });

  it("builds the otpauth URL", () => {
    expect(otpauthUrl("owner", RFC_SECRET)).toBe(
      "otpauth://totp/llm-hub:owner?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=llm-hub&algorithm=SHA1&digits=6&period=30",
    );
    expect(otpauthUrl("a b", RFC_SECRET)).toContain("totp/llm-hub:a%20b?");
  });
});

describe("PBKDF2-SHA256", () => {
  it.each([
    [
      "passwd",
      "salt",
      1,
      "55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783",
    ],
    [
      "Password",
      "NaCl",
      80_000,
      "4ddcd8f60b98be21830cee5ef22701f9641a4418d04c0414aeff08876b34ab56a1d425a1225833549adb841b51c9b3176a272bdebba1d078478f62b397f33c8d",
    ],
  ])("RFC 7914 §11: P=%s S=%s c=%i", async (password, salt, iterations, expected) => {
    expect(hex(await pbkdf2Sha256(password, utf8Bytes(salt), iterations, 64))).toBe(expected);
  });

  it("hashes and verifies with the stored iteration count", async () => {
    const stored = await hashPassword("correct horse battery staple");
    expect(stored).toMatch(/^pbkdf2-sha256\$15000\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(await verifyPassword("correct horse battery staple", stored)).toEqual({
      ok: true,
      needsRehash: false,
    });
    expect(await verifyPassword("correct horse battery stapl", stored)).toEqual({
      ok: false,
      needsRehash: false,
    });
    expect(await hashPassword("x")).not.toBe(await hashPassword("x"));
  });

  it("asks for a rehash when stored with fewer iterations", async () => {
    const old = await hashPassword("pw", 10_000);
    expect(await verifyPassword("pw", old)).toEqual({ ok: true, needsRehash: true });
    expect(await verifyPassword("nope", old)).toEqual({ ok: false, needsRehash: false });
  });

  it("refuses malformed hash strings", async () => {
    const good = parsePasswordHash(await hashPassword("pw"));
    const salt = toB64url(good.salt);
    const hash = toB64url(good.hash);
    for (const bad of [
      `pbkdf2-sha256$100001$${salt}$${hash}`,
      `pbkdf2-sha256$0$${salt}$${hash}`,
      `pbkdf2-sha256$015000$${salt}$${hash}`,
      `pbkdf2-sha512$15000$${salt}$${hash}`,
      `pbkdf2-sha256$15000$${salt}`,
      `pbkdf2-sha256$15000$${salt.slice(2)}$${hash}`,
      `pbkdf2-sha256$15000$${salt}$${hash.slice(4)}`,
    ]) {
      expect(() => parsePasswordHash(bad), bad).toThrow();
      await expect(verifyPassword("pw", bad)).rejects.toThrow();
    }
    expect(formatPasswordHash({ ...good, iterations: 100_000 })).toMatch(/\$100000\$/);
    await expect(pbkdf2Sha256("pw", good.salt, 100_001, 32)).rejects.toThrow();
  });

  it("times one login-sized verification (informational)", async () => {
    const stored = await hashPassword("pw", PBKDF2_ITERATIONS);
    const started = performance.now();
    await verifyPassword("pw", stored);
    console.log(
      `verifyPassword at ${String(PBKDF2_ITERATIONS)}: ${(performance.now() - started).toFixed(1)} ms`,
    );
  });
});

describe("constant-time comparison", () => {
  it.each([
    ["equal", [1, 2, 3], [1, 2, 3], true],
    ["different", [1, 2, 3], [1, 2, 4], false],
    ["different lengths", [1, 2], [1, 2, 3], false],
    ["empty", [], [], true],
  ])("%s", (_label, a, b, expected) => {
    expect(timingSafeEqual(new Uint8Array(a), new Uint8Array(b))).toBe(expected);
    expect(xorEqual(new Uint8Array(a), new Uint8Array(b))).toBe(expected);
  });
});

describe("webCrypto adapter", () => {
  it("makes random tokens and SHA-256 / HMAC values", async () => {
    expect(webCrypto.randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(webCrypto.randomToken()).not.toBe(webCrypto.randomToken());
    expect(webCrypto.randomBytes(5)).toHaveLength(5);
    // SHA-256("abc") (FIPS 180-2) and HMAC-SHA256 RFC 4231 test case 2.
    expect(hex(fromB64url(await webCrypto.sha256("abc")))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(
      hex(fromB64url(await webCrypto.hmacSha256("Jefe", "what do ya want for nothing?"))),
    ).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    expect(webCrypto.timingSafeEqual("same", "same")).toBe(true);
    expect(webCrypto.timingSafeEqual("same", "sAme")).toBe(false);
  });

  it("encrypts with AES-GCM, a fresh IV each time, and rejects tampering", async () => {
    const plain = utf8Bytes("totp secret bytes");
    const a = await webCrypto.aesGcmEncrypt(KEY, plain);
    const b = await webCrypto.aesGcmEncrypt(KEY, plain);
    expect(a).toMatch(/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(a.split(".")[0]).not.toBe(b.split(".")[0]);
    expect(await webCrypto.aesGcmDecrypt(KEY, a)).toEqual(plain);

    const [iv = "", data = ""] = a.split(".");
    const flip = (s: string) => {
      const bytes = fromB64url(s);
      bytes[0] = (bytes[0] ?? 0) ^ 1;
      return toB64url(bytes);
    };
    await expect(webCrypto.aesGcmDecrypt(KEY, `${iv}.${flip(data)}`)).rejects.toThrow();
    await expect(webCrypto.aesGcmDecrypt(KEY, `${flip(iv)}.${data}`)).rejects.toThrow();
    const otherKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    await expect(webCrypto.aesGcmDecrypt(otherKey, a)).rejects.toThrow();
    await expect(webCrypto.aesGcmDecrypt(KEY, data)).rejects.toThrow();
    const shortKey = btoa(String.fromCharCode(...new Uint8Array(31)));
    await expect(webCrypto.aesGcmEncrypt(shortKey, plain)).rejects.toThrow(/32 bytes/);
  });

  it("makes TOTP secrets that verify through the adapter", async () => {
    const secret = webCrypto.newTotpSecret();
    expect(secret).toHaveLength(20);
    const now = Date.now();
    const code = await hotp(secret, totpCounter(now));
    expect(await webCrypto.verifyTotp(secret, code, now)).toBe(totpCounter(now));
    expect(webCrypto.otpauthUrl("owner", secret)).toContain(`secret=${toBase32(secret, false)}`);
  });
});
