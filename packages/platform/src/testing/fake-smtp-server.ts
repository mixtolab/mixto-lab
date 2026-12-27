/**
 * Servidor de correo de prueba: habla lo justo de SMTP para recibir un mensaje y guardarlo en
 * memoria, sin cifrado ni usuarios. Sirve para probar el envío sin un servidor real y para que
 * los recorridos lean el correo que mandó la app.
 */
import { createServer, type Server, type Socket } from "node:net";

export interface ReceivedMail {
  /** Remitente y destinatarios de la conversación SMTP (el sobre). */
  envelopeFrom: string;
  envelopeTo: string[];
  /** Cabeceras del mensaje, con el nombre en minúsculas y el valor ya decodificado. */
  headers: Record<string, string>;
  subject: string;
  /** Cuerpo de texto, ya decodificado. */
  text: string;
  /** El mensaje tal como llegó por la red. */
  raw: string;
}

export interface FakeSmtpServer {
  host: string;
  port: number;
  /** Mensajes recibidos, del más viejo al más nuevo. */
  messages: ReceivedMail[];
  /** Espera hasta que haya al menos `count` mensajes. Lanza si pasa el tiempo. */
  waitForMessages(count: number, timeoutMs?: number): Promise<ReceivedMail[]>;
  close(): Promise<void>;
}

export interface FakeSmtpOptions {
  /** Puerto fijo. Sin él, el sistema elige uno libre. */
  port?: number;
  /** Destinatarios que el servidor rechaza, para probar ese camino. */
  rejectRecipients?: readonly string[];
}

const addressOf = (argument: string): string => /<([^>]*)>/.exec(argument)?.[1] ?? "";

function decodeQuotedPrintable(text: string): Buffer {
  const joined = text.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < joined.length; i += 1) {
    const hex = joined[i] === "=" ? joined.slice(i + 1, i + 3) : "";
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(joined.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/** Palabras codificadas de una cabecera: `=?UTF-8?Q?...?=` o `=?UTF-8?B?...?=`. */
function decodeHeader(value: string): string {
  return value
    .replace(/(\?=)\s+(=\?)/g, "$1$2")
    .replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_all, kind: string, body: string) =>
      kind.toLowerCase() === "b"
        ? Buffer.from(body, "base64").toString("utf8")
        : decodeQuotedPrintable(body.replace(/_/g, " ")).toString("utf8"),
    );
}

function parseMail(raw: string, envelopeFrom: string, envelopeTo: string[]): ReceivedMail {
  const split = raw.indexOf("\r\n\r\n");
  const head = split === -1 ? raw : raw.slice(0, split);
  const body = split === -1 ? "" : raw.slice(split + 4);
  const headers: Record<string, string> = {};
  // Una cabecera larga sigue en la línea siguiente, que empieza con espacio.
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0)
      headers[line.slice(0, colon).toLowerCase()] = decodeHeader(line.slice(colon + 1).trim());
  }
  const encoding = (headers["content-transfer-encoding"] ?? "7bit").toLowerCase();
  const text =
    encoding === "base64"
      ? Buffer.from(body, "base64").toString("utf8")
      : encoding === "quoted-printable"
        ? decodeQuotedPrintable(body).toString("utf8")
        : Buffer.from(body, "latin1").toString("utf8");
  return {
    envelopeFrom,
    envelopeTo,
    headers,
    subject: headers.subject ?? "",
    text: text.replace(/\r\n/g, "\n").trimEnd(),
    raw,
  };
}

export async function startFakeSmtpServer(options: FakeSmtpOptions = {}): Promise<FakeSmtpServer> {
  const messages: ReceivedMail[] = [];
  const sockets = new Set<Socket>();
  const rejected = new Set(options.rejectRecipients ?? []);

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    // Los bytes se guardan uno a uno en un texto, para no partir un carácter entre dos trozos.
    socket.setEncoding("latin1");
    let buffer = "";
    let inData = false;
    let from = "";
    let to: string[] = [];
    const reply = (line: string) => socket.write(`${line}\r\n`);
    reply("220 mixto-prueba ESMTP");

    const onCommand = (line: string) => {
      const verb = line.split(/[ :]/)[0]?.toUpperCase() ?? "";
      if (verb === "EHLO" || verb === "HELO") {
        // No ofrece cifrado ni usuarios: quien exija alguno de los dos no debe poder mandar.
        socket.write("250-mixto-prueba\r\n250-8BITMIME\r\n250 SMTPUTF8\r\n");
      } else if (verb === "MAIL") {
        from = addressOf(line);
        to = [];
        reply("250 OK");
      } else if (verb === "RCPT") {
        const address = addressOf(line);
        if (rejected.has(address)) {
          reply("550 No existe esa casilla");
        } else {
          to.push(address);
          reply("250 OK");
        }
      } else if (verb === "DATA") {
        if (to.length === 0) {
          reply("503 Falta el destinatario");
        } else {
          inData = true;
          reply("354 Adelante");
        }
      } else if (verb === "RSET") {
        from = "";
        to = [];
        reply("250 OK");
      } else if (verb === "NOOP") {
        reply("250 OK");
      } else if (verb === "QUIT") {
        reply("221 Chao");
        socket.end();
      } else {
        reply("502 No se entiende");
      }
    };

    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        if (inData) {
          // El mensaje termina con un punto solo en una línea.
          const end = buffer.startsWith(".\r\n") ? 0 : buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          const data = end === 0 ? "" : buffer.slice(0, end + 2);
          buffer = buffer.slice(end === 0 ? 3 : end + 5);
          inData = false;
          // Una línea que empezaba con punto viaja con dos: se le quita el de más.
          messages.push(parseMail(data.replace(/^\.\./gm, "."), from, to));
          from = "";
          to = [];
          reply("250 Recibido");
        } else {
          const end = buffer.indexOf("\r\n");
          if (end === -1) return;
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          onCommand(line);
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("fake smtp has no port");

  return {
    host: "127.0.0.1",
    port: address.port,
    messages,
    async waitForMessages(count, timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs;
      while (messages.length < count) {
        if (Date.now() > deadline) {
          throw new Error(`expected ${count} mails, got ${messages.length}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return messages;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
