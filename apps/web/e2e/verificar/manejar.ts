/**
 * La mano de la habilidad `verificar-mixto` (ADR 0148): una tanda de pasos sobre una página del
 * navegador de Playwright, por rol y nombre accesible, nunca por coordenadas. La sesión (galletas
 * y la última dirección) queda guardada y la tanda siguiente la retoma; lo que está a medio
 * escribir en un formulario no. Después de cada paso que hace algo, deja en la evidencia la
 * pantalla como la lee un lector de pantalla y una captura.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as esperar } from "node:timers/promises";
import { chromium, type Locator, type Page, type Request } from "@playwright/test";
import type { Estado } from "./instancia";
import {
  conGuardados,
  direccionDeLaInstancia,
  type Mensajes,
  type Paso,
  resumirPantalla,
  textoBuscado,
} from "./pasos";

const PLAZO_POR_PASO = 15_000;
/** Cuánto sin ningún pedido en camino es una pantalla asentada. */
const CALMA = 500;
const PLAZO_DE_LECTURAS = 4_000;
/** El techo de `plazo=`, en segundos: ningún paso espera sin fin. */
const PLAZO_MAXIMO = 120;
const TELEFONO = { width: 390, height: 844 };

export interface Pedido {
  estado: Estado;
  pasos: readonly Paso[];
  mensajes: Mensajes;
  /** El nombre de la sesión: cada persona tiene la suya. */
  como: string;
  telefono: boolean;
}

type Rol = Parameters<Page["getByRole"]>[0];

function leerJson(archivo: string): Record<string, string> {
  if (!existsSync(archivo)) return {};
  const leido: unknown = JSON.parse(readFileSync(archivo, "utf8"));
  if (typeof leido !== "object" || leido === null) return {};
  return Object.fromEntries(
    Object.entries(leido).filter((par): par is [string, string] => typeof par[1] === "string"),
  );
}

function objetivo(
  page: Page,
  datos: Readonly<Record<string, string>>,
  texto: (pedido: string, parcial: boolean) => string | RegExp,
): Locator {
  const parcial = datos.parcial === "si";
  const exact = !parcial;
  let alcance: Page | Locator = page;
  const dentroRol = datos["dentro-rol"];
  if (dentroRol !== undefined) {
    const nombre = datos["dentro-nombre"];
    let marco = page.getByRole(
      dentroRol as Rol,
      nombre === undefined ? {} : { name: texto(nombre, parcial), exact },
    );
    const contiene = datos["dentro-texto"];
    if (contiene !== undefined) marco = marco.filter({ hasText: texto(contiene, true) });
    alcance = marco;
  }
  if (datos.rol !== undefined) {
    return alcance.getByRole(
      datos.rol as Rol,
      datos.nombre === undefined ? {} : { name: texto(datos.nombre, parcial), exact },
    );
  }
  if (datos.etiqueta !== undefined) {
    return alcance.getByLabel(texto(datos.etiqueta, parcial), { exact });
  }
  return alcance.getByText(texto(datos.texto ?? "", parcial), { exact });
}

/**
 * De lo que calza, lo que está a la vista. Mirar solo la primera coincidencia mentiría en los dos
 * sentidos: una oculta delante (la opción de una lista) taparía a la que se ve.
 */
const aLaVista = (todo: Locator) => todo.filter({ visible: true }).first();

