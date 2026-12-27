import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createWidgetRegistry,
  describeWidget,
  resolveWidgetOptions,
  typeNameProblems,
  validatePageWidgets,
  WIDGET_REGISTRY_MAX,
  type WidgetDefinition,
  type WidgetOrigin,
  type WidgetUpgrade,
} from "./index";
import { kpiCard, labelled, MOCK_WIDGETS, mockRegistry, tabs } from "./testing";

const isTags = (value: unknown): value is { tags: string[] } =>
  value !== null && typeof value === "object" && "tags" in value && Array.isArray(value.tags);

function thrown(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("it did not throw");
}

/** kpi-card con este esquema de opciones, en su versión 1. */
const withOptions = (options: z.ZodObject): WidgetDefinition => {
  const v1 = kpiCard.versions[1];
  if (!v1) throw new Error("kpi-card has version 1");
  return { ...kpiCard, versions: { 1: { ...v1, ...labelled(options) } } };
};

/**
 * Lo que se alcanza desde un valor por sus propiedades, sin entrar en las funciones mismas: las
 * funciones y los objetos. De un getter se anota la función y también lo que entrega: Zod deja la
 * forma de un objeto (`def.shape`) como getter hasta su primer uso, y un recorrido que no lo lee se
 * queda en el nodo de arriba y no ve ninguna opción (tercera revisión).
 */
function reachableFrom(root: unknown): { functions: Set<unknown>; objects: Set<object> } {
  const functions = new Set<unknown>();
  const objects = new Set<object>();
  const visit = (value: unknown): void => {
    if (typeof value === "function") {
      functions.add(value);
      return;
    }
    if (value === null || typeof value !== "object" || objects.has(value)) return;
    objects.add(value);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor) continue;
      if ("value" in descriptor) visit(descriptor.value);
      visit(descriptor.get);
      visit(descriptor.set);
      if (!descriptor.get) continue;
      let given: unknown;
      try {
        given = Reflect.get(value, key);
      } catch {
        // Un getter que lanza no entrega nada que recorrer.
        continue;
      }
      visit(given);
    }
  };
  visit(root);
  return { functions, objects };
}

/** Si el recorrido llegó a una revisión de Zod con ese nombre (`max_length`). */
const reachesCheck = (objects: ReadonlySet<object>, name: string): boolean =>
  [...objects].some((o) => "check" in o && o.check === name);

/**
 * Las funciones de la librería: lo que exporta Zod, y el `when` que pone en sus revisiones de largo
 * (una sola función, la misma en todas). Lo demás que comparten dos esquemas es del autor.
 */
const LIBRARY = new Set<unknown>([
  ...Object.values(z),
  ...Object.values(z.core),
  z.minLength(1)._zod.def.when,
]);

const named = (type: string): WidgetDefinition => ({
  ...kpiCard,
  manifest: { ...kpiCard.manifest, type },
});

