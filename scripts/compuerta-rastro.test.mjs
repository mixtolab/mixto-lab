// Pruebas del rastro de un paquete que no terminó (ADR 0129): qué se guarda, qué no se
// escribe, que recogerlo no puede dejar a la compuerta esperando, y que un paquete que no terminó se
// distingue de uno que falla. Las del lado de la base usan un Postgres de verdad: exigen
// `TEST_DATABASE_URL` y fallan si falta (ADR 0107), no se saltan.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { correr, correrVitest, cortarTodo, listarVitest } from "./compuerta/ejecutar.mjs";
import {
  limpiarConsulta,
  limpiarLinea,
  limpiarTexto,
  TOPE_ANTES_DE_LIMPIAR,
  valoresSecretos,
} from "./compuerta/limpieza.mjs";
import {
  carpetaDeRastros,
  enCursoSegunElReporte,
  finalDeLaSalida,
  plazoDeRecoleccion,
  podarRastros,
  procesosDelGrupo,
  recogerRastro,
} from "./compuerta/rastro.mjs";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const NOMBRE_DE_RASTRO = /^\d{8}T\d{6}Z-[A-Za-z0-9_.-]+-[0-9a-f]{8}\.txt$/;
/**
 * El tope de las pruebas que cortan por aviso (ADR 0170). Es una red: no decide ninguna. Va
 * por debajo del plazo de la prueba, así que si el aviso no llega la corta quien lanzó el comando.
 */
const RED_MS = 120_000;
/**
 * El plazo de `ps` en las pruebas que afirman qué procesos hay en el rastro. El de la compuerta es el
 * menor entre 5 s y el de la recolección: en una máquina cargada `ps` puede tardar más que eso.
 */
const PLAZO_DE_PS_MS = "30000";

let carpeta;
/** Lo que estas pruebas lanzaron y es suyo: al final no queda nada corriendo. */
const lanzados = new Set();

before(() => {
  carpeta = mkdtempSync(join(tmpdir(), "rastro-prueba-"));
});

after(() => {
  // Lo que `correr` lanzó y no terminó (si una prueba falló a medias) muere con el grupo que se lanzó.
  cortarTodo();
  for (const hijo of lanzados) {
    try {
      process.kill(-hijo.pid, "SIGKILL");
    } catch {
      // ya había terminado
    }
  }
  rmSync(carpeta, { recursive: true, force: true });
});

let contador = 0;

/** Una duración propia de esta corrida para `sleep`: marca a los procesos que lanza esta prueba. */
const marca = () => `9${randomBytes(3).readUIntBE(0, 3)}`;

/**
 * Espera una promesa, pero no más de `ms`: si se pasa, la prueba falla por una aserción y no se
 * queda colgada (con un proceso de la prueba suelto) hasta que la corte el tiempo de la suite.
 */
