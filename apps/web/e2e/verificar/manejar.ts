/**
 * The hand of the `verify-mixto` skill (ADR 0148): a batch of steps over a page of the Playwright
 * browser, by role and accessible name, never by coordinates. The session (cookies and the last
 * address) is saved and the next batch resumes it; what is half typed in a form is not. After each
 * step that does something, it leaves in the evidence the screen as a screen reader reads it and a
 * capture.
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
/** How long without any request on its way is a settled screen. */
const CALMA = 500;
const PLAZO_DE_LECTURAS = 4_000;
/** The ceiling of `plazo=`, in seconds: no step waits endlessly. */
const PLAZO_MAXIMO = 120;
const TELEFONO = { width: 390, height: 844 };

export interface Pedido {
  estado: Estado;
  pasos: readonly Paso[];
  mensajes: Mensajes;
  /** The session name: each person has theirs. */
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
 * Of what matches, what is in view. Looking only at the first match would lie both ways: a hidden
 * one ahead (the option of a list) would cover the one that is seen.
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
    // What a person does not see but makes the test not valid.
    page.on("pageerror", (error) => anotar(`  AVISO error en la página: ${error.message}`));
    page.on("console", (mensaje) => {
      if (mensaje.type() === "error") anotar(`  AVISO consola: ${mensaje.text()}`);
    });
    page.on("response", (respuesta) => {
      if (respuesta.status() >= 500) {
        anotar(`  AVISO respuesta ${respuesta.status()}: ${respuesta.url()}`);
      }
    });

    // The requests on their way, counted here: Playwright's `networkidle` belongs to the document
    // and, once reached, returns at once even if a click has just sent something.
    const enCamino = new Set<Request>();
    let ultimoMovimiento = performance.now();
    const movimiento = (pedidoHecho: Request, empieza: boolean) => {
      if (empieza) enCamino.add(pedidoHecho);
      else enCamino.delete(pedidoHecho);
      ultimoMovimiento = performance.now();
    };
    page.on("request", (r) => {
      // On starting a new document, the reads of the previous one are cut, and the browser does not
      // always report it (the app preloads). What writes keeps being counted.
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
     * Waits for the screen to settle: nothing that writes on its way and a while without movement.
     * Reads are given a short deadline (a cut preload may never report, and cutting it loses
     * nothing). Says whether nothing that writes was left; the proof is given by a `ver` step.
     */
    const asentar = async (): Promise<boolean> => {
      const desde = performance.now();
      // The calm is counted from now: what a step sends may take an instant to go out.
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
    // The number continues from one batch to the next: evidence is never overwritten.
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
      // The capture is of the whole page: with the page scrolled, what is fixed to the window (the
      // sidebar) would come out at mid height. It is scrolled up before taking it.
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
        // What is typed, without the saved values: a single-use link does not go to the log.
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
              // About a settled screen: something that has not yet arrived is not seen either.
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
          // The screen is shown: the names that do exist are there.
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
    // Closing the browser with a request on its way would cut it. The session is saved also if a
    // step failed: the next batch resumes where this one was left.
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
