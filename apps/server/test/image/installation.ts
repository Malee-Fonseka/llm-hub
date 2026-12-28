import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const COMPOSE = fileURLToPath(
  new URL("../../../../infra/server/docker-compose.yml", import.meta.url).href,
);
/** For names that end in `localhost`, Caddy makes a certificate itself. */
export const HOST = "hub.localhost";

/**
 * The real Compose file with a project name, volumes, image name and ports of its own: an installation on the same
 * machine is not touched.
 */
export function installation() {
  const folder = mkdtempSync(join(tmpdir(), "llm-hub-image-"));
  const project = `llm-hub-test-${randomBytes(4).toString("hex")}`;
  const secret = () => randomBytes(32).toString("base64");
  const secrets = { NODE_TOKEN: secret(), TOTP_ENC_KEY: secret(), API_KEY_PEPPER: secret() };
  const own = join(folder, "own.yml");
  writeFileSync(
    own,
    `services:
  app:
    image: ${project}
  caddy:
    ports: !override ["127.0.0.1::80", "127.0.0.1::443"]
volumes:
  data: { name: ${project}-data }
  backups: { name: ${project}-backups }
  certificates: { name: ${project}-certificates }
`,
  );

  /** Runs `docker compose` and returns what it writes; `input` goes to its standard input. */
  const compose = (args: readonly string[], input: string | Buffer = ""): string => {
    const all = ["compose", "-p", project, "-f", COMPOSE, "-f", own, ...args];
    const { status, stdout, stderr } = spawnSync("docker", all, {
      env: { ...process.env, ...secrets, DOMAIN: HOST },
      input,
      maxBuffer: 1024 ** 3,
    });
    if (status !== 0) {
      throw new Error(`docker compose ${args.join(" ")}: ${String(status)}\n${stderr.toString()}`);
    }
    return stdout.toString();
  };
  /** Docker chooses the port, and another one after each start. */
  const portOf = (inside: number) =>
    Number(/:(\d+)\s*$/.exec(compose(["port", "caddy", String(inside)]))?.[1]);

  return {
    secrets,
    folder,
    compose,
    portOf,
    /** Caddy's own authority, which signed the certificate. */
    authority: () => {
      const file = join(folder, "root.crt");
      compose(["cp", "caddy:/data/caddy/pki/authorities/local/root.crt", file]);
      return readFileSync(file);
    },
    remove: () => {
      compose(["down", "--volumes", "--rmi", "local", "--timeout", "2"]);
      spawnSync("docker", ["image", "rm", project]);
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