async function acotar(promesa, ms, que) {
  let reloj;
  const tope = new Promise((_, rechazar) => {
    reloj = setTimeout(() => rechazar(new Error(`${que} no terminó en ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promesa, tope]);
  } finally {
    clearTimeout(reloj);
  }
}
const nueva = (nombre) => {
  const ruta = join(carpeta, `${nombre}-${contador++}`);
  mkdirSync(ruta, { recursive: true });
  return ruta;
};

/** Un proceso de la prueba, en su propio grupo, que no termina por sí solo. */
function lanzarColgado(orden, args = [], opciones = {}) {
  const hijo = spawn(orden, args, { detached: true, stdio: "ignore", ...opciones });
  lanzados.add(hijo);
  // Si termina antes del final (alguien lo mató), deja de ser de esta prueba: su número de grupo
  // puede pasar a un proceso ajeno, y `after` mata por número.
  hijo.once("exit", () => lanzados.delete(hijo));
  return hijo;
}

const vive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Espera a un hecho, no a un plazo: sigue apenas llega. El tope no decide que la prueba pase; solo
 * hace que, si el hecho no llega nunca, la espera falle en vez de seguir para siempre. Sin él, la
 * prueba se cortaba por su propio tiempo pero este bucle seguía vivo: no corría el `finally` de
 * quien esperaba (conexiones abiertas) y el proceso del archivo no terminaba nunca.
 */
async function esperarA(condicion, descripcion, topeMs = 20_000) {
  const limite = Date.now() + topeMs;
  while (!(await condicion())) {
    if (Date.now() >= limite) throw new Error(`no llegó en ${topeMs} ms: ${descripcion}`);
    await new Promise((resolver) => setTimeout(resolver, 25));
  }
  return descripcion;
}

/** Un servidor que acepta conexiones y no dice nunca nada: una base que no responde. */
function servidorMudo() {
  const sockets = new Set();
  const servidor = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  return new Promise((resolver) =>
    servidor.listen(0, "127.0.0.1", () =>
      resolver({
        url: `postgres://u:clave-de-prueba@127.0.0.1:${servidor.address().port}/x`,
        cerrar: () => {
          for (const socket of sockets) socket.destroy();
          return new Promise((fin) => servidor.close(fin));
        },
      }),
    ),
  );
}

describe("lo que no se escribe", () => {
  it("una consulta pierde sus valores: cadenas, números, comentarios y dólares", () => {
    const secreto = "VALOR-RECONOCIBLE-9f3a";
    const consulta = limpiarConsulta(
      `select * from usuarios where correo = '${secreto}' and edad > 42 -- ${secreto}\n` +
        `and nota = $$${secreto}$$ and otra = $etiqueta$${secreto}$etiqueta$ /* ${secreto} */ and id = $1`,
    );
    assert.ok(!consulta.includes(secreto), consulta);
    assert.ok(!consulta.includes("42"), consulta);
    // La forma se conserva: se sigue viendo qué hacía.
    assert.match(
      consulta,
      /^select \* from usuarios where correo = \? and edad > \? and nota = \?/,
    );
    assert.match(consulta, /id = \$1$/);
  });

  it("una cadena con barra y comilla escapada (E'…\\'…') se quita entera", () => {
    const consulta = limpiarConsulta("select E'a\\'SECRETO-1', 'b''SECRETO-2', 7");
    assert.ok(!consulta.includes("SECRETO"), consulta);
    assert.equal(consulta, "select ?, ?, ?");
  });

  it("una consulta cortada a medias de una cadena no deja su comienzo", () => {
    const consulta = limpiarConsulta("insert into t values ('SECRETO-3 que la base cortó");
    assert.ok(!consulta.includes("SECRETO"), consulta);
    assert.equal(consulta, "insert into t values (?");
  });

  it("un comentario de bloque sin cerrar, o con otro dentro, no deja su texto", () => {
    assert.equal(limpiarConsulta("select 1 /* SECRETO-4 /* y otro */ SECRETO-5"), "select ?");
  });

  it("una consulta larga se corta", () => {
    const consulta = limpiarConsulta(`select ${"campo, ".repeat(200)} 1`);
    assert.ok(consulta.length <= 301, `${consulta.length}`);
  });

  it("una línea de comando pierde la clave de una URL y los valores de nombres de secreto", () => {
    const sucias = [
      "node servidor.mjs --token=abc123def --puerto 80",
      "psql postgres://usuario:clave-larga@localhost:5432/base",
      "DB_PASSWORD=hunter2hunter2 node x.mjs",
      "curl -H 'Authorization: Bearer eyJabc.def' https://api",
      "run --api-key secretoSecreto --otro valor",
    ];
    for (const sucia of sucias) {
      const limpia = limpiarLinea(sucia);
      for (const valor of [
        "abc123def",
        "clave-larga",
        "hunter2hunter2",
        "eyJabc.def",
        "secretoSecreto",
      ]) {
        assert.ok(!limpia.includes(valor), `${valor} quedó en: ${limpia}`);
      }
    }
    // Lo que no es un secreto se conserva.
    assert.equal(
      limpiarLinea("vitest run --reporter=json src/a.test.ts"),
      "vitest run --reporter=json src/a.test.ts",
    );
  });

  it("un valor secreto del entorno se tacha donde aparezca, entero; lo que no es secreto se conserva", () => {
    const env = {
      TEST_DATABASE_URL: "postgres://postgres:postgres@h:5/x",
      TEST_S3_SECRET_ACCESS_KEY: "llave-secreta-larga",
      HOME: "/casa/de/alguien",
      CORTA_CLAVE: "abc",
    };
    const secretos = valoresSecretos(env);
    const texto = limpiarTexto(
      "url postgres://postgres:postgres@h:5/x\nla llave es llave-secreta-larga, home /casa/de/alguien, paquete connector-postgres",
      secretos,
    );
    assert.ok(!texto.includes("postgres://"), texto);
    assert.ok(!texto.includes("llave-secreta-larga"), texto);
    assert.ok(texto.includes("/casa/de/alguien"), "lo que no es secreto se conserva");
    // La clave del control es `postgres`: tacharla suelta taparía el nombre de un conector.
    assert.ok(texto.includes("connector-postgres"), texto);
  });

  it("el valor de un nombre de secreto se tacha entero: en un JSON, en una cabecera y con espacios", () => {
    const clave = "CLAVE-9f3a";
    const sucias = [
      `{"level":50,"msg":"no conecta","config":{"host":"h","password":"${clave}"},"fin":"dato-que-queda"}`,
      `{"apiKey": "${clave}", "fin": "dato-que-queda"}`,
      `{"password":"con \\"comilla\\" ${clave}","fin":"dato-que-queda"}`,
      `mensaje="{\\"token\\":\\"${clave}\\",\\"fin\\":\\"dato-que-queda\\"}"`,
      `{ password: '${clave}', fin: 'dato-que-queda' }`,
      `Authorization: Token ${clave}`,
      `Authorization: ApiKey otra ${clave}`,
      `Cookie: tema=oscuro; sid=${clave}`,
      `password: una frase con ${clave} adentro`,
      `"password": "sin cerrar ${clave}`,
    ];
    for (const sucia of sucias) {
      const limpia = limpiarLinea(sucia);
      assert.ok(!limpia.includes(clave), `la clave quedó en: ${limpia}`);
      // Lo que viene después de un valor entre comillas no es secreto: se conserva.
      if (sucia.includes("dato-que-queda")) {
        assert.ok(limpia.includes("dato-que-queda"), `se perdió el resto de: ${limpia}`);
      }
    }
    // Lo que no es un valor de secreto no cambia: la posición de un error en un archivo.
    assert.equal(
      limpiarLinea(" ❯ src/suma.test.ts:12:3 › suma dos números"),
      " ❯ src/suma.test.ts:12:3 › suma dos números",
    );
  });

  it("una línea larguísima se corta antes de limpiarla, y la palabra que queda a medias no se escribe", () => {
    // Sin espacios no hay dónde cortar con seguridad: no queda nada. Limpiarla entera costaba el
    // cuadrado de su largo, con el proceso de la compuerta detenido.
    assert.equal(limpiarLinea(".".repeat(99_000)), "…");
    assert.equal(limpiarLinea("a3f9".repeat(20_000)), "…");
    // El corte cae dentro de la clave de una URL: lo que queda de ella no se escribe.
    const antes = "palabra "
      .repeat(Math.ceil(TOPE_ANTES_DE_LIMPIAR / 8))
      .slice(0, TOPE_ANTES_DE_LIMPIAR - 20);
    const larga = `${antes}postgres://usuario:CLAVE-QUE-EL-CORTE-PARTE@servidor:5432/base y sigue`;
    const limpia = limpiarLinea(larga);
    assert.ok(!/CLAVE|usuario/.test(limpia), limpia.slice(-80));
    // Un valor conocido se tacha sobre la línea entera, antes del corte.
    const conocida = limpiarLinea(`${antes}llave-conocida-larga y sigue`, ["llave-conocida-larga"]);
    assert.ok(!conocida.includes("llave-conoc"), conocida.slice(-80));
  });

  it("si la salida se corta, la línea del corte no se escribe: a medias no se puede limpiar", () => {
    const clave = "hunter2zz9";
    const linea = `reintento: no conecta a postgres://usuario:${clave}@servidor:5432/base\n`;
    const secretos = valoresSecretos({
      DATABASE_URL: `postgres://usuario:${clave}@servidor:5432/base`,
    });
    // Un bucle de reintentos que repite la URL: se prueba el corte en cada posición de la línea.
    for (let cola = 0; cola < linea.length; cola++) {
      const salida = linea.repeat(40) + "y".repeat(cola);
      const texto = limpiarTexto(finalDeLaSalida(salida, 1000), secretos);
      for (const trozo of [clave, clave.slice(0, 5), clave.slice(-5)]) {
        assert.ok(!texto.includes(trozo), `con el corte en ${cola} quedó: ${texto.split("\n")[0]}`);
      }
      // Lo demás se conserva: de las 13 líneas que caben, se pierde solo la del corte.
      assert.ok(texto.split("\n").length >= 12, `quedaron ${texto.split("\n").length} líneas`);
    }
    // Lo que cabe entero no pierde nada, y una sola línea más larga que el tope no deja nada.
    assert.equal(finalDeLaSalida("uno\ndos\n", 1000), "uno\ndos\n");
    assert.equal(finalDeLaSalida("x".repeat(50), 10), "");
  });
});

describe("dónde queda el rastro y cuántos se guardan", () => {
  it("la carpeta de caché del usuario, o la que diga COMPUERTA_RASTROS", () => {
    assert.equal(
      carpetaDeRastros({ XDG_CACHE_HOME: "/cache", COMPUERTA_RASTROS: "" }),
      "/cache/mixto/compuerta-rastros",
    );
    assert.match(carpetaDeRastros({}), /\.cache\/mixto\/compuerta-rastros$/);
    assert.equal(carpetaDeRastros({ COMPUERTA_RASTROS: "/otra" }), "/otra");
    assert.ok(!carpetaDeRastros({}).includes(".mixto/"), "no usa la carpeta del orquestador");
  });

  it("deja los 20 más recientes y borra solo los archivos que tienen el nombre de un rastro", () => {
    const dir = nueva("poda");
    const base = Date.parse("2026-11-01T00:00:00Z") / 1000;
    for (let i = 0; i < 25; i++) {
      const ruta = join(
        dir,
        `20261101T0000${String(i).padStart(2, "0")}Z-paquete-0000000${i % 10}.txt`,
      );
      writeFileSync(ruta, "x");
      utimesSync(ruta, base + i, base + i);
    }
    // Lo ajeno no se toca: un archivo cualquiera, y una carpeta con el nombre de un rastro.
    writeFileSync(join(dir, "notas.txt"), "mías");
    mkdirSync(join(dir, "20261101T000000Z-carpeta-abcdef01.txt"));
    const notas = podarRastros(dir);
    assert.deepEqual(notas, []);
    const quedan = readdirSync(dir).filter(
      (n) => NOMBRE_DE_RASTRO.test(n) && statSync(join(dir, n)).isFile(),
    );
    assert.equal(quedan.length, 20);
    // Quedan los más nuevos: los 5 más viejos se fueron.
    for (let i = 0; i < 5; i++) {
      assert.ok(
        !existsSync(
          join(dir, `20261101T0000${String(i).padStart(2, "0")}Z-paquete-0000000${i % 10}.txt`),
        ),
      );
    }
    assert.ok(existsSync(join(dir, "notas.txt")));
    assert.ok(existsSync(join(dir, "20261101T000000Z-carpeta-abcdef01.txt")));
  });

  it("si no se puede borrar uno viejo, se anota y se sigue con los demás", () => {
    const dir = nueva("poda-falla");
    for (let i = 0; i < 4; i++) {
      const ruta = join(dir, `20261101T00000${i}Z-p-0000000${i}.txt`);
      writeFileSync(ruta, "x");
      utimesSync(ruta, 1000 + i, 1000 + i);
    }
    const intentos = [];
    const notas = podarRastros(dir, {
      conservar: 1,
      borrar: (ruta) => {
        intentos.push(ruta);
        if (intentos.length === 1)
          throw Object.assign(new Error("sin permiso"), { code: "EACCES" });
      },
    });
    assert.equal(intentos.length, 3, "intentó con los tres viejos aunque el primero falló");
    assert.equal(notas.length, 1);
    assert.match(notas[0], /no se pudo borrar el rastro viejo .*sin permiso/);
  });

  it("una corrida no poda sus propios rastros aunque sean más de 20: su resumen los nombra", async () => {
    const dir = nueva("poda-propia");
    const { TEST_DATABASE_URL: _quitada, ...sinUrl } = process.env;
    const colgado = lanzarColgado("sh", ["-c", `exec sleep ${marca()}`]);
    // Uno viejo, de otra corrida: ese sí se va cuando sobran.
    const viejo = join(dir, "20260101T000000Z-p-00000000.txt");
    writeFileSync(viejo, "x");
    utimesSync(viejo, 1000, 1000);
    const rutas = [];
    // 24 paquetes que no terminan en una misma corrida (16 paquetes y hasta cuatro pasos dan más).
    for (let i = 0; i < 24; i++) {
      const rastro = await recogerRastro({
        correr,
        arbol: RAIZ,
        paquete: `packages/p${i}`,
        fase: "P",
        comando: "vitest run",
        limiteMs: 900_000,
        pid: colgado.pid,
        salida: "",
        env: { ...sinUrl, COMPUERTA_RASTROS: dir },
      });
      rutas.push(rastro.ruta);
    }
    assert.deepEqual(
      rutas.filter((ruta) => !existsSync(ruta)),
      [],
      "la corrida borró rastros que su resumen iba a nombrar",
    );
    assert.ok(!existsSync(viejo), "el de otra corrida, más viejo, sí se podó");
  });
});

describe("lo que vitest tenía en marcha", () => {
  it("de lo que anotó el reportero, lo que empezó y no terminó", () => {
    const l = (dato) => JSON.stringify(dato);
    const texto = [
      l({ tipo: "proyecto", nombre: "" }),
      l({ tipo: "archivo-inicio", archivo: "/a/uno.test.ts" }),
      l({ tipo: "archivo-inicio", archivo: "/a/dos.test.ts" }),
      l({ tipo: "prueba-inicio", archivo: "/a/uno.test.ts", nombre: "suma" }),
      l({ tipo: "prueba-fin", archivo: "/a/uno.test.ts", nombre: "suma" }),
      l({ tipo: "prueba-inicio", archivo: "/a/uno.test.ts", nombre: "se cuelga" }),
      l({ tipo: "archivo-fin", archivo: "/a/dos.test.ts" }),
      '{"tipo":"prueba-inicio","archivo":"/a/uno.test.ts","nom',
    ].join("\n");
    assert.deepEqual(enCursoSegunElReporte(texto), {
      archivos: ["/a/uno.test.ts"],
      pruebas: [{ archivo: "/a/uno.test.ts", nombre: "se cuelga" }],
    });
  });
});

describe("los procesos del paquete", () => {
  it("toma el grupo del paquete y lo que cuelga de él aunque esté en otro grupo, y nada más", () => {
    const ps = [
      "  100     1   100  10:00 Ss   /sbin/ajeno",
      "  200     1   200  09:10 S    node vitest run",
      "  201   200   200  09:09 S    node trabajador",
      "  202   201   202  09:08 S    sleep 100000",
      "  300     1   300  01:00 S    /otro/paquete",
    ].join("\n");
    const procesos = procesosDelGrupo(ps, 200);
    assert.deepEqual(
      procesos.map((p) => [p.pid, Boolean(p.otroGrupo)]),
      [
        [200, false],
        [201, false],
        [202, true],
      ],
    );
    assert.equal(procesos[2].comando, "sleep 100000");
  });
});

describe("un comando que pasa su tope", () => {
  it("se recoge el rastro con el comando vivo y recién después se lo mata", async () => {
    let vivoAlRecoger = null;
    let salidaVista = "";
    // El corte no lo da un plazo corto: lo da el aviso, que el comando manda cuando ya escribió.
    const r = await acotar(
      correr(
        "sh",
        ["-c", `echo final-reconocible; : > "$COMPUERTA_AVISO"; exec sleep ${marca()}`],
        {
          cwd: carpeta,
          env: process.env,
          limiteMs: RED_MS,
          aviso: join(carpeta, `aviso-${contador++}`),
          alVencer: ({ pid, salida }) => {
            vivoAlRecoger = vive(pid);
            salidaVista = salida;
            return { ruta: "no-importa" };
          },
        },
      ),
      60_000,
      "correr",
    );
    assert.equal(r.porAviso, true, "lo cortó el aviso, no el tope");
    assert.equal(vivoAlRecoger, true, "el comando seguía vivo cuando se recogió");
    assert.match(salidaVista, /final-reconocible/);
    assert.equal(r.vencido, true);
    assert.deepEqual(r.rastro, { ruta: "no-importa" });
  });

  it("si termina solo mientras se recoge, no se venció: vale su resultado y el rastro se descarta", {
    timeout: 60_000,
  }, async () => {
    const aviso = join(carpeta, `termina-${contador++}`);
    const descartados = [];
    const r = await acotar(
      correr("sh", ["-c", `until [ -f '${aviso}' ]; do sleep 0.02; done; exit 3`], {
        cwd: carpeta,
        env: process.env,
        limiteMs: 300,
        alVencer: async ({ pid }) => {
          writeFileSync(aviso, "ya");
          // Se espera a que el comando haya terminado de verdad, sin adivinar cuánto tarda.
          await esperarA(() => !vive(pid), "terminó");
          return { ruta: "descartable" };
        },
        alDescartar: (rastro) => descartados.push(rastro.ruta),
      }),
      30_000,
      "correr",
    );
    assert.equal(r.vencido, false);
    assert.equal(r.codigo, 3);
    assert.equal(r.rastro, null);
    assert.deepEqual(descartados, ["descartable"]);
  });

  it("si recoger el rastro se cuelga, el corte no lo espera más del plazo y mata igual", {
    timeout: 60_000,
  }, async () => {
    let pidDelComando = 0;
    const r = await acotar(
      correr("sh", ["-c", `echo $$; : > "$COMPUERTA_AVISO"; exec sleep ${marca()}`], {
        cwd: carpeta,
        env: process.env,
        limiteMs: RED_MS,
        aviso: join(carpeta, `aviso-${contador++}`),
        plazoAlVencerMs: 300,
        alVencer: ({ pid }) => {
          pidDelComando = pid;
          return new Promise(() => {});
        },
      }),
      30_000,
      "correr",
    );
    assert.equal(r.porAviso, true, "lo cortó el aviso, no el tope");
    assert.equal(r.vencido, true);
    assert.equal(r.rastro, null);
    assert.equal(Number(r.salida.trim()), pidDelComando);
    assert.equal(vive(pidDelComando), false, "el comando está muerto");
  });
});

describe("el rastro de un paquete colgado", () => {
  const baseDelRepo = () => {
    const url = process.env.TEST_DATABASE_URL ?? "";
    assert.notEqual(
      url.trim(),
      "",
      "falta TEST_DATABASE_URL: esta prueba necesita un Postgres de verdad (ADR 0107); no se salta",
    );
    return url;
  };

  const clienteDePg = () => createRequire(join(RAIZ, "packages/db/package.json"))("pg").Client;

  /**
   * Arma una sesión que espera de verdad un candado que tiene otra, corre `trabajo` con eso armado y
   * cierra todo, también si algo falla. Con `mismaLlave: false` la segunda sesión pide otro candado y
   * no espera nunca: es para comprobar que entonces la prueba falla y no deja nada abierto.
   */
  async function conUnaSesionQueEspera(
    { url, aplicacion, valor, mismaLlave = true, topeMs },
    trabajo,
  ) {
    const Client = clienteDePg();
    // Una llave al azar de cada corrida: dos corridas a la vez sobre el mismo servidor no chocan.
    const llave1 = randomBytes(4).readUInt32BE() >>> 1;
    const llave2 = randomBytes(4).readUInt32BE() >>> 1;
    const dueno = new Client({ connectionString: url, application_name: aplicacion });
    const espera = new Client({ connectionString: url, application_name: aplicacion });
    let pendiente = null;
    try {
      await dueno.connect();
      await espera.connect();
      await dueno.query("select pg_advisory_lock($1, $2)", [llave1, llave2]);
      // La consulta que espera lleva un valor reconocible: no tiene que salir en el archivo.
      pendiente = espera
        .query(
          `select pg_advisory_lock(${llave1}, ${mismaLlave ? llave2 : llave2 ^ 1}), '${valor}' as marca`,
        )
        .catch(() => null);
      const consulta = new Client({ connectionString: url });
      await consulta.connect();
      try {
        await esperarA(
          async () => {
            const filas = await consulta.query(
              "select 1 from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'",
              [aplicacion],
            );
            return filas.rowCount > 0;
          },
          "la sesión espera el candado",
          topeMs,
        );
      } finally {
        await consulta.end().catch(() => {});
      }
      return await trabajo();
    } finally {
      // Se suelta lo que se tomó y se cierra todo, también si algo falló. Cerrar al dueño suelta su
      // candado aunque la consulta de soltarlo falle: la sesión que espera siempre termina.
      await dueno.query("select pg_advisory_unlock_all()").catch(() => {});
      await dueno.end().catch(() => {});
      await pendiente;
      await espera.end().catch(() => {});
    }
  }

  /** Cuántas sesiones de esta prueba siguen vivas en la base. */
  async function sesionesVivas(url, aplicacion) {
    const Client = clienteDePg();
    const cliente = new Client({ connectionString: url });
    await cliente.connect();
    try {
      const vivas = await cliente.query(
        "select count(*)::int as n from pg_stat_activity where application_name = $1",
        [aplicacion],
      );
      return vivas.rows[0].n;
    } finally {
      await cliente.end();
    }
  }

  it("deja la salida, los procesos y lo que espera la base, sin los valores de la consulta", {
    timeout: 60_000,
  }, async () => {
    const url = baseDelRepo();
    const aplicacion = `rastro-prueba-${randomBytes(4).toString("hex")}`;
    const valor = `VALOR-RECONOCIBLE-${randomBytes(4).toString("hex")}`;
    const dir = nueva("rastros");
    const colgado = lanzarColgado("sh", ["-c", `exec sleep 9${randomBytes(3).readUIntBE(0, 3)}`]);
    const rastro = await conUnaSesionQueEspera({ url, aplicacion, valor }, () =>
      recogerRastro({
        correr,
        arbol: RAIZ,
        paquete: "packages/uno",
        fase: "P",
        comando: "vitest run --token=abc123def",
        limiteMs: 900_000,
        pid: colgado.pid,
        salida: `línea inicial\nTOKEN=abc123def\nfinal-reconocible\n`,
        env: { ...process.env, COMPUERTA_RASTROS: dir, COMPUERTA_PS_MS: PLAZO_DE_PS_MS },
      }),
    );

    assert.ok(rastro?.ruta, `no hubo rastro: ${JSON.stringify(rastro)}`);
    assert.match(rastro.ruta.slice(dir.length + 1), NOMBRE_DE_RASTRO);
    // Sobrevive: está en su carpeta, con sus permisos, y es de quien lo escribió.
    assert.equal(statSync(rastro.ruta).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    const texto = readFileSync(rastro.ruta, "utf8");
    // La salida, sin la clave.
    assert.match(texto, /línea inicial/);
    assert.match(texto, /final-reconocible/);
    assert.ok(!texto.includes("abc123def"), "la clave de la salida y del comando no se escribe");
    // Los procesos del grupo: el que se colgó, con su tiempo.
    assert.match(texto, new RegExp(`${colgado.pid} .* sleep 9\\d+`));
    // Lo que espera la base: la sesión con su tipo y su evento de espera, y quién la bloquea.
    const lineaDeLaSesion = texto
      .split("\n")
      .find((l) => l.includes(`app=${aplicacion}`) && l.includes("espera=Lock/advisory"));
    assert.ok(lineaDeLaSesion, `no está la sesión que espera:\n${texto}`);
    assert.match(lineaDeLaSesion, /estado=active/);
    assert.match(lineaDeLaSesion, /bloqueada_por=\[\d+\]/);
    // Su consulta, sin el valor.
    assert.match(texto, /consulta: select pg_advisory_lock\(\?, \?\), \? as marca/);
    assert.ok(
      !texto.includes(valor.replace("VALOR-", "")),
      "el valor de la consulta no se escribe",
    );
    // El candado sin conceder, y las reservas (candados consultivos) del que lo tiene.
    assert.match(texto, /advisory ExclusiveLock/);
    assert.match(texto, /Candados consultivos concedidos[\s\S]*app=\S+ estado=idle candados=1/);
    // Nada del entorno: ni la URL ni su clave.
    assert.ok(!texto.includes(url), "la URL de conexión no se escribe");
    assert.ok(!texto.includes("postgres://"));
    assert.ok(!texto.includes("TEST_DATABASE_URL"));

    // Nada quedó vivo en la base de esta prueba.
    assert.equal(
      await sesionesVivas(url, aplicacion),
      0,
      "la prueba dejó sesiones vivas en la base",
    );
  });

  it("si la sesión no llega a esperar, la prueba falla sin colgarse y cierra sus conexiones", {
    timeout: 60_000,
  }, async () => {
    const url = baseDelRepo();
    const aplicacion = `rastro-prueba-${randomBytes(4).toString("hex")}`;
    let corrio = false;
    // La segunda sesión pide otro candado: nunca espera. Antes la espera no tenía fin: la prueba se
    // cortaba por su tiempo, las tres conexiones quedaban abiertas y el archivo no terminaba nunca.
    await assert.rejects(
      acotar(
        conUnaSesionQueEspera(
          { url, aplicacion, valor: "x", mismaLlave: false, topeMs: 300 },
          async () => {
            corrio = true;
          },
        ),
        30_000,
        "la espera de la sesión",
      ),
      /no llegó en 300 ms: la sesión espera el candado/,
    );
    assert.equal(corrio, false);
    assert.equal(await sesionesVivas(url, aplicacion), 0, "quedaron conexiones abiertas");
  });

  it("lo que responde quien mira la base es un dato de afuera: ni la URL, ni valores, ni líneas suyas", {
    timeout: 60_000,
  }, async () => {
    // Un árbol cuyo `pg` no es el de verdad (sale del árbol del PR): contesta lo que quiere.
    const arbol = nueva("arbol-pg-falso");
    mkdirSync(join(arbol, "packages/db/node_modules/pg"), { recursive: true });
    writeFileSync(join(arbol, "packages/db/package.json"), '{"name":"@fx/db"}\n');
    writeFileSync(
      join(arbol, "packages/db/node_modules/pg/package.json"),
      '{"name":"pg","main":"index.js"}\n',
    );
    const responde = (respuesta) =>
      writeFileSync(
        join(arbol, "packages/db/node_modules/pg/index.js"),
        `const url = process.env.TEST_DATABASE_URL;\nprocess.stdout.write("\\nRASTRO-BASE " + JSON.stringify(${respuesta}) + "\\n");\nprocess.exit(0);\n`,
      );
    const dir = nueva("rastros-pg-falso");
    const colgado = lanzarColgado("sh", ["-c", `exec sleep ${marca()}`]);
    const recoger = () =>
      recogerRastro({
        correr,
        arbol,
        paquete: "packages/uno",
        fase: "P",
        comando: "vitest run",
        limiteMs: 900_000,
        pid: colgado.pid,
        salida: "SALIDA-QUE-IMPORTA\n",
        env: {
          PATH: process.env.PATH,
          TEST_DATABASE_URL: "postgres://usuario:clave-de-la-base@127.0.0.1:1/x",
          COMPUERTA_RASTROS: dir,
          COMPUERTA_PS_MS: PLAZO_DE_PS_MS,
        },
      });

    // Bien formada, con la URL que recibió, un valor crudo y saltos de línea en cada campo.
    responde(`{ estado: "ok",
      sesiones: [{ pid: 1, base: "b\\n== Sección inventada", aplicacion: url, estado: "active\\nLÍNEA INYECTADA",
        esperaTipo: url, espera: null, bloqueadaPor: [7, "8\\nLÍNEA INYECTADA"],
        consulta: "select 'VALOR-CRUDO' /* " + url + " */\\nLÍNEA INYECTADA " + url }],
      sinConceder: [{ pid: "2\\nLÍNEA INYECTADA", tipo: url, modo: "ExclusiveLock" }],
      reservas: [{ pid: 3, base: url, aplicacion: "a", estado: "idle", candados: "muchos\\nLÍNEA INYECTADA" }] }`);
    const uno = await recoger();
    assert.ok(uno.ruta, JSON.stringify(uno));
    const texto = readFileSync(uno.ruta, "utf8");
    assert.ok(!texto.includes("clave-de-la-base"), "la clave de la base llegó al archivo");
    assert.ok(!texto.includes("VALOR-CRUDO"), "un valor crudo llegó al archivo");
    assert.doesNotMatch(texto, /^(LÍNEA INYECTADA|== Sección inventada)/m);
    // Lo que sí tiene la forma esperada se conserva.
    assert.match(texto, /pid 1 base=\S.* bloqueada_por=\[7,-\]/);
    assert.match(texto, /pid - - ExclusiveLock /);
    assert.match(texto, /pid 3 base=\*\*\* app=a estado=idle candados=-/);

    // Con otra forma no se pierde el rastro: la salida y los procesos se escriben igual.
    for (const rara of [
      '{ estado: "ok", sesiones: 5, sinConceder: [null, 3, { pid: {} }], reservas: "x" }',
      '{ estado: "ok", sesiones: [{ bloqueadaPor: "x", consulta: 7 }] }',
      '"ni siquiera un objeto"',
    ]) {
      responde(rara);
      const otro = await recoger();
      assert.ok(otro.ruta, `con ${rara} se perdió el rastro: ${JSON.stringify(otro)}`);
      const escrito = readFileSync(otro.ruta, "utf8");
      assert.match(escrito, /SALIDA-QUE-IMPORTA/);
      assert.match(escrito, new RegExp(`${colgado.pid} .* sleep 9\\d+`));
      assert.match(escrito, /== Lo que espera la base de datos/);
    }
  });

  it("si la salida es más larga que lo que se guarda, la línea que el corte parte no llega al archivo", {
    timeout: 60_000,
  }, async () => {
    const clave = "hunter2zz9";
    const linea = `reintento: no conecta a postgres://usuario:${clave}@servidor:5432/base\n`;
    // El final de la salida se arma para que el corte de 100 000 caracteres caiga justo antes de
    // `usuario:`: lo que queda de esa línea ya no tiene forma de URL.
    const veces = 1500;
    const resto =
      (((linea.indexOf("usuario") - (linea.length * veces - 100_000)) % linea.length) +
        linea.length) %
      linea.length;
    const salida = linea.repeat(veces) + "y".repeat(resto);
    assert.equal(
      salida.slice(-100_000).startsWith(`usuario:${clave}@`),
      true,
      "la prueba está bien armada",
    );
    const dir = nueva("rastros-corte");
    const { TEST_DATABASE_URL: _quitada, ...sinUrl } = process.env;
    const colgado = lanzarColgado("sh", ["-c", `exec sleep ${marca()}`]);
    const rastro = await recogerRastro({
      correr,
      arbol: RAIZ,
      paquete: "packages/uno",
      fase: "P",
      comando: "vitest run",
      limiteMs: 900_000,
      pid: colgado.pid,
      salida,
      env: { ...sinUrl, COMPUERTA_RASTROS: dir },
    });
    const texto = readFileSync(rastro.ruta, "utf8");
    assert.ok(!texto.includes(clave), "la clave de la URL que el corte partió llegó al archivo");
    assert.match(texto, /reintento: no conecta a postgres:\/\/\*\*\*@servidor/);
  });

  it("si la base no responde se anota que no respondió y el rastro se escribe igual, dentro del plazo", {
    timeout: 60_000,
  }, async () => {
    const mudo = await servidorMudo();
    const dir = nueva("rastros-mudo");
    const colgado = lanzarColgado("sh", ["-c", `exec sleep 8${randomBytes(3).readUIntBE(0, 3)}`]);
    try {
      const inicio = Date.now();
      const rastro = await acotar(
        recogerRastro({
          correr,
          arbol: RAIZ,
          paquete: "packages/uno",
          fase: "P",
          comando: "vitest run",
          limiteMs: 900_000,
          pid: colgado.pid,
          salida: "salida",
          env: {
            ...process.env,
            TEST_DATABASE_URL: mudo.url,
            COMPUERTA_RASTROS: dir,
            COMPUERTA_RECOLECCION_MS: "1500",
            COMPUERTA_PS_MS: PLAZO_DE_PS_MS,
          },
        }),
        60_000,
        "recogerRastro",
      );
      const duro = Date.now() - inicio;
      assert.ok(rastro.ruta, JSON.stringify(rastro));
      const texto = readFileSync(rastro.ruta, "utf8");
      assert.match(texto, /La base no respondió en 2 s: se anota y se sigue/);
      assert.match(
        texto,
        new RegExp(`${colgado.pid} .* sleep 8\\d+`),
        "los procesos sí se recogieron",
      );
      assert.ok(!texto.includes("clave-de-prueba"));
      // El plazo es un tope duro: aunque la base nunca conteste, la recolección vuelve.
      assert.ok(duro < 30_000, `tardó ${duro} ms`);
    } finally {
      await mudo.cerrar();
    }
  });

  it("sin TEST_DATABASE_URL lo dice, y si no se puede escribir el archivo no lanza: lo dice en el resultado", async () => {
    const dir = nueva("rastros-sin-url");
    const { TEST_DATABASE_URL: _quitada, ...sinUrl } = process.env;
    const colgado = lanzarColgado("sh", ["-c", `exec sleep ${marca()}`]);
    const sin = await recogerRastro({
      correr,
      arbol: RAIZ,
      paquete: "packages/uno",
      fase: "A",
      comando: "vitest run",
      limiteMs: 900_000,
      pid: colgado.pid,
      salida: "",
      env: { ...sinUrl, COMPUERTA_RASTROS: dir },
    });
    assert.match(readFileSync(sin.ruta, "utf8"), /No hay TEST_DATABASE_URL: no se miró la base/);

    // Lo que vitest tenía en marcha sale de lo que anotó el reportero, con rutas del árbol.
    const reporte = join(carpeta, `reporte-${contador++}.reporte`);
    writeFileSync(
      reporte,
      `${JSON.stringify({ tipo: "prueba-inicio", archivo: join(RAIZ, "packages/uno/src/a.test.ts"), nombre: "la que se cuelga" })}\n`,
    );
    const conReporte = await recogerRastro({
      correr,
      arbol: RAIZ,
      paquete: "packages/uno",
      fase: "P",
      comando: "vitest run",
      limiteMs: 900_000,
      pid: colgado.pid,
      salida: "",
      env: { ...sinUrl, COMPUERTA_RASTROS: dir },
      reporte,
    });
    assert.match(
      readFileSync(conReporte.ruta, "utf8"),
      /Pruebas que empezaron y no terminaron:\n {2}packages\/uno\/src\/a\.test\.ts :: la que se cuelga/,
    );

    // La "carpeta" es un archivo: no se puede escribir ahí.
    const archivo = join(carpeta, `no-es-carpeta-${contador++}`);
    writeFileSync(archivo, "x");
    const mal = await recogerRastro({
      correr,
      arbol: RAIZ,
      paquete: "packages/uno",
      fase: "A",
      comando: "vitest run",
      limiteMs: 900_000,
      pid: colgado.pid,
      salida: "",
      env: { ...sinUrl, COMPUERTA_RASTROS: archivo },
    });
    assert.equal(mal.ruta, null);
    assert.match(mal.motivo, /no se pudo guardar el rastro/);
  });

  it("al escribir un rastro nuevo se podan los viejos de su carpeta", async () => {
    const dir = nueva("rastros-poda");
    for (let i = 0; i < 20; i++) {
      const ruta = join(dir, `20260101T0000${String(i).padStart(2, "0")}Z-p-0000000${i % 10}.txt`);
      writeFileSync(ruta, "x");
      utimesSync(ruta, 1000 + i, 1000 + i);
    }
    const { TEST_DATABASE_URL: _quitada, ...sinUrl } = process.env;
    const colgado = lanzarColgado("sh", ["-c", `exec sleep ${marca()}`]);
    const rastro = await recogerRastro({
      correr,
      arbol: RAIZ,
      paquete: "packages/uno",
      fase: "P",
      comando: "vitest run",
      limiteMs: 900_000,
      pid: colgado.pid,
      salida: "",
      env: { ...sinUrl, COMPUERTA_RASTROS: dir },
    });
    const nombres = readdirSync(dir);
    assert.equal(nombres.length, 20);
    assert.ok(nombres.includes(rastro.ruta.slice(dir.length + 1)), "el nuevo se conserva");
    assert.ok(!nombres.includes("20260101T000000Z-p-00000000.txt"), "el más viejo se fue");
  });

  it("un proceso de la prueba que ya terminó deja de ser suyo: al final no se mata por su número", async () => {
    const hijo = lanzarColgado("sh", ["-c", "exit 0"]);
    await acotar(once(hijo, "exit"), 30_000, "el proceso que termina solo");
    assert.equal(lanzados.has(hijo), false, "su número de grupo ya puede ser de otro");
  });

  it("un plazo de recolección que no es un número positivo vuelve al de siempre", () => {
    assert.equal(plazoDeRecoleccion({ COMPUERTA_RECOLECCION_MS: "abc" }), 20_000);
    assert.equal(plazoDeRecoleccion({ COMPUERTA_RECOLECCION_MS: "-5" }), 20_000);
    assert.equal(plazoDeRecoleccion({ COMPUERTA_RECOLECCION_MS: "1500" }), 1500);
  });
});

describe("vitest de un paquete que no termina", () => {
  /** Un árbol con un paquete y un "vitest" de mentira que se cuelga y deja un proceso suelto. */
  function arbolColgado() {
    const arbol = nueva("arbol-colgado");
    mkdirSync(join(arbol, "packages/colgado"), { recursive: true });
    writeFileSync(
      join(arbol, "packages/colgado/package.json"),
      '{"name":"@fx/colgado","scripts":{"test":"vitest run"}}\n',
    );
    const marca = `7${randomBytes(3).readUIntBE(0, 3)}`;
    const falso = join(arbol, "vitest-falso.sh");
    // Avisa que está colgado recién cuando lo que el rastro tiene que mostrar ya es cierto: la línea
    // escrita y el proceso suelto visible en `ps` (entre que el shell lo lanza y que pasa a ser
    // `sleep`, `ps` todavía muestra al shell). Así el corte no depende de cuánto tarde la máquina.
    writeFileSync(
      falso,
      [
        "#!/bin/sh",
        // Sin dónde avisar sale antes de lanzar nada: si no, el proceso suelto quedaba huérfano.
        '[ -n "$COMPUERTA_AVISO" ] || exit 3',
        'echo "empezó la prueba que no termina"',
        `sleep ${marca}.5 &`,
        `until ps -o command= -p $! | grep -q "sleep ${marca}"; do sleep 0.02; done`,
        ': > "$COMPUERTA_AVISO"',
        `exec sleep ${marca}`,
        "",
      ].join("\n"),
    );
    chmodSync(falso, 0o755);
    return { arbol, falso, marca };
  }

  /** Corre `trabajo` con estas variables en el entorno de este proceso, de donde las lee la compuerta. */
  const conVariables = async (variables, trabajo) => {
    const antes = Object.keys(variables).map((nombre) => [nombre, process.env[nombre]]);
    Object.assign(process.env, variables);
    try {
      return await trabajo();
    } finally {
      for (const [nombre, valor] of antes) {
        if (valor === undefined) delete process.env[nombre];
        else process.env[nombre] = valor;
      }
    }
  };

  const conVitest = (falso, trabajo) => conVariables({ COMPUERTA_VITEST: falso }, trabajo);

  /** Igual, y con la costura del aviso (ADR 0170): el corte lo pide el "vitest" cuando ya se colgó. */
  const conVitestQueAvisa = (falso, trabajo) =>
    conVariables({ COMPUERTA_VITEST: falso, COMPUERTA_CORTE_POR_AVISO: nueva("avisos") }, trabajo);

  /** El entorno de recoger el rastro de un paquete colgado, sin base. */
  const entornoSinBase = (dir) => {
    const env = {
      ...process.env,
      COMPUERTA_RASTROS: dir,
      COMPUERTA_RECOLECCION_MS: "2000",
      COMPUERTA_PS_MS: PLAZO_DE_PS_MS,
    };
    delete env.TEST_DATABASE_URL;
    return env;
  };

  /**
   * Que no quede ninguno. A un proceso recién matado la máquina cargada puede tardar en sacarlo de la
   * tabla: se espera a que se vaya. Si el corte no lo hubiera matado, dormiría días y esto falla.
   */
  const noQuedaNinguno = async (marca) => {
    await esperarA(
      async () => (await procesosConMarca(marca)).length === 0,
      "que se vayan los procesos que el corte mató",
    );
    assert.deepEqual(await procesosConMarca(marca), []);
  };

  const procesosConMarca = (marca) =>
    new Promise((resolver) => {
      const ps = spawn("ps", ["-axo", "command="], { stdio: ["ignore", "pipe", "ignore"] });
      let texto = "";
      ps.stdout.on("data", (t) => {
        texto += t;
      });
      ps.on("close", () => resolver(texto.split("\n").filter((l) => l.includes(`sleep ${marca}`))));
    });

  it("un paquete que pasa su tope no tiene pruebas ni un problema: no terminó, y deja su rastro", {
    timeout: 180_000,
  }, async () => {
    const { arbol, falso, marca } = arbolColgado();
    const env = entornoSinBase(nueva("rastros-vitest"));
    const r = await conVitestQueAvisa(falso, () =>
      correrVitest({
        arbol,
        paquete: "packages/colgado",
        carpetaSalida: join(arbol, "salida"),
        env,
        fase: "P",
        limiteMs: RED_MS,
      }),
    );
    assert.equal(r.problema, null, "no es una falla de una prueba");
    assert.deepEqual(r.pruebas, []);
    assert.equal(r.noTermino.paquete, "packages/colgado");
    assert.equal(r.noTermino.fase, "P");
    assert.equal(r.noTermino.limiteMs, RED_MS);
    assert.equal(r.noTermino.porAviso, true, "lo cortó el aviso, no el tope");
    const texto = readFileSync(r.noTermino.rastro, "utf8");
    assert.match(texto, /empezó la prueba que no termina/);
    assert.match(texto, new RegExp(`sleep ${marca}`));
    // El corte mató a todo el grupo: nada quedó corriendo.
    await noQuedaNinguno(marca);
  });

  it("al listar las pruebas de main también se distingue: no terminó, no 'no se pudo listar'", {
    timeout: 180_000,
  }, async () => {
    const { arbol, falso, marca } = arbolColgado();
    const env = entornoSinBase(nueva("rastros-lista"));
    const r = await conVitestQueAvisa(falso, () =>
      listarVitest({
        arbol,
        paquete: "packages/colgado",
        carpetaSalida: join(arbol, "listas"),
        env,
        limiteMs: RED_MS,
      }),
    );
    assert.equal(r.problema, null);
    assert.equal(r.noTermino.fase, "lista");
    assert.equal(r.noTermino.porAviso, true, "lo cortó el aviso, no el tope");
    assert.equal(r.ids.size, 0);
    assert.ok(existsSync(r.noTermino.rastro));
    await noQuedaNinguno(marca);
  });

  it("un paquete que termina solo mientras se recoge su rastro no se venció: el rastro del tope se borra", {
    timeout: 150_000,
  }, async () => {
    const arbol = nueva("arbol-carrera");
    mkdirSync(join(arbol, "packages/carrera"), { recursive: true });
    writeFileSync(
      join(arbol, "packages/carrera/package.json"),
      '{"scripts":{"test":"vitest run"}}\n',
    );
    // Dos hechos, sin plazos en el medio. El "vitest" de mentira no termina hasta que empieza a
    // recogerse su rastro, así que el tope siempre lo encuentra vivo. Y quien mira la base (un `pg`
    // de mentira en el árbol) no responde hasta que ese vitest ya no existe, así que la recolección
    // siempre termina después que él.
    const salir = join(arbol, "salir");
    const pidDelFalso = join(arbol, "pid-del-falso");
    mkdirSync(join(arbol, "packages/db/node_modules/pg"), { recursive: true });
    writeFileSync(join(arbol, "packages/db/package.json"), '{"name":"@fx/db"}\n');
    writeFileSync(
      join(arbol, "packages/db/node_modules/pg/package.json"),
      '{"name":"pg","main":"index.js"}\n',
    );
    writeFileSync(
      join(arbol, "packages/db/node_modules/pg/index.js"),
      [
        'const fs = require("node:fs");',
        `fs.writeFileSync(${JSON.stringify(salir)}, "ya");`,
        "const dormir = new Int32Array(new SharedArrayBuffer(4));",
        "const vive = () => {",
        "  let texto;",
        `  try { texto = fs.readFileSync(${JSON.stringify(pidDelFalso)}, "utf8"); } catch { return true; }`,
        '  if (!texto.endsWith("\\n")) return true;',
        "  try { process.kill(Number(texto), 0); return true; } catch { return false; }",
        "};",
        "while (vive()) Atomics.wait(dormir, 0, 0, 20);",
        'process.stdout.write("\\nRASTRO-BASE " + JSON.stringify({ estado: "ok" }) + "\\n");',
        "process.exit(0);",
        "",
      ].join("\n"),
    );
    const falso = join(arbol, "vitest-falso.sh");
    writeFileSync(
      falso,
      `#!/bin/sh\necho $$ > '${pidDelFalso}'\nuntil [ -f '${salir}' ]; do sleep 0.02; done\nexit 0\n`,
    );
    chmodSync(falso, 0o755);
    const dir = nueva("rastros-carrera");
    const r = await conVitest(falso, () =>
      acotar(
        correrVitest({
          arbol,
          paquete: "packages/carrera",
          carpetaSalida: join(arbol, "salida"),
          env: {
            ...process.env,
            TEST_DATABASE_URL: "postgres://u:clave-de-prueba@127.0.0.1:1/x",
            COMPUERTA_RASTROS: dir,
            COMPUERTA_PS_MS: PLAZO_DE_PS_MS,
          },
          limiteMs: 300,
        }),
        120_000,
        "correrVitest",
      ),
    );
    assert.equal(r.noTermino, undefined, "terminó solo: no se venció");
    assert.match(r.problema, /vitest no dejó informe/);
    // El rastro del tope, que sobró, se borró: queda solo el de haber terminado sin informe.
    const rastros = readdirSync(dir);
    assert.equal(rastros.length, 1, rastros.join(", "));
    assert.match(
      readFileSync(join(dir, rastros[0]), "utf8"),
      /^Rastro de un paquete que terminó sin dejar informe[\s\S]*\nTerminó solo: salió con 0, sin señal;/,
    );
    assert.ok(existsSync(salir), "se empezó a recoger el rastro del tope");
  });

  it("un vitest que termina pronto y sin informe no es un cuelgue: su rastro dice cómo terminó", async () => {
    const arbol = nueva("arbol-bien");
    mkdirSync(join(arbol, "packages/bien"), { recursive: true });
    writeFileSync(join(arbol, "packages/bien/package.json"), '{"scripts":{"test":"vitest run"}}\n');
    const falso = join(arbol, "vitest-falso.sh");
    // Termina pronto y sin informe: es "vitest no dejó informe", no un cuelgue.
    writeFileSync(falso, "#!/bin/sh\nexit 0\n");
    chmodSync(falso, 0o755);
    const dir = nueva("rastros-bien");
    const r = await conVitest(falso, () =>
      correrVitest({
        arbol,
        paquete: "packages/bien",
        carpetaSalida: join(arbol, "salida"),
        env: { ...process.env, COMPUERTA_RASTROS: dir },
        limiteMs: 60_000,
      }),
    );
    assert.equal(r.noTermino, undefined);
    assert.match(r.problema, /vitest no dejó informe/);
    const rastros = readdirSync(dir);
    assert.equal(rastros.length, 1, rastros.join(", "));
    assert.doesNotMatch(readFileSync(join(dir, rastros[0]), "utf8"), /Pasó el tope|no terminó/);
  });
});
