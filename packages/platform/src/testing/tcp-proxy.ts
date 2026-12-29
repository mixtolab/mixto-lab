/**
 * A test TCP middleman between a client and a service, on the same machine, that can stop passing
 * bytes without closing anything: like a network cut without notice, or a stopped service the
 * system still lets connect to. It serves the adapter deadline tests (ADR 0097); it knows nothing
 * of the protocol.
 *
 * Pass mode (`mode`):
 * - `pass`: everything passes.
 * - `hold-replies`: what goes to the service arrives, and what returns is kept. The service
 *   runs it and the client does not find out: the response was lost.
 * - `hold-all`: nothing passes in either direction: the service accepts and does not answer, or is
 *   stopped.
 *
 * What was kept is delivered on returning to `pass`, only on the connections still open. The mode
 * also applies to connections opened afterwards. `down()` closes everything and stops accepting
 * (the service went down); `up()` accepts again on the same port.
 */
import { connect, createServer, type Server, type Socket } from "node:net";

export type TcpProxyMode = "pass" | "hold-replies" | "hold-all";

export interface TcpProxy {
  /** The port, on 127.0.0.1, the client connects to instead of the service. */
  readonly port: number;
  mode(mode: TcpProxyMode): void;
  down(): Promise<void>;
  up(): Promise<void>;
  /** How many connections it has open, and how many the client side closed since it started. */
  counts(): { open: number; closedByClient: number; accepted: number };
  close(): Promise<void>;
}

interface Pipe {
  readonly client: Socket;
  readonly service: Socket;
  readonly held: { readonly to: Socket; readonly bytes: Buffer }[];
}

export async function startTcpProxy(target: { host: string; port: number }): Promise<TcpProxy> {
  const pipes = new Set<Pipe>();
  let current: TcpProxyMode = "pass";
  let closedByClient = 0;
  let accepted = 0;
  let server: Server | undefined;
  let port = 0;

  const holds = (towardsClient: boolean): boolean =>
    current === "hold-all" || (current === "hold-replies" && towardsClient);

  const listen = async (): Promise<void> => {
    const next = createServer((client) => {
      accepted += 1;
      const service = connect(target.port, target.host);
      const pipe: Pipe = { client, service, held: [] };
      pipes.add(pipe);
      const forward = (to: Socket, towardsClient: boolean) => (bytes: Buffer) => {
        if (holds(towardsClient)) pipe.held.push({ to, bytes });
        else to.write(bytes);
      };
      client.on("data", forward(service, false));
      service.on("data", forward(client, true));
      client.on("close", () => {
        if (pipes.delete(pipe)) closedByClient += 1;
        service.destroy();
      });
      service.on("close", () => {
        pipes.delete(pipe);
        client.destroy();
      });
      client.on("error", () => {});
      service.on("error", () => {});
    });
    await new Promise<void>((resolve, reject) => {
      next.once("error", reject);
      next.listen(port, "127.0.0.1", () => {
        next.off("error", reject);
        resolve();
      });
    });
    const address = next.address();
    if (address === null || typeof address === "string") throw new Error("The proxy has no port");
    port = address.port;
    server = next;
  };
  await listen();

  const stopListening = async (): Promise<void> => {
    for (const pipe of [...pipes]) {
      pipes.delete(pipe);
      pipe.client.destroy();
      pipe.service.destroy();
    }
    const closing = server;
    server = undefined;
    if (closing) await new Promise<void>((resolve) => closing.close(() => resolve()));
  };

  return {
    get port() {
      return port;
    },
    mode(next) {
      current = next;
      for (const pipe of pipes) {
        for (let i = 0; i < pipe.held.length; ) {
          const item = pipe.held[i];
          if (item === undefined) break;
          const towardsClient = item.to === pipe.client;
          if (holds(towardsClient)) {
            i += 1;
            continue;
          }
          pipe.held.splice(i, 1);
          item.to.write(item.bytes);
        }
      }
    },
    down: stopListening,
    up: listen,
    counts: () => ({ open: pipes.size, closedByClient, accepted }),
    close: stopListening,
  };
}
