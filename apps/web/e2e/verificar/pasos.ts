/**
 * Lo que se le pide a la orden `manejar` de la habilidad `verificar-mixto` (ADR 0148): una lista
 * de pasos separados por `+`, cada uno con su acción y sus datos `clave=valor`. Aquí se leen y se
 * resuelven los textos; no toca el navegador.
 *
 * Un texto que empieza con `@` es una clave de idioma de la app (`@auth.login.submit`) y se lee
 * de `messages/es.json`: así una receta no se pudre cuando cambia el texto. `{{nombre}}` es un
 * valor que un paso `guardar` anotó antes.
 */

/** Qué datos pide cada acción. `uno` exige que venga exactamente una de esas maneras. */
const ACCIONES = {
  abrir: { pide: ["ruta"], puede: [] },
  recargar: { pide: [], puede: [] },
  clic: { pide: [], puede: [], objetivo: true },
  llenar: { pide: ["valor"], puede: [], objetivo: true },
  elegir: { pide: ["opcion"], puede: [], objetivo: true },
  marcar: { pide: [], puede: [], objetivo: true },
  subir: { pide: ["archivo"], puede: [], objetivo: true },
  tecla: { pide: ["tecla"], puede: [], objetivo: "opcional" },
  ver: { pide: [], puede: ["plazo"], objetivo: true },
  "no-ver": { pide: [], puede: ["plazo"], objetivo: true },
  guardar: { pide: ["como"], puede: [], objetivo: true },
  leer: { pide: [], puede: [] },
  captura: { pide: ["nombre-de-archivo"], puede: [] },
} as const;

export type Accion = keyof typeof ACCIONES;

/** Las maneras de señalar algo en la pantalla: por rol y nombre, por etiqueta o por texto. */
const OBJETIVO = ["rol", "nombre", "etiqueta", "texto"] as const;
const ALCANCE = ["dentro-rol", "dentro-nombre", "dentro-texto"] as const;

export interface Paso {
  accion: Accion;
  datos: Readonly<Record<string, string>>;
}

function esAccion(texto: string): texto is Accion {
  return Object.hasOwn(ACCIONES, texto);
}

export function leerPasos(argumentos: readonly string[]): Paso[] {
  const grupos: string[][] = [[]];
  for (const argumento of argumentos) {
    if (argumento === "+") grupos.push([]);
    else grupos.at(-1)?.push(argumento);
  }
  const pasos = grupos.filter((grupo) => grupo.length > 0).map(leerPaso);
  if (pasos.length === 0) throw new Error("no hay ningún paso que hacer");
  return pasos;
}

function leerPaso([accion = "", ...resto]: string[]): Paso {
  if (!esAccion(accion)) {
    throw new Error(`\`${accion}\` no es una acción: ${Object.keys(ACCIONES).join(", ")}`);
  }
  const datos: Record<string, string> = {};
  for (const parte of resto) {
    const corte = parte.indexOf("=");
    if (corte <= 0) throw new Error(`${accion}: \`${parte}\` no tiene la forma clave=valor`);
    const clave = parte.slice(0, corte);
    if (Object.hasOwn(datos, clave)) throw new Error(`${accion}: \`${clave}\` está dos veces`);
    datos[clave] = parte.slice(corte + 1);
  }
  const forma: {
    pide: readonly string[];
    puede: readonly string[];
    objetivo?: boolean | "opcional";
  } = ACCIONES[accion];
  const aceptadas = [
    ...forma.pide,
    ...forma.puede,
    ...(forma.objetivo ? [...OBJETIVO, ...ALCANCE, "parcial"] : []),
  ];
  for (const clave of Object.keys(datos)) {
    if (!aceptadas.includes(clave)) throw new Error(`${accion}: no entiende \`${clave}=\``);
  }
  for (const clave of forma.pide) {
    if (!Object.hasOwn(datos, clave)) throw new Error(`${accion}: falta \`${clave}=\``);
  }
  if (forma.objetivo) revisarObjetivo(accion, datos, forma.objetivo === "opcional");
  return { accion, datos };
}

function revisarObjetivo(accion: string, datos: Record<string, string>, opcional: boolean): void {
  const maneras = ["rol", "etiqueta", "texto"].filter((clave) => Object.hasOwn(datos, clave));
  if (maneras.length === 0 && opcional && !Object.hasOwn(datos, "nombre")) return;
  if (maneras.length !== 1) {
    throw new Error(`${accion}: señala con una sola de \`rol=\`, \`etiqueta=\` o \`texto=\``);
  }
  if (Object.hasOwn(datos, "nombre") && maneras[0] !== "rol") {
    throw new Error(`${accion}: \`nombre=\` va con \`rol=\``);
  }
  const alcance = ALCANCE.filter((clave) => Object.hasOwn(datos, clave));
  if (alcance.length > 0 && !Object.hasOwn(datos, "dentro-rol")) {
    throw new Error(`${accion}: \`${alcance[0]}=\` pide \`dentro-rol=\``);
  }
}

