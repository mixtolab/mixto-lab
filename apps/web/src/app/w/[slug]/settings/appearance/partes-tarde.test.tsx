/**
 * Las páginas de apariencia no escriben estilos en línea, lleguen cuando lleguen sus partes
 * (ADR 0147).
 *
 * React manda la página en partes: lo que un componente de servidor escribe puede viajar aparte
 * (pasados 3200 caracteres en una fila) y no estar cuando el servidor arma el HTML. Si lo que falta
 * va dentro de un `<svg>` y lo que lo rodea ya salió, React lo manda después en un
 * `<svg aria-hidden="true" style="display:none">`, y la política de contenido bloquea ese estilo
 * (ADR 0058). En la app depende de cómo caigan los pedazos por el camino; aquí se provoca siempre:
 * todo lo que sale de un componente de servidor llega tarde, de a una tanda, con lo de afuera ya
 * enviado. Lo de un componente de cliente no viaja en partes: se dibuja entero.
 */

import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { factoryTheme, resolveTheme } from "@mixto/core";
import Link from "next/link";
import {
  type ComponentType,
  cloneElement,
  createElement,
  isValidElement,
  lazy,
  type ReactElement,
  type ReactNode,
  Suspense,
} from "react";
import { renderToPipeableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FactoryThemeOffer } from "@/components/appearance/factory-theme-offer";
import { ColorSwatch } from "@/components/color-swatch";
import TokenCatalogPage from "./catalog/page";
import AppearanceSettings from "./page";

vi.mock("@/server/access", () => ({
  getWorkspaceContext: async () => ({
    workspace: { id: "espacio", slug: "espacio-de-prueba" },
    allowed: () => true,
  }),
}));
vi.mock("@/server/db", () => ({ getDb: () => ({}) }));
// Con un tema de fábrica por aceptar: su aviso también lleva muestras de color.
vi.mock("@/server/theme", () => ({
  workspaceTheme: async () => factoryTheme,
  factoryThemeOffer: async () => ({
    version: "una",
    target: 4,
    now: resolveTheme({ radius: 3 }, 2),
    next: resolveTheme({ radius: 3 }),
  }),
}));
vi.mock("../actions", () => ({ acceptFactoryThemeAction: async () => ({ errors: {} }) }));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useMessages: () => ({ forms: { errors: {} } }),
  useLocale: () => "es",
  useTimeZone: () => "Etc/UTC",
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
  getLocale: async () => "es",
  getTimeZone: async () => "Etc/UTC",
}));

/** Los componentes de cliente de estas páginas: al navegador y al HTML llegan enteros. */
const DE_CLIENTE: ReadonlySet<unknown> = new Set([Link, ColorSwatch, FactoryThemeOffer]);

/** Lo que falta por llegar. */
type Pendientes = Array<() => void>;

/** Una parte que no está hasta que alguien la entrega. */
function tarde(node: ReactNode, pendientes: Pendientes, key?: string | null): ReactElement {
  const Parte = lazy(
    () =>
      new Promise<{ default: ComponentType }>((resolve) => {
        pendientes.push(() => resolve({ default: () => node }));
      }),
  );
  return createElement(Parte, { key: key ?? undefined });
}

type Props = Record<string, unknown> & { children?: ReactNode };

/** El árbol de un componente de servidor, con cada uno de sus elementos entregado tarde. */
function enPartes(node: ReactNode, pendientes: Pendientes): ReactNode {
  if (Array.isArray(node)) return node.map((child: ReactNode) => enPartes(child, pendientes));
  if (!isValidElement<Props>(node)) return node;
  const { type, props } = node;
  if (typeof type === "function" && !DE_CLIENTE.has(type)) {
    // Otro componente de servidor: corre en el servidor y lo que viaja es lo que devuelve.
    const render = type as (given: Props) => ReactNode;
    return enPartes(render(props), pendientes);
  }
  const convertido =
    props.children === undefined
      ? node
      : cloneElement(node, { children: enPartes(props.children, pendientes) });
  return tarde(convertido, pendientes, node.key);
}

const unaVuelta = () => new Promise<void>((resolve) => setImmediate(resolve));

/** El HTML que sale cuando cada tanda llega después de haber enviado todo lo anterior. */
async function htmlConTodoTarde(page: ReactNode): Promise<string> {
  const pendientes: Pendientes = [];
  const salida = new PassThrough();
  const html = text(salida);
  const arbol = enPartes(page, pendientes);
  await new Promise<void>((resolve, reject) => {
    const stream = renderToPipeableStream(
      // El límite es el de `w/[slug]/loading.tsx`.
      <main>
        <Suspense fallback={<p>cargando</p>}>{arbol}</Suspense>
      </main>,
      {
        onShellReady: () => {
          stream.pipe(salida);
          resolve();
        },
        onShellError: reject,
        onError: reject,
      },
    );
  });
  // El tope corta un árbol que no termine de llegar; el de estas páginas tiene unos diez niveles.
  for (let tanda = 0; tanda < 100; tanda += 1) {
    await unaVuelta();
    await unaVuelta();
    if (pendientes.length === 0) return html;
    for (const entregar of pendientes.splice(0)) entregar();
  }
  throw new Error("the page never finished arriving");
}

const ESTILO_EN_LINEA = /<[^>]*\sstyle=/g;

const params = Promise.resolve({ slug: "espacio-de-prueba" });

describe("con cada parte llegando tarde", () => {
  it("un <svg> escrito en el servidor deja un estilo en línea (el supuesto sobre React)", async () => {
    const html = await htmlConTodoTarde(
      <div>
        <svg aria-hidden viewBox="0 0 1 1">
          <rect width="1" height="1" />
        </svg>
      </div>,
    );
    expect(html).toContain('<svg aria-hidden="true" style="display:none" id="');
  });

  for (const [nombre, pagina] of [
    ["apariencia", AppearanceSettings],
    ["el catálogo de tokens", TokenCatalogPage],
  ] as const) {
    it(`${nombre}: ningún estilo en línea, y las muestras llegan con su color`, async () => {
      const html = await htmlConTodoTarde(await pagina({ params }));
      // Las partes llegaron tarde de verdad.
      expect(html).toContain('<div hidden id="');
      expect(html.match(ESTILO_EN_LINEA)).toBeNull();
      expect(html).toContain(`fill="${factoryTheme.light.primary}"`);
    });
  }
});
