/**
 * A test mail server: it speaks just enough SMTP to receive a message and keep it in memory,
 * without encryption or users. It serves to test sending without a real server and for the
 * walkthroughs to read the mail the app sent.
 */
import { createServer, type Server, type Socket } from "node:net";

export interface ReceivedMail {
  /** Sender and recipients of the SMTP conversation (the envelope). */
  envelopeFrom: string;
  envelopeTo: string[];
  /** Message headers, with the name in lower case and the value already decoded. */
  headers: Record<string, string>;
  subject: string;
  /** Text body, already decoded. */
  text: string;
  /** The message as it arrived over the network. */
  raw: string;
}

export interface FakeSmtpServer {
  host: string;
  port: number;
  /** Messages received, from the oldest to the newest. */
  messages: ReceivedMail[];
  /** Waits until there are at least `count` messages. Throws if the time passes. */
  waitForMessages(count: number, timeoutMs?: number): Promise<ReceivedMail[]>;
  close(): Promise<void>;
}

export interface FakeSmtpOptions {
  /** Fixed port. Without it, the system picks a free one. */
  port?: number;
  /** Recipients the server rejects, to test that path. */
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

/** Encoded words of a header: `=?UTF-8?Q?...?=` or `=?UTF-8?B?...?=`. */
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
  // A long header goes on in the next line, which starts with a space.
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
    // The bytes are kept one by one in a text, so as not to split a character between two chunks.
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
        // It offers no encryption or users: whoever demands either of the two must not be able to
        // send.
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
          // The message ends with a single dot on a line.
          const end = buffer.startsWith(".\r\n") ? 0 : buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          const data = end === 0 ? "" : buffer.slice(0, end + 2);
          buffer = buffer.slice(end === 0 ? 3 : end + 5);
          inData = false;
          // A line that started with a dot travels with two: the extra one is removed.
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
