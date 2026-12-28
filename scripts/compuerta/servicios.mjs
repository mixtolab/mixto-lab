// Antes de correr nada, la compuerta comprueba que cada servicio exigido está en la lista de la
// corrida y que responde (ADR 0119). Un servicio caído se dice en segundos; sin esto, una suite
// reintenta su conexión hasta agotar su plazo y la corrida se queda esperando.
import { connect } from "node:net";

/**
 * Los servicios que toda corrida de la compuerta tiene que exigir, y sus variables. Uno nuevo se suma
 * en el mismo PR a `KNOWN_TEST_SERVICES`, `ci.yml` y `turbo.json`: `servicios-de-prueba.test.mjs`
 * falla si falta en alguno.
 */
export const SERVICIOS = {
  postgres: ["TEST_DATABASE_URL"],
  redis: ["TEST_REDIS_URL"],
  s3: [
    "TEST_S3_ENDPOINT",
    "TEST_S3_REGION",
    "TEST_S3_BUCKET",
    "TEST_S3_ACCESS_KEY_ID",
    "TEST_S3_SECRET_ACCESS_KEY",
  ],
  pg17: ["TEST_PG17_URL"],
  mysql: ["TEST_MYSQL_URL"],
  mariadb: ["TEST_MARIADB_URL"],
  sqlserver: ["TEST_SQLSERVER_URL"],
  mongodb: ["TEST_MONGODB_URL"],
};

/** El puerto de una dirección que no lo dice, según con qué empieza. */
const PUERTOS = {
  "postgres:": 5432,
  "postgresql:": 5432,
  "redis:": 6379,
  "rediss:": 6379,
  "mysql:": 3306,
  "sqlserver:": 1433,
  "mongodb:": 27017,
};

export const VARIABLE_LISTA = "MIXTO_TEST_REQUIRE_SERVICES";

/** Qué servicios nombra la lista de la corrida. */
export function listaExigida(env) {
  return new Set(
    (env[VARIABLE_LISTA] ?? "")
      .split(",")
      .map((nombre) => nombre.trim().toLowerCase())
      .filter((nombre) => nombre !== ""),
  );
}

function tcp(host, puerto, enviar, plazoMs) {
  return new Promise((resolver) => {
    const socket = connect({ host, port: puerto });
    let datos = "";
    const terminar = (resultado) => {
      socket.destroy();
      resolver(resultado);
    };
    socket.setTimeout(plazoMs, () => terminar({ ok: false, motivo: "no contestó a tiempo" }));
    socket.on("error", (error) => terminar({ ok: false, motivo: error.message }));
    socket.on("connect", () => {
      if (enviar === null) terminar({ ok: true, datos: "" });
      else socket.write(enviar);
    });
    socket.on("data", (trozo) => {
      datos += trozo.toString("utf8");
      terminar({ ok: true, datos });
    });
  });
}

/**
 * A dónde hay que llamar para saber si un servicio está. Sin puerto escrito va el de su protocolo; si
 * no se conoce, lanza: probar otro puerto diría que responde un servicio que nadie levantó.
 */
export function direccion(valor) {
  const url = new URL(valor);
  const puerto = url.port === "" ? PUERTOS[url.protocol] : Number(url.port);
  if (puerto === undefined) {
    throw new Error(`la dirección no dice el puerto y no se sabe cuál usa ${url.protocol}//`);
  }
  return { host: url.hostname, puerto };
}

/** Las razones por las que la corrida no puede empezar. Vacío si todo está bien. */
export async function comprobarServicios(env, { plazoMs = 4000 } = {}) {
  const errores = [];
  const exigidos = listaExigida(env);
  for (const nombre of Object.keys(SERVICIOS)) {
    if (!exigidos.has(nombre)) {
      errores.push(
        `${VARIABLE_LISTA} no exige ${nombre}: la corrida de la compuerta tiene que exigir ` +
          `${Object.keys(SERVICIOS).join(", ")}`,
      );
    }
  }
  for (const nombre of exigidos) {
    if (!(nombre in SERVICIOS))
      errores.push(`${VARIABLE_LISTA} nombra un servicio que no existe: ${nombre}`);
  }
  for (const [nombre, variables] of Object.entries(SERVICIOS)) {
    const faltan = variables.filter((variable) => (env[variable] ?? "").trim() === "");
    if (faltan.length > 0) {
      errores.push(`Al servicio ${nombre} le falta ${faltan.join(", ")}`);
      continue;
    }
    let resultado;
    try {
      if (nombre === "s3") {
        const respuesta = await fetch(env.TEST_S3_ENDPOINT, {
          signal: AbortSignal.timeout(plazoMs),
        });
        resultado = respuesta.status > 0 ? { ok: true } : { ok: false, motivo: "sin respuesta" };
      } else {
        const variable = variables[0];
        const { host, puerto } = direccion(env[variable]);
        resultado =
          nombre === "redis"
            ? await tcp(host, puerto, "PING\r\n", plazoMs)
            : await tcp(host, puerto, null, plazoMs);
        if (resultado.ok && nombre === "redis" && !resultado.datos.startsWith("+PONG")) {
          // Un Redis con clave contesta -NOAUTH: responde, y eso basta para saber que está.
          resultado = resultado.datos.startsWith("-")
            ? { ok: true }
            : { ok: false, motivo: "no habla Redis" };
        }
      }
    } catch (error) {
      resultado = { ok: false, motivo: error instanceof Error ? error.message : String(error) };
    }
    if (!resultado.ok) errores.push(`El servicio ${nombre} no responde: ${resultado.motivo}`);
  }
  return errores;
}
