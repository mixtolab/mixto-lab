/**
 * Tests of the secret encryption. They show the task condition: encrypting, decrypting, rejecting
 * an altered text and rotating to a new key. The keys and secrets are made up.
 */
import { createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import { createLogger } from "./log";
import {
  createSecretBox,
  isSealedSecret,
  readSecretKeyring,
  SECRET_MAX_BYTES,
  type SecretBox,
  type SecretErrorReason,
  secretErrorReason,
  secretKeyringFrom,
} from "./secrets";

/** A fixed key for the tests: bytes 0 to 31. */
const KEY_1_BASE64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
const KEY_1 = `k1:${KEY_1_BASE64}`;
const newKey = (id: string) => `${id}:${randomBytes(32).toString("base64")}`;
const KEY_2 = newKey("k2");
const KEY_3 = newKey("k3");

const PURPOSE = "stored-secrets";
const CONTEXT = "workspace/w1/connection/c1/password";
const SECRET = "contraseña inventada ñ 🔑";

const boxWith = (current: string, readOnly?: string, purpose = PURPOSE): SecretBox =>
  createSecretBox({ keyring: secretKeyringFrom(current, readOnly), purpose });

const box = boxWith(KEY_1);

async function reasonOf(attempt: Promise<unknown>): Promise<SecretErrorReason | null> {
  try {
    await attempt;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return secretErrorReason(error);
  }
  throw new Error("se esperaba un rechazo");
}

const decode = (text: string) => Buffer.from(text, "base64url");
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

function partsOf(sealed: string) {
  const [format, keyId, nonce, data] = sealed.split(".");
  if (!format || !keyId || !nonce || !data) throw new Error("no es un texto sellado");
  return { format, keyId, nonce, data };
}

describe("cifrar y descifrar", () => {
  it("lo sellado abre con la misma llave y el mismo contexto", async () => {
    const sealed = await box.seal(SECRET, CONTEXT);
    expect(await box.open(sealed, CONTEXT)).toBe(SECRET);
  });

  it("el texto sellado no deja ver el secreto y dice con qué llave se selló", async () => {
    const sealed = await box.seal(SECRET, CONTEXT);
    expect(sealed).toMatch(/^mxs1\.k1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain(SECRET);
    expect(sealed).not.toContain(Buffer.from(SECRET).toString("base64url").slice(0, 12));
    expect(box.keyIdOf(sealed)).toBe("k1");
    expect(box.currentKeyId).toBe("k1");
    expect(isSealedSecret(sealed)).toBe(true);
    expect(isSealedSecret(SECRET)).toBe(false);
  });

  it("sellar dos veces lo mismo da dos textos distintos, y los dos abren", async () => {
    const sealed = await Promise.all(Array.from({ length: 50 }, () => box.seal(SECRET, CONTEXT)));
    expect(new Set(sealed).size).toBe(50);
    expect(new Set(sealed.map((s) => partsOf(s).nonce)).size).toBe(50);
    for (const one of sealed) expect(await box.open(one, CONTEXT)).toBe(SECRET);
  });

  it("guarda bien un texto vacío, uno largo y uno con saltos de línea", async () => {
    const samples = [
      "",
      "x".repeat(200_000),
      "-----BEGIN-----\nlínea 1\r\nlínea 2\n-----END-----\n",
    ];
    for (const sample of samples) {
      expect(await box.open(await box.seal(sample, CONTEXT), CONTEXT)).toBe(sample);
    }
  });

  it("un secreto que empieza con la marca de orden de bytes vuelve con ella", async () => {
    for (const sample of ["\uFEFFclave", "\uFEFF", "a\uFEFFb"]) {
      expect(await box.open(await box.seal(sample, CONTEXT), CONTEXT)).toBe(sample);
    }
  });

  it("no sella un texto con medio carácter suelto: al abrirlo saldría distinto", async () => {
    for (const broken of ["a\uD800b", "\uDC00", "fin\uD83D"]) {
      await expect(box.seal(broken, CONTEXT)).rejects.toMatchObject({
        code: "validation_failed",
        details: { field: "secret", problem: "malformed_text" },
      });
    }
    // A complete two-piece character can be sealed.
    expect(await box.open(await box.seal("🔑", CONTEXT), CONTEXT)).toBe("🔑");
  });

  it("no acepta un contexto con medio carácter suelto: dos contextos distintos quedarían iguales", async () => {
    await expect(box.seal(SECRET, "campo\uD800")).rejects.toThrow(/context/);
    const sealed = await box.seal(SECRET, CONTEXT);
    await expect(box.open(sealed, "campo\uDFFF")).rejects.toThrow(/context/);
  });

  it("no sella algo más grande que el tope", async () => {
    const tooBig = box.seal("x".repeat(SECRET_MAX_BYTES + 1), CONTEXT);
    await expect(tooBig).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("exige un contexto al sellar y al abrir", async () => {
    await expect(box.seal(SECRET, "")).rejects.toBeInstanceOf(AppError);
    const sealed = await box.seal(SECRET, CONTEXT);
    await expect(box.open(sealed, "")).rejects.toBeInstanceOf(AppError);
  });

  it("el formato es el escrito: otro programa lo abre con AES-256-GCM y la llave derivada", async () => {
    const sealed = await box.seal(SECRET, CONTEXT);
    const { keyId, nonce, data } = partsOf(sealed);
    const master = Buffer.from(KEY_1_BASE64, "base64");
    const key = Buffer.from(
      hkdfSync("sha256", master, Buffer.alloc(0), `mixto/secret-box/v1:${PURPOSE}`, 32),
    );
    const bytes = decode(data);
    const decipher = createDecipheriv("aes-256-gcm", key, decode(nonce));
    decipher.setAAD(Buffer.from(`mxs1.${keyId}.${CONTEXT}`));
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    const plain = Buffer.concat([
      decipher.update(bytes.subarray(0, bytes.length - 16)),
      decipher.final(),
    ]);
    expect(plain.toString("utf8")).toBe(SECRET);
  });

  it("abre un texto sellado guardado: el formato no cambia sin que esta prueba falle", async () => {
    // Sealed once, outside this code, with the test key and a fixed number.
    const stored =
      "mxs1.k1.AAECAwQFBgcICQoL.zVISE75Q3nmSK0-1ifBoOTLPV6u56fgLlBb8IfcKHjOljcldYzwTUDVslWFx";
    expect(await box.open(stored, CONTEXT)).toBe(SECRET);
  });
});

describe("rechazar un texto alterado", () => {
  it("cambiar un solo bit, en cualquier posición del número o de los datos, lo invalida", async () => {
    const sealed = await box.seal(SECRET, CONTEXT);
    const { format, keyId, nonce, data } = partsOf(sealed);
    const nonceBytes = decode(nonce);
    const dataBytes = decode(data);
    for (let i = 0; i < nonceBytes.length; i += 1) {
      const altered = Buffer.from(nonceBytes);
      altered[i] = (altered[i] ?? 0) ^ 0x01;
      const text = `${format}.${keyId}.${encode(altered)}.${data}`;
      expect(await reasonOf(box.open(text, CONTEXT))).toBe("rejected");
    }
    for (let i = 0; i < dataBytes.length; i += 1) {
      const altered = Buffer.from(dataBytes);
      altered[i] = (altered[i] ?? 0) ^ 0x80;
      const text = `${format}.${keyId}.${nonce}.${encode(altered)}`;
      expect(await reasonOf(box.open(text, CONTEXT))).toBe("rejected");
    }
  });

  it("recortar o alargar los datos lo invalida", async () => {
    const { format, keyId, nonce, data } = partsOf(await box.seal(SECRET, CONTEXT));
    const bytes = decode(data);
    const shorter = encode(bytes.subarray(0, bytes.length - 1));
    const longer = encode(Buffer.concat([bytes, Buffer.from([0])]));
    const onlyTag = encode(bytes.subarray(bytes.length - 16));
    for (const changed of [shorter, longer, onlyTag]) {
      const text = `${format}.${keyId}.${nonce}.${changed}`;
      expect(await reasonOf(box.open(text, CONTEXT))).toBe("rejected");
    }
  });

  it("un texto sellado no abre con otro contexto: no sirve copiado a otra fila u otro campo", async () => {
    const sealed = await box.seal(SECRET, CONTEXT);
    const others = [
      "workspace/w1/connection/c2/password",
      "workspace/w2/connection/c1/password",
      "workspace/w1/connection/c1/token",
      `${CONTEXT} `,
    ];
    for (const other of others) expect(await reasonOf(box.open(sealed, other))).toBe("rejected");
  });

  it("lo sellado para un uso no abre en otro", async () => {
    const sealed = await box.seal(SECRET, CONTEXT);
    const other = boxWith(KEY_1, undefined, "auth-flow");
    expect(await reasonOf(other.open(sealed, CONTEXT))).toBe("rejected");
  });

  it("cambiarle el identificador de llave por el de otra llave conocida lo invalida", async () => {
    const both = boxWith(KEY_1, KEY_2);
    const { format, nonce, data } = partsOf(await both.seal(SECRET, CONTEXT));
    expect(await reasonOf(both.open(`${format}.k2.${nonce}.${data}`, CONTEXT))).toBe("rejected");
  });

  it("una llave distinta con el mismo identificador no abre", async () => {
    const sealed = await box.seal(SECRET, CONTEXT);
    const impostor = boxWith(newKey("k1"));
    expect(await reasonOf(impostor.open(sealed, CONTEXT))).toBe("rejected");
  });

  it("un texto sellado con una llave que no está configurada dice cuál falta", async () => {
    const sealed = await boxWith(KEY_2).seal(SECRET, CONTEXT);
    try {
      await box.open(sealed, CONTEXT);
      throw new Error("se esperaba un rechazo");
    } catch (error) {
      expect(secretErrorReason(error)).toBe("unknown_key");
      expect((error as AppError).details.keyId).toBe("k2");
    }
  });

  it("lo que no tiene la forma de un texto sellado se rechaza sin intentar abrirlo", async () => {
    const { format, keyId, nonce, data } = partsOf(await box.seal(SECRET, CONTEXT));
    const malformed = [
      "",
      SECRET,
      `${keyId}.${nonce}.${data}`,
      `mxs2.${keyId}.${nonce}.${data}`,
      `${format}.${keyId}.${nonce}.${data}.extra`,
      `${format}.K1.${nonce}.${data}`,
      `${format}..${nonce}.${data}`,
      `${format}.${keyId}.${nonce.slice(0, 8)}.${data}`,
      `${format}.${keyId}.${nonce}.${data}=`,
      `${format}.${keyId}.${nonce}.${data.slice(0, 10)}`,
      `${format}.${keyId}.${nonce}.${data.replace(/.$/, "+")}`,
      ` ${format}.${keyId}.${nonce}.${data}`,
    ];
    for (const text of malformed) {
      expect(await reasonOf(box.open(text, CONTEXT)), text).toBe("malformed");
      expect(isSealedSecret(text)).toBe(false);
    }
  });

  it("cada valor tiene una sola forma de escribirse en base64", async () => {
    // The leftover bits of the last character cannot vary: if they could, there would be several
    // different texts for the same sealing.
    const sealed = await box.seal("a", CONTEXT);
    const { format, keyId, nonce, data } = partsOf(sealed);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = data.slice(-1);
    const sibling = alphabet[alphabet.indexOf(last) ^ 1];
    const twin = `${format}.${keyId}.${nonce}.${data.slice(0, -1)}${sibling}`;
    expect(decode(data).length % 3).not.toBe(0);
    expect(decode(twin.split(".")[3] ?? "").equals(decode(data))).toBe(true);
    expect(await reasonOf(box.open(twin, CONTEXT))).toBe("malformed");
    expect(await box.open(sealed, CONTEXT)).toBe("a");
  });

  it("el error y el registro no llevan el secreto, el texto sellado ni la llave", async () => {
    const sealed = await box.seal(SECRET, CONTEXT);
    const lines: string[] = [];
    const logger = createLogger({ level: "debug", sink: (line) => lines.push(line) });
    try {
      await box.open(sealed, "otro contexto");
    } catch (error) {
      logger.error("secret.open_failed", { error });
      const written = `${lines.join("\n")}\n${JSON.stringify((error as AppError).details)}\n${String(error)}`;
      expect(written).toContain("rejected");
      expect(written).not.toContain(SECRET);
      expect(written).not.toContain(partsOf(sealed).data);
      expect(written).not.toContain(KEY_1_BASE64);
    }
    expect(lines).toHaveLength(1);
  });
});

describe("rotar a una llave nueva", () => {
  it("con la llave nueva puesta, lo anterior sigue abriendo y lo nuevo se sella con la nueva", async () => {
    const old = await box.seal(SECRET, CONTEXT);
    const rotating = boxWith(KEY_2, KEY_1);
    expect(await rotating.open(old, CONTEXT)).toBe(SECRET);
    expect(rotating.isCurrent(old)).toBe(false);
    const fresh = await rotating.seal("otro secreto", CONTEXT);
    expect(rotating.keyIdOf(fresh)).toBe("k2");
    expect(rotating.isCurrent(fresh)).toBe(true);
    // The box says which keys it knows how to open, today's first: that way the re-sealing pass
    // looks only for what it can open.
    expect(rotating.keyIds).toEqual(["k2", "k1"]);
    expect(box.keyIds).toEqual(["k1"]);
  });

  it("volver a sellar pasa el secreto a la llave nueva, y la llave vieja se puede retirar", async () => {
    const old = await box.seal(SECRET, CONTEXT);
    const rotating = boxWith(KEY_2, KEY_1);
    const moved = await rotating.reseal(old, CONTEXT);
    expect(rotating.keyIdOf(moved)).toBe("k2");
    expect(await rotating.open(moved, CONTEXT)).toBe(SECRET);

    // The old key removed: what was rotated opens, what was left unrotated says which key is
    // missing.
    const after = boxWith(KEY_2);
    expect(await after.open(moved, CONTEXT)).toBe(SECRET);
    expect(await reasonOf(after.open(old, CONTEXT))).toBe("unknown_key");
    // And the old key alone no longer opens what was rotated.
    expect(await reasonOf(box.open(moved, CONTEXT))).toBe("unknown_key");
  });

  it("rotar todo un conjunto: después no queda nada con la llave vieja y todo se lee igual", async () => {
    const stored = new Map<string, string>();
    for (let i = 0; i < 25; i += 1) {
      const context = `workspace/w1/connection/c${i}/password`;
      stored.set(context, await box.seal(`secreto ${i}`, context));
    }
    const rotating = boxWith(KEY_3, `${KEY_2}, ${KEY_1}`);
    for (const [context, sealed] of stored) {
      if (!rotating.isCurrent(sealed)) stored.set(context, await rotating.reseal(sealed, context));
    }
    const after = boxWith(KEY_3);
    let i = 0;
    for (const [context, sealed] of stored) {
      expect(after.keyIdOf(sealed)).toBe("k3");
      expect(await after.open(sealed, context)).toBe(`secreto ${i}`);
      i += 1;
    }
  });

  it("lo que ya está con la llave de hoy queda igual", async () => {
    const rotating = boxWith(KEY_2, KEY_1);
    const fresh = await rotating.seal(SECRET, CONTEXT);
    expect(await rotating.reseal(fresh, CONTEXT)).toBe(fresh);
  });

  it("volver a sellar no arregla un texto alterado ni lo cambia de contexto", async () => {
    const old = await box.seal(SECRET, CONTEXT);
    const rotating = boxWith(KEY_2, KEY_1);
    expect(await reasonOf(rotating.reseal(old, "workspace/w1/connection/c2/password"))).toBe(
      "rejected",
    );
    const fresh = await rotating.seal(SECRET, CONTEXT);
    const { format, keyId, nonce, data } = partsOf(fresh);
    const bytes = decode(data);
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    const altered = `${format}.${keyId}.${nonce}.${encode(bytes)}`;
    expect(await reasonOf(rotating.reseal(altered, CONTEXT))).toBe("rejected");
  });

  it("una llave que solo abre nunca sella", async () => {
    const rotating = boxWith(KEY_2, KEY_1);
    const sealed = await Promise.all(Array.from({ length: 20 }, () => rotating.seal("x", CONTEXT)));
    expect(sealed.every((s) => rotating.keyIdOf(s) === "k2")).toBe(true);
  });
});

describe("leer las llaves de la configuración", () => {
  const problemsOf = (current: string, readOnly?: string) => {
    const result = readSecretKeyring(current, readOnly);
    if (result.ok) throw new Error("se esperaban problemas");
    return result.problems;
  };

  it("acepta la llave de hoy y una lista de llaves que solo abren", () => {
    const result = readSecretKeyring(KEY_2, ` ${KEY_1} , ${KEY_3} `);
    if (!result.ok) throw new Error("se esperaba una lectura buena");
    expect(result.keyring.current.id).toBe("k2");
    expect(result.keyring.readOnly.map((k) => k.id)).toEqual(["k1", "k3"]);
    expect(result.keyring.current.material).toHaveLength(32);
  });

  it("acepta la llave en base64 corriente o en base64url, con o sin relleno", () => {
    const bytes = randomBytes(32);
    for (const text of [
      bytes.toString("base64"),
      bytes.toString("base64url"),
      bytes.toString("base64").replace(/=+$/, ""),
    ]) {
      const result = readSecretKeyring(`k9:${text}`);
      if (!result.ok) throw new Error("se esperaba una lectura buena");
      expect(Buffer.from(result.keyring.current.material).equals(bytes)).toBe(true);
    }
  });

  it("rechaza una llave sin identificador, con identificador raro o que no es base64", () => {
    expect(problemsOf(KEY_1_BASE64)[0]?.problem).toMatch(/<id>:<base64 key>/);
    expect(problemsOf(`K1:${KEY_1_BASE64}`)[0]?.problem).toMatch(/invalid key id/);
    expect(problemsOf(`una llave:${KEY_1_BASE64}`)[0]?.problem).toMatch(/invalid key id/);
    expect(problemsOf("k1:no es base64 !!")[0]?.problem).toMatch(/not valid base64/);
    expect(problemsOf("")[0]?.source).toBe("current");
  });

  it("rechaza una llave que no mide 32 bytes", () => {
    for (const size of [0, 16, 31, 33, 64]) {
      const text = `k1:${randomBytes(size).toString("base64")}`;
      expect(problemsOf(text)[0]?.problem).toMatch(size === 0 ? /base64/ : /exactly 32 bytes/);
    }
  });

  it("rechaza un relleno de ejemplo en lugar de una llave al azar", () => {
    expect(problemsOf(`k1:${"A".repeat(43)}=`)[0]?.problem).toMatch(/placeholder/);
    expect(problemsOf(`k1:${Buffer.alloc(32, 7).toString("base64")}`)[0]?.problem).toMatch(
      /placeholder/,
    );
  });

  it("rechaza un identificador repetido y la misma llave con dos identificadores", () => {
    expect(problemsOf(KEY_1, newKey("k1"))).toEqual([
      { source: "readOnly", problem: 'repeats the key id "k1"' },
    ]);
    const copy = problemsOf(KEY_1, `k2:${KEY_1_BASE64}`);
    expect(copy).toHaveLength(1);
    expect(copy[0]?.source).toBe("readOnly");
    expect(copy[0]?.problem).toMatch(/same key as "k1"/);
  });

  it("ningún problema repite el valor de una llave", () => {
    const secretPart = randomBytes(31).toString("base64");
    const all = [
      ...problemsOf(`k1:${secretPart}`),
      ...problemsOf(`K1:${KEY_1_BASE64}`),
      ...problemsOf(KEY_1, `k2:${KEY_1_BASE64}`),
      ...problemsOf(KEY_1, `k1:${secretPart}`),
    ];
    const written = JSON.stringify(all);
    expect(written).not.toContain(secretPart);
    expect(written).not.toContain(KEY_1_BASE64);
    expect(() => secretKeyringFrom(`k1:${secretPart}`)).toThrow(/exactly 32 bytes/);
    try {
      secretKeyringFrom(`k1:${secretPart}`);
    } catch (error) {
      expect(String(error)).not.toContain(secretPart);
    }
  });

  it("una caja no se arma con un uso sin nombre", () => {
    const keyring = secretKeyringFrom(KEY_1);
    expect(() => createSecretBox({ keyring, purpose: "" })).toThrow(AppError);
    expect(() => createSecretBox({ keyring, purpose: "Con Espacios" })).toThrow(AppError);
  });
});
