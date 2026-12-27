/**
 * Un intermediario TCP de prueba entre un pool y Postgres, en la misma máquina, que puede dejar de
 * pasar bytes sin cerrar nada: como una red que se cortó sin aviso (ADR 0088). Las conexiones
 * trabadas no responden nunca, así que lo único que puede terminarlas es quien las usa.
 *
 * - `stall()` traba las conexiones abiertas en ese momento; las que se abren después pasan.
 *   Lo que llega a una trabada se guarda.
 * - `deliver()` entrega lo guardado y las destraba: la red volvió, y lo que estaba en camino llega
 *   tarde. Solo a las que siguen abiertas.
 * - `cut()` corta de golpe las conexiones abiertas, como una base que se reinicia.
 * - `counts()` dice cuántas hay abiertas y cuántas cerró el lado del pool.
 *
 * Con `{ keepServerOpen: true }` (ADR 0134), el cierre que hace el lado del pool no le llega a la
 * base: su lado queda abierto, como cuando la red murió y la base no se entera de que el cliente
 * se fue. Esa conexión a la base la termina la base (sus plazos de sesión) o `close()`. Sin la
 * opción, todo es como antes: el cierre del pool cierra el lado de la base.
 */
import { connect, createServer, type Server, type Socket } from "node:net";

export interface StallingProxyOptions {
  /** El cierre del lado del pool no le llega a la base. Por defecto, sí le llega. */
  readonly keepServerOpen?: boolean;
}

export interface StallingProxy {
  /** La dirección de la base, pasando por el intermediario. */
  readonly url: string;
  stall(): void;
  deliver(): void;
  cut(): void;
  /** Cuántas conexiones abiertas tiene, y cuántas cerró el lado del pool desde que partió. */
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
  /** El lado de la base de las conexiones que el pool cerró, si su cierre no le llega. */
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
