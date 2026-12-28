import { once } from "node:events";
import { createServer, request, type IncomingMessage } from "node:http";
import { connect, type AddressInfo } from "node:net";

// The installation's own proxy, as small as it can be: it says who is visiting, and that the visitor used https.
// Task 13.8 brings the real one.

/** Tests set the visitor's address with it. */
export const VISITOR_HEADER = "x-test-visitor";

function headersOf({ headers }: IncomingMessage) {
  const { [VISITOR_HEADER]: visitor = "192.0.2.1", ...others } = headers;
  // Like a real proxy, it adds to what the visitor claims.
  const forwarded = [headers["x-forwarded-for"], visitor].flat().filter(Boolean).join(", ");
  return { ...others, "x-forwarded-for": forwarded, "x-forwarded-proto": "https" };
}

/** `target` is asked for each request: the program may have another port after a new start. */
export async function startProxy(target: () => number) {
  const server = createServer((incoming, outgoing) => {
    const { method, url: path } = incoming;
    const forwarded = request({
      host: "127.0.0.1",
      port: target(),
      method,
      path,
      headers: headersOf(incoming),
    });
    forwarded.on("response", (response) => {
      outgoing.writeHead(response.statusCode ?? 502, response.headers);
      outgoing.flushHeaders();
      response.pipe(outgoing);
      response.on("error", () => outgoing.destroy());
    });
    // An answer that breaks off on one side breaks off on the other.
    forwarded.on("error", () => outgoing.destroy());
    outgoing.on("close", () => forwarded.destroy());
    incoming.pipe(forwarded);
  });
  server.on("upgrade", (incoming, client, head) => {
    const upstream = connect(target(), "127.0.0.1", () => {
      const lines = Object.entries(headersOf(incoming)).map(([k, v]) => `${k}: ${String(v)}\r\n`);
      upstream.write(`GET ${incoming.url ?? "/"} HTTP/1.1\r\n${lines.join("")}\r\n`);
      upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
    for (const [one, other] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      one.on("error", () => other.destroy());
      one.on("close", () => other.destroy());
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    url: new URL(`http://127.0.0.1:${String(port)}`),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
