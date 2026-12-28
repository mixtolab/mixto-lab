/**
 * Un servidor de mentira que habla lo justo del protocolo de MongoDB para que el controlador se
 * conecte y lea. Sirve para lo que un servidor suelto no puede mostrar: un conjunto de réplicas que
 * anuncia los nombres que la prueba quiera, y cuántas veces se le conectaron.
 *
 * Escrito a partir de la descripción pública del protocolo (mensajes `OP_MSG`, y `OP_QUERY` para el
 * saludo). Sin credencial: la identificación se prueba contra el servidor de verdad.
 */
import { type AddressInfo, createServer, type Socket } from "node:net";
import { BSON, type Document } from "mongodb";

const OP_REPLY = 1;
const OP_QUERY = 2004;
const OP_MSG = 2013;
const HEADER = 16;

export interface SimulatedServer {
  readonly port: number;
  /** Lo que dice de sí mismo. Se puede cambiar en cualquier momento. */
  hello: Document;
  /** Si exige permisos. Sin ellos, contesta a cualquiera lo que solo administra. */
  accessControl: boolean;
  /** Una orden que recibe y no contesta nunca. */
  silentOn: string | null;
  /** La última lectura que le pidieron, tal como llegó. */
  readonly lastFind: Document | null;
  /** Cuántas conexiones ha recibido. */
  readonly connections: number;
  close(): Promise<void>;
}

/** El saludo de un servidor suelto que admite la versión del controlador. */
const BASE_HELLO: Document = {
  ok: 1,
  helloOk: true,
  isWritablePrimary: true,
  maxBsonObjectSize: 16 * 1024 * 1024,
  maxMessageSizeBytes: 48_000_000,
  maxWriteBatchSize: 100_000,
  logicalSessionTimeoutMinutes: 30,
  minWireVersion: 0,
  maxWireVersion: 25,
  readOnly: false,
};

/** `name` es el valor que devuelve en su única colección, para saber cuál contestó. */
export async function startSimulatedServer(
  name: string,
  hello: Document = {},
): Promise<SimulatedServer> {
  const sockets = new Set<Socket>();
  let connections = 0;
  let current = hello;
  let accessControl = true;
  let silentOn: string | null = null;
  let lastFind: Document | null = null;

  const answer = (command: Document): Document => {
    const [order] = Object.keys(command);
    const cursor = (collection: string, firstBatch: Document[]) => ({
      ok: 1,
      cursor: { id: BSON.Long.ZERO, ns: `${command.$db}.${collection}`, firstBatch },
    });
    switch (order) {
      case "hello":
      case "ismaster":
      case "isMaster":
        return { ...BASE_HELLO, ...current, ismaster: current.isWritablePrimary ?? true };
      case "connectionStatus":
        return { ok: 1, authInfo: { authenticatedUsers: [], authenticatedUserPrivileges: [] } };
      case "buildInfo":
        return { ok: 1, version: "8.0.0" };
      case "listCollections":
        return cursor("$cmd.listCollections", [{ name: "servidor", type: "view" }]);
      case "find":
        lastFind = command;
        return cursor("servidor", [{ nombre: name }]);
      case "endSessions":
      case "killSessions":
        return { ok: 1 };
      case "getCmdLineOpts":
        if (!accessControl) return { ok: 1, argv: ["mongod"], parsed: {} };
        return { ok: 0, code: 13, codeName: "Unauthorized", errmsg: "not authorized" };
      default:
        return { ok: 0, code: 13, codeName: "Unauthorized", errmsg: `not allowed: ${order}` };
    }
  };

  /** La respuesta; `null` si no se contesta y `undefined` si no se entiende lo que llegó. */
  const reply = (message: Buffer): Buffer | null | undefined => {
    const id = message.readInt32LE(4);
    const kind = message.readInt32LE(12);
    let prefix: Buffer;
    let body: Uint8Array;
    if (kind === OP_MSG) {
      // Tras las marcas viene la sección 0: la orden entera en un documento.
      const start = HEADER + 5;
      const length = message.readInt32LE(start);
      const command = BSON.deserialize(message.subarray(start, start + length));
      if (silentOn !== null && Object.keys(command)[0] === silentOn) return null;
      body = BSON.serialize(answer(command));
      prefix = Buffer.alloc(5);
    } else if (kind === OP_QUERY) {
      const start = message.indexOf(0, HEADER + 4) + 1 + 8;
      const length = message.readInt32LE(start);
      body = BSON.serialize(answer(BSON.deserialize(message.subarray(start, start + length))));
      prefix = Buffer.alloc(20);
      prefix.writeInt32LE(1, 16);
    } else {
      return undefined;
    }
    const header = Buffer.alloc(HEADER);
    header.writeInt32LE(HEADER + prefix.length + body.length, 0);
    header.writeInt32LE(id, 8);
    header.writeInt32LE(kind === OP_MSG ? OP_MSG : OP_REPLY, 12);
    return Buffer.concat([header, prefix, body]);
  };

  const server = createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    // Un corte del otro lado no es un error de la prueba.
    socket.on("error", () => {});
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= HEADER && pending.length >= pending.readInt32LE(0)) {
        const length = pending.readInt32LE(0);
        const out = reply(pending.subarray(0, length));
        pending = pending.subarray(length);
        if (out === undefined) socket.destroy();
        else if (out !== null) socket.write(out);
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

  return {
    port: (server.address() as AddressInfo).port,
    get hello() {
      return current;
    },
    set hello(next) {
      current = next;
    },
    get accessControl() {
      return accessControl;
    },
    set accessControl(next) {
      accessControl = next;
    },
    get silentOn() {
      return silentOn;
    },
    set silentOn(next) {
      silentOn = next;
    },
    get lastFind() {
      return lastFind;
    },
    get connections() {
      return connections;
    },
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise((done) => {
        server.close(() => done());
      });
    },
  };
}
