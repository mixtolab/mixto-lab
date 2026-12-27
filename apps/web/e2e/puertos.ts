/**
 * Los puertos de una corrida de los recorridos (ADR 0235). Ninguno está escrito: cada
 * corrida toma puertos libres al arrancar y los retiene hasta que su proceso muere.
 *
 * Retener un puerto es tener abierto el socket UDP de su mismo número: el sistema no deja que dos
 * procesos lo tengan, lo suelta solo cuando el proceso muere (no quedan archivos ni candados) y no
 * estorba al servidor TCP que después escucha ahí. Así dos corridas nunca eligen el mismo, tampoco
 * en los minutos que pasan entre elegirlo y usarlo.
 *
 * Se eligen entre `DESDE` y `HASTA`, por debajo de los que el sistema reparte solo (desde 32768 en
 * Linux y 49152 en macOS): ni una conexión saliente ni un servidor que pide «uno cualquiera» caen
 * encima. Solo podría un programa que pida justo ese número después de elegido: ese servidor no
 * arranca y la corrida falla diciéndolo.
 */
import { randomInt } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { createServer } from "node:net";

const DESDE = 20_000;
const HASTA = 30_000;

/** Con esta variable los procesos hijos de una corrida usan los puertos que ella retiene. */
export const VARIABLE_DE_PUERTOS = "FLOWS_PUERTOS";

/**
 * Todas las direcciones en que puede haber alguien escuchando en el puerto. Se prueban una por una:
 * en macOS, escuchar en una dirección no falla por quien escucha en todas, ni al revés.
 */
const DIRECCIONES = ["127.0.0.1", "0.0.0.0", "::1", "::"] as const;

export interface Reserva<N extends string> {
  puertos: Record<N, number>;
  liberar(): Promise<void>;
}

/** Los retenidos por este proceso. Se guardan para que sus sockets sigan abiertos. */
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
      // Un equipo sin IPv6 no tiene quién ocupe esas direcciones.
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

/** Los del rango, una vuelta entera desde un punto al azar. */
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

/** Un puerto libre y retenido para cada nombre. */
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
 * Los puertos de esta corrida: el primer proceso que los pide los toma y los deja en el entorno,
 * que heredan los servidores y los procesos de prueba que lanza. Ese primer proceso es el de
 * Playwright (o el guion que arranca la app), que vive lo que dura la corrida.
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