export async function manejar(pedido: Pedido): Promise<void> {
  const { estado, pasos, mensajes, como, telefono } = pedido;
  if (!/^[\w-]+$/.test(como)) throw new Error(`\`${como}\` no sirve de nombre de sesión`);
  const base = `http://localhost:${estado.puerto}`;
  const sesiones = join(estado.temporal, "sesiones");
  mkdirSync(sesiones, { recursive: true });
  mkdirSync(estado.evidencia, { recursive: true });
  const galletas = join(sesiones, `${como}.json`);
  const ultima = join(sesiones, `${como}.url`);
  const archivoDeGuardados = join(sesiones, "guardados.json");
  const guardados = leerJson(archivoDeGuardados);
  const registro = join(estado.evidencia, "registro.md");
  const anotar = (linea: string) => {
    appendFileSync(registro, `${linea}\n`);
    process.stdout.write(`${linea}\n`);
  };

  const browser = await chromium.launch(
    process.env.FLOWS_CHROMIUM_PATH ? { executablePath: process.env.FLOWS_CHROMIUM_PATH } : {},
  );
  try {
    const context = await browser.newContext({
      locale: "es-ES",
      ...(telefono ? { viewport: TELEFONO } : {}),
      ...(existsSync(galletas) ? { storageState: galletas } : {}),
    });
    context.setDefaultTimeout(PLAZO_POR_PASO);
    const page = await context.newPage();
    // Lo que una persona no ve pero hace que la prueba no valga.
    page.on("pageerror", (error) => anotar(`  AVISO error en la página: ${error.message}`));
    page.on("console", (mensaje) => {
      if (mensaje.type() === "error") anotar(`  AVISO consola: ${mensaje.text()}`);
    });
    page.on("response", (respuesta) => {
      if (respuesta.status() >= 500) {
        anotar(`  AVISO respuesta ${respuesta.status()}: ${respuesta.url()}`);
      }
    });

    // Los pedidos en camino, contados aquí: `networkidle` de Playwright es del documento y, ya
    // alcanzado, vuelve al instante aunque un clic acabe de mandar algo.
    const enCamino = new Set<Request>();
    let ultimoMovimiento = performance.now();
    const movimiento = (pedidoHecho: Request, empieza: boolean) => {
      if (empieza) enCamino.add(pedidoHecho);
      else enCamino.delete(pedidoHecho);
      ultimoMovimiento = performance.now();
    };
    page.on("request", (r) => {
      // Al empezar un documento nuevo, las lecturas del anterior se cortan, y el navegador no
      // siempre lo avisa (las precargas de la app). Lo que escribe se sigue contando.
      if (r.isNavigationRequest() && r.frame() === page.mainFrame()) {
        for (const anterior of enCamino) {
          if (anterior.method() === "GET") enCamino.delete(anterior);
        }
      }
      movimiento(r, true);
    });
    page.on("requestfinished", (r) => movimiento(r, false));
    page.on("requestfailed", (r) => movimiento(r, false));
    const escrituras = () => [...enCamino].filter((r) => r.method() !== "GET");
    /**
     * Espera a que la pantalla se asiente: nada que escriba en camino y un rato sin movimiento. A
     * las lecturas se les da un plazo corto (una precarga cortada puede no avisar nunca, y cortarla
     * no pierde nada). Dice si no quedó nada que escriba; la prueba la da un paso `ver`.
     */
    const asentar = async (): Promise<boolean> => {
      const desde = performance.now();
      // La calma se cuenta desde ahora: lo que un paso manda puede tardar un instante en salir.
      ultimoMovimiento = desde;
      while (performance.now() - desde < PLAZO_POR_PASO) {
        const sinLecturas = enCamino.size === 0 || performance.now() - desde >= PLAZO_DE_LECTURAS;
        const enCalma = performance.now() - ultimoMovimiento >= CALMA;
        if (escrituras().length === 0 && sinLecturas && enCalma) return true;
        await esperar(50);
      }
      if (escrituras().length === 0) return true;
      anotar(
        `  AVISO sigue en camino: ${escrituras()
          .map((r) => `${r.method()} ${r.url()}`)
          .join(", ")}`,
      );
      return false;
    };
    // El número sigue de una tanda a otra: nunca se pisa una evidencia.
    const contador = join(estado.temporal, "numero");
    const siguiente = () => {
      const numero = existsSync(contador) ? Number(readFileSync(contador, "utf8")) + 1 : 1;
      writeFileSync(contador, String(numero));
      return String(numero).padStart(3, "0");
    };
    const guardarPantalla = async (etiqueta: string) => {
      const nombre = `${siguiente()}-${etiqueta}`;
      const arbol = await page.locator("body").ariaSnapshot();
      writeFileSync(join(estado.evidencia, `${nombre}.aria.txt`), `${page.url()}\n\n${arbol}\n`);
      // La captura es de la página entera: con la página corrida, lo que va fijo a la ventana (la
      // barra lateral) saldría a media altura. Se sube antes de tomarla.
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(estado.evidencia, `${nombre}.png`), fullPage: true });
      anotar(`  evidencia: ${nombre}.aria.txt y ${nombre}.png`);
      return arbol;
    };

    anotar(
      `\n## tanda como \`${como}\`${telefono ? " (teléfono)" : ""}, commit ${estado.commit.slice(0, 7)}`,
    );
    let fallo: unknown;
    try {
      if (pasos[0]?.accion !== "abrir") {
        if (!existsSync(ultima))
          throw new Error("la primera tanda de una sesión empieza con `abrir`");
        await page.goto(readFileSync(ultima, "utf8"));
        await asentar();
      }

      for (const paso of pasos) {
        const datos = Object.fromEntries(
          Object.entries(paso.datos).map(([k, v]) => [k, conGuardados(v, guardados)]),
        );
        const texto = (p: string, parcial: boolean) => textoBuscado(p, mensajes, parcial);
        const valor = (p: string) => {
          const resuelto = textoBuscado(p, mensajes);
          if (typeof resuelto !== "string") throw new Error(`\`${p}\` pide un parámetro`);
          return resuelto;
        };
        // Lo escrito, sin los valores guardados: un enlace de un solo uso no va al registro.
        anotar(
          `- ${paso.accion} ${Object.entries(paso.datos)
            .map(([k, v]) => `${k}=${v}`)
            .join(" ")}`.trimEnd(),
        );
        const plazo = datos.plazo === undefined ? undefined : Number(datos.plazo);
        if (plazo !== undefined && !(plazo > 0 && plazo <= PLAZO_MAXIMO)) {
          throw new Error(`plazo= va en segundos, hasta ${PLAZO_MAXIMO}`);
        }
        const espera = plazo === undefined ? {} : { timeout: plazo * 1000 };
        try {
          switch (paso.accion) {
            case "abrir": {
              const respuesta = await page.goto(direccionDeLaInstancia(datos.ruta ?? "", base));
              anotar(`  respondió ${respuesta?.status() ?? "sin código"} en ${page.url()}`);
              break;
            }
            case "recargar":
              await page.reload();
              break;
            case "clic":
              await objetivo(page, datos, texto).click();
              break;
            case "llenar":
              await objetivo(page, datos, texto).fill(valor(datos.valor ?? ""));
              break;
            case "elegir":
              await objetivo(page, datos, texto).selectOption(
                datos.opcion?.startsWith("@")
                  ? { label: valor(datos.opcion) }
                  : (datos.opcion ?? ""),
              );
              break;
            case "marcar":
              await objetivo(page, datos, texto).check();
              break;
            case "subir":
              await objetivo(page, datos, texto).setInputFiles(datos.archivo ?? "");
              break;
            case "tecla":
              if (datos.rol ?? datos.etiqueta ?? datos.texto) {
                await objetivo(page, datos, texto).press(datos.tecla ?? "");
              } else await page.keyboard.press(datos.tecla ?? "");
              break;
            case "ver":
              await aLaVista(objetivo(page, datos, texto)).waitFor({ state: "visible", ...espera });
              anotar("  se ve");
              break;
            case "no-ver":
              // Sobre una pantalla asentada: algo que todavía no llegó tampoco se ve.
              await asentar();
              await aLaVista(objetivo(page, datos, texto)).waitFor({ state: "hidden", ...espera });
              anotar("  no se ve");
              break;
            case "guardar": {
              const elemento = objetivo(page, datos, texto);
              const etiqueta = await elemento.evaluate((nodo) => nodo.tagName);
              const leido = ["INPUT", "TEXTAREA", "SELECT"].includes(etiqueta)
                ? await elemento.inputValue()
                : ((await elemento.textContent()) ?? "").trim();
              guardados[datos.como ?? ""] = leido;
              writeFileSync(archivoDeGuardados, JSON.stringify(guardados));
              anotar(`  guardado como {{${datos.como}}}`);
              break;
            }
            case "leer":
              process.stdout.write(`${resumirPantalla(await guardarPantalla("leer"))}\n`);
              break;
            case "captura":
              await guardarPantalla(
                (datos["nombre-de-archivo"] ?? "").replace(/[^\w-]+/g, "-") || "captura",
              );
              break;
          }
        } catch (error) {
          const motivo = error instanceof Error ? error.message : String(error);
          anotar(`  FALLÓ: ${motivo.split("\n").slice(0, 12).join("\n  ")}`);
          // Se muestra la pantalla: ahí están los nombres que sí existen.
          process.stdout.write(`${resumirPantalla(await guardarPantalla("fallo"))}\n`);
          throw new Error(`el paso \`${paso.accion}\` no se pudo hacer`);
        }
        if (!["ver", "no-ver", "leer", "captura", "guardar"].includes(paso.accion)) {
          await asentar();
          await guardarPantalla(paso.accion);
        }
      }
    } catch (error) {
      fallo = error;
    }
    // Cerrar el navegador con un pedido en camino lo cortaría. La sesión se guarda también si un
    // paso falló: la tanda siguiente retoma donde quedó esta.
    const calmada = await asentar();
    if (page.url().startsWith(base)) {
      await context.storageState({ path: galletas });
      writeFileSync(ultima, page.url());
      anotar(`  quedó en ${page.url()}`);
    }
    if (fallo !== undefined) throw fallo;
    if (!calmada) {
      throw new Error(
        "la tanda se cierra con un pedido en camino: no se sabe si terminó. Mira lo guardado",
      );
    }
  } finally {
    await browser.close();
  }
}