export type Mensajes = { readonly [clave: string]: unknown };

function mensajeDe(mensajes: Mensajes, clave: string): string {
  let nodo: unknown = mensajes;
  for (const parte of clave.split(".")) {
    nodo =
      typeof nodo === "object" && nodo !== null && Object.hasOwn(nodo, parte)
        ? Reflect.get(nodo, parte)
        : undefined;
  }
  if (typeof nodo !== "string") {
    throw new Error(`\`@${clave}\` no es un texto de la app (apps/web/messages/es.json)`);
  }
  return nodo;
}

const escapar = (texto: string) => texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * El texto que se busca en la pantalla. `@clave` se lee de los mensajes; sus parámetros se dan
 * como `@clave{nombre=valor;otro=valor}` y el que no se dé vale como cualquier texto (devuelve
 * una expresión regular). Un mensaje con plural, selección o marcas no se arma aquí: se señala
 * por rol o por un trozo escrito.
 */
export function textoBuscado(pedido: string, mensajes: Mensajes, parcial = false): string | RegExp {
  if (!pedido.startsWith("@")) return pedido;
  const partes = /^@([\w-]+(?:\.[\w-]+)+)(?:\{([^{}]*)\})?$/.exec(pedido);
  if (!partes?.[1]) throw new Error(`\`${pedido}\` no tiene la forma @clave.de.idioma`);
  let mensaje = mensajeDe(mensajes, partes[1]);
  for (const par of (partes[2] ?? "").split(";").filter((p) => p !== "")) {
    const [nombre, ...valor] = par.split("=");
    const hueco = `{${nombre}}`;
    if (!mensaje.includes(hueco)) throw new Error(`\`@${partes[1]}\` no tiene ${hueco}`);
    mensaje = mensaje.replaceAll(hueco, valor.join("="));
  }
  if (/\{\s*\w+\s*,|<\/?\w+>/.test(mensaje)) {
    throw new Error(
      `\`@${partes[1]}\` tiene plural, selección o marcas: escribe el trozo que se ve`,
    );
  }
  const trozos = mensaje.split(/\{\w+\}/);
  if (trozos.length === 1) return mensaje;
  const cuerpo = trozos.map(escapar).join(".+");
  return new RegExp(parcial ? cuerpo : `^${cuerpo}$`);
}

/** Cambia cada `{{nombre}}` por el valor guardado. Uno que no se guardó es un error. */
export function conGuardados(texto: string, guardados: Readonly<Record<string, string>>): string {
  return texto.replace(/\{\{([\w-]+)\}\}/g, (_, nombre: string) => {
    const valor = Object.hasOwn(guardados, nombre) ? guardados[nombre] : undefined;
    if (valor === undefined) {
      throw new Error(`no hay nada guardado como \`${nombre}\` (paso \`guardar\`)`);
    }
    return valor;
  });
}

/**
 * La dirección que abre `abrir`: una ruta de la instancia o una dirección completa suya (el
 * enlace de una invitación). Cualquier otro origen se rechaza.
 */
export function direccionDeLaInstancia(ruta: string, base: string): string {
  const destino = new URL(ruta, base);
  if (destino.origin !== new URL(base).origin) {
    throw new Error(`\`${ruta}\` sale de la instancia (${base}): no se abre`);
  }
  return destino.toString();
}

const OPCIONES_A_LA_VISTA = 4;
const LINEAS_A_LA_VISTA = 160;

/**
 * La pantalla para leerla en la terminal: una lista larga de opciones (las monedas) se resume y el
 * total se recorta. El archivo de la evidencia la guarda entera.
 */
export function resumirPantalla(arbol: string): string {
  const salida: string[] = [];
  let seguidas = 0;
  let omitidas = 0;
  let sangria = "";
  const cerrar = () => {
    if (omitidas > 0) salida.push(`${sangria}… y ${omitidas} opciones más`);
    seguidas = 0;
    omitidas = 0;
  };
  for (const linea of arbol.split("\n")) {
    const opcion = /^(\s*)- option /.exec(linea);
    if (!opcion) cerrar();
    else {
      sangria = opcion[1] ?? "";
      seguidas += 1;
      if (seguidas > OPCIONES_A_LA_VISTA && !linea.includes("[selected]")) {
        omitidas += 1;
        continue;
      }
    }
    salida.push(linea);
  }
  cerrar();
  if (salida.length <= LINEAS_A_LA_VISTA) return salida.join("\n");
  const resto = salida.length - LINEAS_A_LA_VISTA;
  return [...salida.slice(0, LINEAS_A_LA_VISTA), `… ${resto} líneas más en el archivo`].join("\n");
}

/** Los pasos que hay: la prueba compara esta lista con la tabla de la habilidad. */
export const ACCIONES_CONOCIDAS: readonly string[] = Object.keys(ACCIONES);
