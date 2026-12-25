import type { AdminRecord, Crypto } from "./ports.js";

// A browser that has passed a full login gets a second cookie that marks it as known (SECURITY §2). Its
// failed attempts are counted for itself, so strangers cannot lock it out. It is not a login: whoever has it
// still needs the password and the second factor. Nothing is stored: the value is signed.

export const KNOWN_BROWSER_MS = 180 * 24 * 60 * 60 * 1000;

const TOKEN = /^([A-Za-z0-9_-]{22})\.(\d{13})\.([A-Za-z0-9_-]{43})$/;

export interface KnownBrowserDeps {
  readonly crypto: Pick<Crypto, "randomToken" | "hmacSha256" | "timingSafeEqual">;
  /** TOTP_ENC_KEY. The text below keeps this use apart from the encryption. */
  readonly key: string;
}

type Owner = Pick<AdminRecord, "id" | "passwordHash">;

/** With the password hash in it, a password change ends every known browser. */
const sign = ({ crypto, key }: KnownBrowserDeps, id: string, expiresAt: string, owner: Owner) =>
  crypto.hmacSha256(key, `known-browser|${owner.id}|${id}|${expiresAt}|${owner.passwordHash}`);

export async function issueKnownBrowser(
  deps: KnownBrowserDeps,
  owner: Owner,
  now: number,
): Promise<string> {
  const id = deps.crypto.randomToken(16);
  const expiresAt = String(now + KNOWN_BROWSER_MS);
  return `${id}.${expiresAt}.${await sign(deps, id, expiresAt, owner)}`;
}

/** The id of the known browser, or undefined for no, an old or a false token. */
export async function knownBrowserId(
  deps: KnownBrowserDeps,
  token: string | undefined,
  owner: Owner,
  now: number,
): Promise<string | undefined> {
  const [, id, expiresAt, mac] = TOKEN.exec(token ?? "") ?? [];
  if (id === undefined || expiresAt === undefined || mac === undefined) return undefined;
  const real = deps.crypto.timingSafeEqual(mac, await sign(deps, id, expiresAt, owner));
  return real && now < Number(expiresAt) ? id : undefined;
}
