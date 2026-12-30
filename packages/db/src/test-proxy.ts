/**
 * A test TCP middleman between a pool and Postgres, on the same machine, that can stop passing
 * bytes without closing anything: like a network cut without notice (ADR 0088). The stuck
 * connections never respond, so the only one that can end them is whoever uses them.
 *
 * - `stall()` gets stuck the connections open at that moment; those opened later pass.
 *   What arrives at a stuck one is kept.
 * - `deliver()` delivers what was kept and unsticks them: the network came back, and what was on
 *   the way arrives
 *   late. Only to those still open.
 * - `cut()` abruptly cuts the open connections, like a database that restarts.
 * - `counts()` says how many are open and how many the pool side closed.
 *
 * With `{ keepServerOpen: true }` (ADR 0134), the close the pool side makes does not reach the
 * database: its side stays open, as when the network died and the database does not find out the
 * client left. That connection to the database is ended by the database (its session deadlines) or
 * `close()`. Without the option, everything is as before: the pool's close closes the database
 * side.
 */
import { connect, createServer, type Server, type Socket } from "node:net";

export interface StallingProxyOptions {
  /** The close from the pool side does not reach the database. By default, it does. */
  readonly keepServerOpen?: boolean;
}

export interface StallingProxy {
  /** The database address, going through the middleman. */
  readonly url: string;
  stall(): void;
  deliver(): void;
  cut(): void;
  /** How many open connections it has, and how many the pool side closed since it started. */
  counts(): { open: number; closedByClient: number };
  close(): Promise<void>;
}

interface Pipe {
  readonly client: Socket;
  readonly server: Socket;
  stalled: boolean;
  readonly held: { readonly to: Socket; readonly bytes: Buffer }[];
}

export async function startStallingProxy(
  databaseUrl: string,
  options: StallingProxyOptions = {},
): Promise<StallingProxy> {
  const target = new URL(databaseUrl);
  const pipes = new Set<Pipe>();
  /** The database side of the connections the pool closed, if its close does not reach it. */
  const keptOpen = new Set<Socket>();
  let closedByClient = 0;

  const server: Server = createServer((client) => {
    const upstream = connect(Number(target.port || 5432), target.hostname);
    const pipe: Pipe = { client, server: upstream, stalled: false, held: [] };
    pipes.add(pipe);
    const forward = (to: Socket) => (bytes: Buffer) => {
      if (pipe.stalled) pipe.held.push({ to, bytes });
      else to.write(bytes);
    };
    client.on("data", forward(upstream));
    upstream.on("data", forward(client));
    client.on("close", () => {
      if (pipes.delete(pipe)) closedByClient += 1;
      if (options.keepServerOpen === true && !upstream.destroyed) keptOpen.add(upstream);
      else upstream.destroy();
    });
    upstream.on("close", () => {
      pipes.delete(pipe);
      keptOpen.delete(upstream);
      client.destroy();
    });
    client.on("error", () => {});
    upstream.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The proxy has no port");

  const url = new URL(databaseUrl);
  url.hostname = "127.0.0.1";
  url.port = String(address.port);

  return {
    url: url.toString(),
    stall() {
      for (const pipe of pipes) pipe.stalled = true;
    },
    deliver() {
      for (const pipe of pipes) {
        pipe.stalled = false;
        for (const { to, bytes } of pipe.held.splice(0)) to.write(bytes);
      }
    },
    cut() {
      for (const pipe of [...pipes]) {
        pipes.delete(pipe);
        pipe.server.destroy();
        pipe.client.destroy();
      }
    },
    counts: () => ({ open: pipes.size, closedByClient }),
    async close() {
      for (const pipe of pipes) {
        pipe.client.destroy();
        pipe.server.destroy();
      }
      for (const upstream of keptOpen) upstream.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