describe("registro de tipos de widget", () => {
  it("anota los tipos de mentira y los lista por tipo", () => {
    const registry = mockRegistry();
    expect(registry.list().map((m) => m.type)).toEqual(
      MOCK_WIDGETS.map((d) => d.manifest.type).sort(),
    );
    // Guarda su propia copia, igual en lo que declara.
    expect(registry.get("kpi-card")).not.toBe(kpiCard);
    expect(registry.get("kpi-card")?.manifest).toEqual(kpiCard.manifest);
    expect(registry.get("mapa")).toBeUndefined();
  });

  /** Una página de un widget kpi-card con esas opciones y un campo en la ranura. */
  const kpiPage = (options: Record<string, unknown>, value: string[] = ["venta"]) => ({
    schemaVersion: 1,
    title: "Ejemplo",
    datasets: { ventas: { id: "0195f3a0-0000-7000-8000-000000000001" } },
    variables: {},
    widgets: [
      {
        id: "tarjeta",
        type: "kpi-card",
        typeVersion: 1,
        layout: {
          phone: { x: 0, y: 0, w: 12, h: 2 },
          tablet: { x: 0, y: 0, w: 6, h: 2 },
          desktop: { x: 0, y: 0, w: 4, h: 2 },
        },
        data: {
          dataset: "ventas",
          params: {},
          shape: { measures: [{ name: "venta", agg: "sum", field: "venta" }] },
          slots: { value },
        },
        options,
      },
    ],
  });
  const reasons = (raw: unknown, registry = mockRegistry()) => {
    const result = validatePageWidgets(raw, registry);
    return result.ok ? [] : result.problems.map((p) => [p.path, p.reason]);
  };

  it("cambiar la definición después de registrarla no cambia lo que se valida", () => {
    // Observación de la revisión: el registro guardaba la definición por referencia.
    const v1 = kpiCard.versions[1];
    if (!v1?.data) throw new Error("kpi-card has version 1 with data");
    const format = z.enum(["number", "currency", "percent"]);
    const definition = {
      ...kpiCard,
      versions: {
        1: {
          ...v1,
          data: structuredClone(v1.data),
          ...labelled(z.strictObject({ format: format.default("number") })),
        },
      },
    };
    const registry = createWidgetRegistry();
    registry.register(definition, "catalog");
    // Los datos y el esquema, cambiados en el lugar.
    const slot = definition.versions[1].data.slots.value;
    if (!slot) throw new Error("kpi-card has a value slot");
    (slot as { max: number }).max = 5;
    (format._zod.def.entries as Record<string, string>).euros = "euros";
    (definition.versions as Record<number, unknown>)[1] = { broken: true };
    expect(reasons(kpiPage({ format: "euros" }, ["venta", "venta"]), registry)).toEqual([
      ["/widgets/0/options/format", "not_allowed"],
      ["/widgets/0/data/slots/value", "too_many"],
    ]);
  });

  it("un valor por defecto escrito como función corre al registrar, nunca al validar", () => {
    // Menor 8: no se puede saber si `.default()` recibió una función (Zod la guarda en un cierre).
    // El registro lee el valor una vez y guarda el dato: la función no vuelve a correr.
    let calls = 0;
    let broken = false;
    const goal = z
      .number()
      .nullable()
      .default(() => {
        calls += 1;
        if (broken) throw new Error("rota");
        return 7;
      });
    const v1 = kpiCard.versions[1];
    if (!v1) throw new Error("kpi-card has version 1");
    const registry = createWidgetRegistry();
    registry.register(
      { ...kpiCard, versions: { 1: { ...v1, ...labelled(z.strictObject({ goal })) } } },
      "catalog",
    );
    const afterRegister = calls;
    broken = true;
    for (let i = 0; i < 3; i += 1) {
      const result = validatePageWidgets(kpiPage({}), registry);
      expect(result.ok && result.page.widgets[0]?.options).toEqual({});
    }
    const parsed = registry.get("kpi-card")?.versions[1]?.options.safeParse({});
    expect(parsed?.success && parsed.data).toEqual({ goal: 7 });
    expect(calls).toBe(afterRegister);
  });

  it("ninguna función del esquema del autor se alcanza desde lo que valida el registro", () => {
    // Grave 1 de la segunda revisión: la copia heredaba las funciones del original (el texto de
    // un error, por ejemplo). El registro arma su esquema desde las reglas congeladas.
    const author = z.strictObject({
      t: z
        .string({ error: () => "texto" })
        .max(5, { error: () => "largo" })
        .default(() => "a"),
      n: z.number().min(0, "mensaje").default(1),
      get g() {
        return z.boolean({ error: () => "sí o no" }).default(false);
      },
    });
    const registry = createWidgetRegistry();
    registry.register(withOptions(author), "catalog");
    const fromAuthor = [...reachableFrom(author).functions].filter((f) => !LIBRARY.has(f));
    // La prueba mira algo: el esquema del autor tiene funciones suyas.
    expect(fromAuthor.length).toBeGreaterThan(0);
    const registered = reachableFrom(registry.get("kpi-card")?.versions[1]?.options);
    // Y mira adentro del esquema del registro: llega hasta la revisión de largo de `t`. Sin leer
    // lo que entregan los getters se quedaba en el nodo de arriba, y daba verde con una función
    // del autor copiada en una opción.
    expect(reachesCheck(registered.objects, "max_length")).toBe(true);
    expect(fromAuthor.filter((f) => registered.functions.has(f))).toEqual([]);
  });

  it("la función de error del autor no se llama al validar", () => {
    let calls = 0;
    const counted = () => {
      calls += 1;
      return "largo";
    };
    const registry = createWidgetRegistry();
    registry.register(
      withOptions(z.strictObject({ t: z.string().max(5, { error: counted }).default("a") })),
      "catalog",
    );
    expect(reasons(kpiPage({ t: "demasiado" }), registry)).toEqual([
      ["/widgets/0/options/t", "too_long"],
    ]);
    expect(calls).toBe(0);
  });

  it("una función del autor que lanza no hace lanzar a la revisión de la página", () => {
    const registry = createWidgetRegistry();
    const broken = () => {
      throw new Error("rota");
    };
    registry.register(
      withOptions(
        z.strictObject({ t: z.string({ error: broken }).max(5, { error: broken }).default("a") }),
      ),
      "catalog",
    );
    expect(reasons(kpiPage({ t: "demasiado" }), registry)).toEqual([
      ["/widgets/0/options/t", "too_long"],
    ]);
    expect(reasons(kpiPage({ t: 5 }), registry)).toEqual([["/widgets/0/options/t", "wrong_type"]]);
  });

  it("lo que entrega get no deja cambiar lo que se valida", () => {
    const registry = createWidgetRegistry();
    const format = z.enum(["number", "currency"]);
    registry.register(withOptions(z.strictObject({ format: format.default("number") })), "catalog");
    const got = registry.get("kpi-card");
    const version = got?.versions[1];
    if (!got || !version?.data) throw new Error("kpi-card has version 1 with data");
    // El esquema entregado, cambiado: otra entrada en la lista y otra forma de validar.
    const options = version.options;
    const entries = (options as z.ZodObject<{ format: z.ZodDefault<typeof format> }>)._zod.def.shape
      .format._zod.def.innerType._zod.def.entries;
    Object.assign(entries, { euros: "euros" });
    Object.assign(options, { safeParse: () => ({ success: true, data: {} }) });
    // Los datos, congelados: cambiarlos lanza.
    expect(() => Object.assign(version.data ?? {}, { required: false })).toThrow(TypeError);
    expect(() => Object.assign(got.manifest, { version: 9 })).toThrow(TypeError);
    expect(() => Object.assign(got.upgrades, { 1: () => ({ options: {} }) })).toThrow(TypeError);
    expect(() => Object.assign(got.versions, { 2: version })).toThrow(TypeError);
    expect(reasons(kpiPage({ format: "euros" }), registry)).toEqual([
      ["/widgets/0/options/format", "not_allowed"],
    ]);
    // Cada lectura da un esquema nuevo: el cambio de arriba no llega al siguiente.
    expect(
      registry.get("kpi-card")?.versions[1]?.options.safeParse({ format: "euros" }).success,
    ).toBe(false);
  });

  it("cambiar las conversiones después de registrar no cambia cómo sube una página", () => {
    const v1 = kpiCard.versions[1];
    if (!v1) throw new Error("kpi-card has version 1");
    const upgrades: Record<number, WidgetUpgrade> = {
      1: (p) => ({ ...p, options: { target: p.options.goal } }),
    };
    const definition: WidgetDefinition = {
      ...kpiCard,
      manifest: { ...kpiCard.manifest, version: 2 },
      versions: {
        1: { ...v1, ...labelled(z.strictObject({ goal: z.number().default(1) })) },
        2: { ...v1, ...labelled(z.strictObject({ target: z.number().default(1) })) },
      },
      upgrades,
    };
    const registry = createWidgetRegistry();
    registry.register(definition, "catalog");
    upgrades[1] = () => {
      throw new Error("cambiada");
    };
    const result = validatePageWidgets(kpiPage({ goal: 3 }), registry);
    expect(result.ok && result.page.widgets[0]?.options).toEqual({ target: 3 });
  });

  it("cada uso del valor por defecto recibe su propia copia", () => {
    const registry = createWidgetRegistry();
    registry.register(
      withOptions(z.strictObject({ tags: z.array(z.string()).max(5).default(["a"]) })),
      "catalog",
    );
    const result = validatePageWidgets(kpiPage({}), registry);
    const widget = result.ok ? result.page.widgets[0] : undefined;
    if (!widget) throw new Error("the page is valid");
    const first = resolveWidgetOptions(registry, widget);
    if (!isTags(first)) throw new Error("the options have tags");
    first.tags.push("b");
    expect(resolveWidgetOptions(registry, widget)).toEqual({ tags: ["a"] });
  });

  it.each([
    [undefined, "sin espacio"],
    ["externo", "un valor que no es de la lista"],
    ["External", "con otra mayúscula"],
  ])("un espacio que no es de la lista no entra (%s): %s", (origin, _what) => {
    // Menor 3 de la segunda revisión: todo lo que no era "external" entraba como del catálogo.
    const registry = createWidgetRegistry();
    const error = thrown(() =>
      registry.register(named("medidor"), origin as unknown as WidgetOrigin),
    );
    expect(isAppError(error) && [error.code, error.details]).toEqual([
      "validation_failed",
      { reason: "unknown_widget_origin", allowed: ["catalog", "external"] },
    ]);
    expect(registry.list()).toEqual([]);
    expect(typeNameProblems("medidor", origin as unknown as WidgetOrigin)).toEqual([
      { path: "/manifest/type", reason: "reserved_type_name", params: { origin: String(origin) } },
    ]);
  });

  it.each([
    ["catalog", "x-acme-medidor", "un nombre de afuera, registrado como del catálogo"],
    ["external", "medidor", "un nombre del catálogo, registrado como de afuera"],
    ["external", "x-medidor", "un nombre de afuera sin autor"],
  ] as const)("el espacio de nombres se respeta (%s, %s): %s", (origin, type, _what) => {
    const error = thrown(() => createWidgetRegistry().register(named(type), origin));
    expect(isAppError(error) && error.details).toEqual({
      reason: "invalid_widget",
      problems: [{ path: "/manifest/type", reason: "reserved_type_name", params: { origin } }],
    });
  });

  it.each([
    ["catalog", "medidor"],
    ["external", "x-acme-medidor"],
  ] as const)("un nombre de su espacio entra (%s, %s)", (origin: WidgetOrigin, type) => {
    const registry = createWidgetRegistry();
    registry.register(named(type), origin);
    expect(registry.list().map((m) => m.type)).toEqual([type]);
  });

  it("un tipo que no cumple el contrato no entra, y dice sus problemas", () => {
    const registry = createWidgetRegistry();
    const error = thrown(() =>
      registry.register({ ...kpiCard, upgrades: { 1: (p) => p } }, "catalog"),
    );
    expect(isAppError(error) && error.code).toBe("validation_failed");
    expect(isAppError(error) && error.details).toEqual({
      reason: "invalid_widget",
      problems: [{ path: "/upgrades/1", reason: "unknown_upgrade", params: {} }],
    });
    expect(registry.list()).toEqual([]);
  });

  it("dos tipos con el mismo nombre no entran", () => {
    const registry = createWidgetRegistry();
    registry.register(kpiCard, "catalog");
    const error = thrown(() => registry.register(named("kpi-card"), "catalog"));
    expect(isAppError(error) && [error.code, error.details.reason]).toEqual([
      "conflict",
      "duplicate_widget_type",
    ]);
  });

  it("pedir un tipo que no está da not_found", () => {
    const error = thrown(() => createWidgetRegistry().require("kpi-card"));
    expect(isAppError(error) && [error.code, error.details.reason]).toEqual([
      "not_found",
      "unknown_widget_type",
    ]);
  });

  it("al llegar al tope, el tipo siguiente no entra y los anotados siguen", () => {
    const registry = createWidgetRegistry();
    for (let i = 0; i < WIDGET_REGISTRY_MAX; i += 1)
      registry.register(named(`tipo-${i}`), "catalog");
    const error = thrown(() => registry.register(named("uno-mas"), "catalog"));
    expect(isAppError(error) && [error.code, error.details.reason]).toEqual([
      "conflict",
      "registry_full",
    ]);
    expect(registry.list()).toHaveLength(WIDGET_REGISTRY_MAX);
    expect(registry.get("tipo-0")).toBeDefined();
  });

  it("lo que declara un tipo sale en datos llanos, con el esquema de opciones en JSON Schema", () => {
    const described = describeWidget(tabs);
    expect(JSON.parse(JSON.stringify(described))).toEqual(described);
    expect(described.areas).toEqual({ kind: "option", option: "tabs", key: "id" });
    expect(described.options).toMatchObject({
      type: "object",
      required: ["tabs"],
      additionalProperties: false,
      properties: { sticky: { type: "boolean", default: false } },
    });
  });
});
