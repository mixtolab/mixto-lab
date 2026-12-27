/**
 * Un intermediario TCP de prueba entre un cliente y un servicio, en la misma máquina, que puede
 * dejar de pasar bytes sin cerrar nada: como una red que se cortó sin aviso, o un servicio
 * detenido que el sistema todavía deja conectar. Sirve a las pruebas de plazos de los adaptadores
 * (ADR 0097); no sabe nada del protocolo.
 *
 * Modo de paso (`mode`):
 * - `pass`: todo pasa.
 * - `hold-replies`: lo que va hacia el servicio llega, y lo que vuelve se guarda. El servicio
 *   ejecuta y el cliente no se entera: la respuesta se perdió.
 * - `hold-all`: no pasa nada en ningún sentido: el servicio acepta y no contesta, o está detenido.
 *
 * Lo guardado se entrega al volver a `pass`, solo en las conexiones que siguen abiertas. El modo
 * vale también para las conexiones que se abren después.
 * `down()` cierra todo y deja de aceptar (el servicio se cayó); `up()` vuelve a aceptar en el
 * mismo puerto.
 */
import { connect, createServer, type Server, type Socket } from "node:net";

export type TcpProxyMode = "pass" | "hold-replies" | "hold-all";

export interface TcpProxy {
  /** El puerto, en 127.0.0.1, al que se conecta el cliente en vez de al servicio. */
  readonly port: number;
  mode(mode: TcpProxyMode): void;
  down(): Promise<void>;
  up(): Promise<void>;
  /** Cuántas conexiones tiene abiertas, y cuántas cerró el lado del cliente desde que partió. */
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
