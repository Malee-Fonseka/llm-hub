import { InvalidEnvError } from "@llm-hub/worker/settings";
import { describe, expect, it } from "vitest";
import { loadSettings } from "../src/settings.js";
import { settings } from "./site.js";

const { NODE_TOKEN, TOTP_ENC_KEY, API_KEY_PEPPER } = settings;
const good = { PUBLIC_URL: "https://hub.example.com", NODE_TOKEN, TOTP_ENC_KEY, API_KEY_PEPPER };

/** What is wrong with the settings, when these take the place of good ones. */
function issues(changes: Record<string, string | undefined>): readonly string[] {
  try {
    loadSettings({ ...good, ...changes });
    return [];
  } catch (error) {
    if (error instanceof InvalidEnvError) return error.issues;
    throw error;
  }
}

describe("settings", () => {
  it("need an address and three secrets", () => {
    expect(loadSettings({ ...good, HOST: "", UNKNOWN: "x" })).toEqual({
      ...good,
      DATABASE_FILE: "llm-hub.db",
      BACKUP_FOLDER: "backups",
      HOST: "127.0.0.1",
      PORT: 8080,
    });
    const names = Object.keys(good);
    const missing = issues(Object.fromEntries(names.map((name) => [name, ""])));
    expect(missing.map((issue) => issue.split(":")[0])).toEqual(names);
  });

  it.each([
    ["https://Hub.Example.com/", "https://hub.example.com"],
    [" https://hub.example.com:443 ", "https://hub.example.com"],
    ["https://hub.example.com:8443", "https://hub.example.com:8443"],
    ["http://localhost:8080", "http://localhost:8080"],
    ["http://[::1]:8080", "http://[::1]:8080"],
  ])("take the address %j", (text, origin) => {
    expect(loadSettings({ ...good, PUBLIC_URL: text }).PUBLIC_URL).toBe(origin);
  });

  it.each([
    ["hub.example.com", "must be an address"],
    ["ftp://hub.example.com", "must be an address"],
    ["http://hub.example.com", "must start with https://"],
    ["http://192.168.1.20:8080", "must start with https://"],
    ["http://localhost.example.com", "must start with https://"],
    ["https://hub.example.com/llm", "must end after the host name"],
    ["https://hub.example.com/?a=1", "must end after the host name"],
    ["https://somebody:pass@hub.example.com", "must end after the host name"],
  ])("refuse the address %j", (text, message) => {
    expect(issues({ PUBLIC_URL: text })).toEqual([expect.stringContaining(message)]);
  });

  it.each([
    ["NODE_TOKEN", "too-short"],
    ["TOTP_ENC_KEY", "bm90IDMyIGJ5dGVz"],
    ["API_KEY_PEPPER", "§§§"],
    ["HOST", "everywhere"],
    ["PORT", "65536"],
    ["PORT", "http"],
  ])("name %s when it is wrong, and do not repeat it", (name, value) => {
    const found = issues({ [name]: value });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(new RegExp(`^${name}: `));
    expect(found[0]).not.toContain(value);
  });
});
