/**
 * The appearance pages do not write inline styles, whenever their parts arrive (ADR 0147).
 *
 * React sends the page in parts: what a server component writes can travel apart (past 3200
 * characters in a row) and not be there when the server builds the HTML. If what is missing goes
 * inside an `<svg>` and what surrounds it already went out, React sends it afterwards in an
 * `<svg aria-hidden="true" style="display:none">`, and the content policy blocks that style (ADR
 * 0058). In the app it depends on how the pieces fall along the way; here it is always provoked:
 * everything that comes out of a server component arrives late, one batch at a time, with the outer
 * part already sent. What belongs to a client component does not travel in parts: it is drawn
 * whole.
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
// With a factory theme to accept: its notice also carries color swatches.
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

/** The client components of these pages: they arrive whole at the browser and at the HTML. */
const DE_CLIENTE: ReadonlySet<unknown> = new Set([Link, ColorSwatch, FactoryThemeOffer]);

/** What has yet to arrive. */
type Pendientes = Array<() => void>;

/** A part that is not there until someone delivers it. */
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

/** The tree of a server component, with each of its elements delivered late. */
function enPartes(node: ReactNode, pendientes: Pendientes): ReactNode {
  if (Array.isArray(node)) return node.map((child: ReactNode) => enPartes(child, pendientes));
  if (!isValidElement<Props>(node)) return node;
  const { type, props } = node;
  if (typeof type === "function" && !DE_CLIENTE.has(type)) {
    // Another server component: it runs on the server and what travels is what it returns.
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

/** The HTML that comes out when each batch arrives after all the previous has been sent. */
async function htmlConTodoTarde(page: ReactNode): Promise<string> {
  const pendientes: Pendientes = [];
  const salida = new PassThrough();
  const html = text(salida);
  const arbol = enPartes(page, pendientes);
  await new Promise<void>((resolve, reject) => {
    const stream = renderToPipeableStream(
      // The limit is that of `w/[slug]/loading.tsx`.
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
  // The cap cuts a tree that never finishes arriving; that of these pages has some ten levels.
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
      // The parts did arrive late.
      expect(html).toContain('<div hidden id="');
      expect(html.match(ESTILO_EN_LINEA)).toBeNull();
      expect(html).toContain(`fill="${factoryTheme.light.primary}"`);
    });
  }
});
