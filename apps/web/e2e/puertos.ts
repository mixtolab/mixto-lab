/**
 * The ports of a run of the walkthroughs (ADR 0235). None is written: each run takes free ports on
 * starting and holds them until its process dies.
 *
 * Holding a port is having open the UDP socket of its same number: the system does not let two
 * processes have it, releases it only when the process dies (no files or locks are left) and does
 * not get in the way of the TCP server that listens there afterwards. That way two runs never
 * choose the same one, not even in the minutes that pass between choosing it and using it.
 *
 * They are chosen between `DESDE` and `HASTA`, below those the system hands out on its own (from
 * 32768 on Linux and 49152 on macOS): neither an outgoing connection nor a server that asks for
 * «any one» falls on them. Only a program that asks for exactly that number after it is chosen
 * could: that server does not start and the run fails saying so.
 */
import { randomInt } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { createServer } from "node:net";

const DESDE = 20_000;
const HASTA = 30_000;

/** With this variable the child processes of a run use the ports it holds. */
export const VARIABLE_DE_PUERTOS = "FLOWS_PUERTOS";

/**
 * All the addresses on which someone may be listening on the port. They are tried one by one: on
 * macOS, listening on one address does not fail because of whoever listens on all, nor the other
 * way round.
 */
const DIRECCIONES = ["127.0.0.1", "0.0.0.0", "::1", "::"] as const;

export interface Reserva<N extends string> {
  puertos: Record<N, number>;
  liberar(): Promise<void>;
}

/** Those held by this process. They are kept so their sockets stay open. */
const retenidos = new Set<Socket>();

function codigoDe(error: unknown): unknown {
  return typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
}

function ocupado(error: unknown): boolean {
  return codigoDe(error) === "EADDRINUSE" || codigoDe(error) === "EACCES";
}

function retener(puerto: number): Promise<Socket | null> {
  return new Promise((resolve, reject) => {
    const socket = createSocket("udp4");
    socket.once("error", (error) => {
      socket.close();
      if (ocupado(error)) resolve(null);
      else reject(error);
    });
    socket.bind({ port: puerto, address: "127.0.0.1", exclusive: true }, () => {
      socket.unref();
      resolve(socket);
    });
  });
}

function sePuedeEscuchar(puerto: number, direccion: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const servidor = createServer();
    servidor.once("error", (error) => {
      const codigo = codigoDe(error);
      // A machine without IPv6 has nobody to occupy those addresses.
      if (codigo === "EADDRNOTAVAIL" || codigo === "EAFNOSUPPORT") resolve(true);
      else if (ocupado(error)) resolve(false);
      else reject(error);
    });
    servidor.listen({ port: puerto, host: direccion, exclusive: true }, () => {
      servidor.close(() => resolve(true));
    });
  });
}

async function nadieEscucha(puerto: number): Promise<boolean> {
  for (const direccion of DIRECCIONES) {
    if (!(await sePuedeEscuchar(puerto, direccion))) return false;
  }
  return true;
}

/** Those of the range, a whole turn from a random point. */
function* alAzar(): Generator<number> {
  const cuantos = HASTA - DESDE;
  const desde = randomInt(cuantos);
  for (let i = 0; i < cuantos; i += 1) yield DESDE + ((desde + i) % cuantos);
}

async function soltar(socket: Socket): Promise<void> {
  retenidos.delete(socket);
  await new Promise<void>((resolve) => socket.close(() => resolve()));
}

function estanTodos<N extends string>(
  puertos: Partial<Record<N, number>>,
  nombres: readonly N[],
): puertos is Record<N, number> {
  return nombres.every((nombre) => Number.isInteger(puertos[nombre]));
}

/** A free and held port for each name. */
export async function reservarPuertos<N extends string>(
  nombres: readonly N[],
  candidatos: Iterable<number> = alAzar(),
): Promise<Reserva<N>> {
  const puertos: Partial<Record<N, number>> = {};
  const mios: Socket[] = [];
  const liberar = async () => {
    await Promise.all(mios.splice(0).map(soltar));
  };
  const porDar = [...nombres];
  for (const puerto of candidatos) {
    const nombre = porDar[0];
    if (nombre === undefined) break;
    const socket = await retener(puerto);
    if (socket === null) continue;
    retenidos.add(socket);
    if (!(await nadieEscucha(puerto))) {
      await soltar(socket);
      continue;
    }
    mios.push(socket);
    puertos[nombre] = puerto;
    porDar.shift();
  }
  if (!estanTodos(puertos, nombres)) {
    await liberar();
    throw new Error(`no hay ${nombres.length} puertos libres para los recorridos`);
  }
  return { puertos, liberar };
}

/**
 * The ports of this run: the first process that asks for them takes them and leaves them in the
 * environment, which the servers and test processes it launches inherit. That first process is
 * Playwright's (or the script that starts the app), which lives as long as the run.
 */
export async function puertosDeLaCorrida<N extends string>(
  nombres: readonly N[],
): Promise<Record<N, number>> {
  const heredados = process.env[VARIABLE_DE_PUERTOS];
  if (heredados === undefined || heredados === "") {
    const { puertos } = await reservarPuertos(nombres);
    process.env[VARIABLE_DE_PUERTOS] = JSON.stringify(puertos);
    return puertos;
  }
  const leidos: unknown = JSON.parse(heredados);
  const puertos: Partial<Record<N, number>> = {};
  for (const nombre of nombres) {
    const puerto: unknown =
      typeof leidos === "object" && leidos !== null ? Reflect.get(leidos, nombre) : undefined;
    if (typeof puerto === "number") puertos[nombre] = puerto;
  }
  if (!estanTodos(puertos, nombres)) {
    throw new Error(`${VARIABLE_DE_PUERTOS} no trae los puertos de los recorridos: quítala`);
  }
  return puertos;
}
