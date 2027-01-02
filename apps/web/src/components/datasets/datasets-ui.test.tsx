/**
 * The pieces of the dataset editor, seen as server HTML in both languages. What is done with them
 * (write, save, publish) is covered by the e2e walkthrough.
 */
import { type DatasetColumn, type DatasetParameter, plainColumn } from "@mixto/core";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InvalidateCache } from "@/components/cache/invalidate-cache";
import type { ComparisonDto, VersionSummaryDto } from "@/lib/dataset-api";
import {
  createDatasetClient,
  type ReadConfirmationAsk,
  readConfirmationAskOf,
} from "@/lib/dataset-client";
import { shownColumns } from "@/lib/dataset-table/table-data";
import { newParameter } from "@/lib/parameter-form";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { CachePolicyForm, StaleWarnings } from "./cache-policy-form";
import { ColumnLook } from "./column-look";
import { ComparisonView } from "./comparison-view";
import { EstimateNotice, ReadConfirmNotice } from "./estimate-notice";
import { ParametersPanel, problemsOfParameter, rangeColumnChoices } from "./parameters-panel";
import { ResultsGrid } from "./results-grid";
import { RunHistory } from "./run-history";
import { CacheInfo, RunFailureList, StaleNotice } from "./run-info";
import { RunParameters } from "./run-parameters";
import { SaveVersionForm } from "./save-version-form";
import { SchemaChangeNotice } from "./schema-change-notice";
import { VersionsPanel } from "./versions-panel";

function render(node: ReactNode, locale: "es" | "en" = "es") {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en} timeZone="Etc/UTC">
      {node}
    </NextIntlClientProvider>,
  );
}

const count = (html: string, needle: string) => html.split(needle).length - 1;

/** The rows of a table with what the dataset says of each column, or without saying anything. */
function Grid(props: {
  columns: ComponentProps<typeof ResultsGrid>["table"]["columns"];
  rows: ComponentProps<typeof ResultsGrid>["table"]["rows"];
  own?: readonly DatasetColumn[];
  selected?: string;
}) {
  return (
    <ResultsGrid
      table={{ columns: props.columns, rows: props.rows }}
      shown={shownColumns(props.columns, props.own ?? [])}
      environment={{ locale: "es", timeZone: "Etc/UTC", currency: "EUR" }}
      selected={props.selected ?? null}
      onSelect={() => undefined}
    />
  );
}

describe("tabla de resultados", () => {
  const columns = [
    { name: "tienda", type: "text" as const },
    { name: "total", type: "decimal" as const },
  ];

  it("con miles de filas solo pinta las que se ven", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => [`T${i}`, `${i}.50`]);
    const html = render(<Grid columns={columns} rows={rows} />);
    expect(count(html, "<tr ")).toBeLessThan(40);
    expect(html).toContain("T0");
    expect(html).not.toContain("T4999");
    expect(html).toContain('aria-rowcount="5001"');
    // The total height is kept with a filler row below.
    expect(html).toMatch(/<tr aria-hidden="true" style="height:\d+px"/);
  });

  it("marca los nulos, alinea los números y dice qué trae cada columna", () => {
    const html = render(<Grid columns={columns} rows={[["Centro", null]]} />);
    expect(html).toContain(">nulo<");
    expect(html).toContain('scope="col"');
    const english = render(<Grid columns={columns} rows={[["Centro", null]]} />, "en");
    expect(english).toContain(">null<");
  });

  it("escribe los valores como la columna dice que se ven, y la elegida queda marcada", () => {
    const own: DatasetColumn[] = [
      {
        ...plainColumn("total", "decimal"),
        label: "Peso",
        format: "number",
        decimals: 1,
        unit: "kg",
      },
    ];
    const html = render(
      <Grid columns={columns} rows={[["Centro", "1234.56"]]} own={own} selected="total" />,
    );
    expect(html).toContain(">Peso<");
    expect(html).toMatch(/1\.?234,6\skg/u);
    expect(count(html, 'aria-pressed="true"')).toBe(1);
  });

  it("no pinta nada fuera de las filas si no hay ninguna", () => {
    const html = render(<Grid columns={columns} rows={[]} />);
    expect(count(html, "<tr ")).toBe(1);
    expect(html).toContain('aria-rowcount="1"');
  });

  it("las columnas van por posición: un nombre repetido o vacío no pierde celdas", () => {
    const repeated = [
      { name: "id", type: "integer" as const },
      { name: "id", type: "integer" as const },
      { name: "", type: "text" as const },
    ];
    const html = render(<Grid columns={repeated} rows={[[1, 2, "x"]]} />);
    expect(count(html, "<th ")).toBe(3);
    // One more in each row, empty: it takes the room that is left.
    expect(count(html, "<td ")).toBe(3 + 2);
    // The one without a name gets one, with which it is chosen; what the source said is its title.
    expect(html).toContain('title=""');
    // With the same name, what is said of one holds for both: they are marked together.
    const both = render(<Grid columns={repeated} rows={[[1, 2, "x"]]} selected="id" />);
    expect(count(both, 'aria-pressed="true"')).toBe(2);
  });

  it("una columna protegida no se muestra como un dato nulo (ADR 0032)", () => {
    // The sensitive column arrives empty and marked to whoever has no permission to see it.
    const withMasked = [
      { name: "tienda", type: "text" as const },
      { name: "documento", type: "text" as const, masked: true as const },
    ];
    const rows = [
      ["Centro", null],
      [null, null],
    ];
    const html = render(<Grid columns={withMasked} rows={rows} />);
    // The header says it, and each cell too: none passes for "nulo".
    expect(count(html, "protegido")).toBe(3);
    // The real null, that of the store of the second row, is still a null.
    expect(count(html, ">nulo<")).toBe(1);
    const english = render(<Grid columns={withMasked} rows={rows} />, "en");
    expect(count(english, "protected")).toBe(3);
    expect(count(english, ">null<")).toBe(1);
  });
});

describe("panel de parámetros", () => {
  const parameters: DatasetParameter[] = [
    { ...newParameter("text", "tienda"), label: "Tienda", required: true },
    newParameter("date_range", "periodo"),
    {
      name: "region",
      label: null,
      required: false,
      type: "choice",
      options: [{ value: "norte", label: "Zona norte" }],
      default: null,
    },
  ];

  it("muestra un bloque por parámetro, con los campos de su tipo", () => {
    const html = render(
      <ParametersPanel
        columns={[]}
        parameters={parameters}
        onChange={() => undefined}
        undeclared={[]}
        problems={[]}
      />,
    );
    expect(count(html, 'id="param-0-name"')).toBe(1);
    expect(html).toContain('id="param-1-maxDays"');
    expect(html).toContain('id="param-2-options"');
    expect(html).toContain("Rango de fechas");
    expect(html).toContain("Agregar parámetro");
  });

  const rangeWith = (column: string | null): DatasetParameter => {
    const fresh = newParameter("date_range", "periodo");
    return fresh.type === "date_range" ? { ...fresh, column } : fresh;
  };

  it("un rango ofrece elegir su columna entre las fechas medidas", () => {
    const columns = [
      plainColumn("fecha_compra", "date"),
      plainColumn("venta", "decimal"),
      plainColumn("momento", "datetime"),
    ];
    const chosen = [rangeWith("fecha_compra")];
    const html = render(
      <ParametersPanel
        columns={columns}
        parameters={chosen}
        onChange={() => undefined}
        undeclared={[]}
        problems={[]}
      />,
    );
    expect(html).toContain('id="param-0-column"');
    expect(html).toContain("Columna con la fecha que filtra el rango");
    expect(html).toContain('<option value="fecha_compra" selected="">fecha_compra</option>');
    expect(html).toContain('<option value="momento">momento</option>');
    expect(html).not.toContain('<option value="venta"');
    // The one no longer in the result stays in the list, and its problem appears on the parameter.
    expect(rangeColumnChoices(columns, "fecha_alta")).toEqual([
      "fecha_compra",
      "momento",
      "fecha_alta",
    ]);
    expect(rangeColumnChoices(columns, null)).toEqual(["fecha_compra", "momento"]);
    const stale = render(
      <ParametersPanel
        columns={columns}
        parameters={[rangeWith("fecha_alta")]}
        onChange={() => undefined}
        undeclared={[]}
        problems={[{ path: "parameters[0].column", problem: "range_column_missing" }]}
      />,
      "en",
    );
    expect(stale).toContain("In periodo, the date column is not in the last result.");
  });

  it("ofrece declarar lo que la consulta usa y no declara", () => {
    const html = render(
      <ParametersPanel
        columns={[]}
        parameters={[]}
        onChange={() => undefined}
        undeclared={["desde"]}
        problems={[]}
      />,
    );
    expect(html).toContain("Declarar desde");
    expect(html).toContain("no tiene parámetros");
  });

  it("dice los problemas de cada parámetro, en el idioma de la pantalla", () => {
    const problems = [{ path: "parameters[0].name", problem: "duplicate_name" }];
    const html = render(
      <ParametersPanel
        columns={[]}
        parameters={parameters}
        onChange={() => undefined}
        undeclared={[]}
        problems={problems}
      />,
      "en",
    );
    expect(html).toContain("The name tienda is repeated.");
  });

  it("cada problema se dice en su parámetro, una sola vez, también los del esquema", () => {
    const many = Array.from({ length: 12 }, (_, i) => newParameter("text", `p${i}`));
    const problems = [
      { path: "parameters[10].name", problem: "duplicate_name" },
      { path: "parameters[1].default.from", problem: "invalid_value" },
      { path: "parameters[1].default.to", problem: "invalid_value" },
      { path: "parameters[2].name", problem: "invalid_name" },
      { path: "parameters[3]", problem: "algo_que_no_se_conoce" },
    ];
    expect(problemsOfParameter(problems, 1)).toEqual(["invalid_value"]);
    expect(problemsOfParameter(problems, 10)).toEqual(["duplicate_name"]);
    expect(problemsOfParameter(problems, 2)).toEqual(["invalid_name"]);
    expect(problemsOfParameter(problems, 3)).toEqual(["invalid_value"]);
    expect(problemsOfParameter(problems, 0)).toEqual([]);
    const html = render(
      <ParametersPanel
        columns={[]}
        parameters={many}
        onChange={() => undefined}
        undeclared={[]}
        problems={problems}
      />,
    );
    // The problem of parameter 10 does not also appear on 1.
    expect(count(html, "está repetido")).toBe(1);
    expect(count(html, "En p1, falta un valor o hay uno que no sirve.")).toBe(1);
    expect(html).toContain("empieza con una letra minúscula");
  });

  it("los valores de ejecución piden un campo por parámetro", () => {
    const html = render(
      <RunParameters parameters={parameters} inputs={{}} onChange={() => undefined} />,
    );
    expect(html).toContain("Tienda (obligatorio)");
    expect(html).toContain('id="run-periodo-from"');
    expect(html).toContain("Zona norte");
    expect(render(<RunParameters parameters={[]} inputs={{}} onChange={() => undefined} />)).toBe(
      "",
    );
  });
});

describe("comparar versiones", () => {
  const empty = {
    parameters: { added: [], removed: [], changed: [], reordered: false },
    columns: { added: [], removed: [], changed: [], adjusted: [], reordered: false },
  };

  it("dos puntas iguales", () => {
    const html = render(
      <ComparisonView
        comparison={{ identical: true, query: { changed: false, lines: null }, ...empty }}
      />,
    );
    expect(html).toContain("Las dos puntas son iguales.");
  });

  it("muestra las líneas, los parámetros y las columnas que cambiaron", () => {
    const comparison: ComparisonDto = {
      identical: false,
      query: {
        changed: true,
        lines: [
          { kind: "same", text: "select total" },
          { kind: "removed", text: "from ventas" },
          { kind: "added", text: "from ventas_dia" },
        ],
      },
      parameters: {
        added: ["hasta"],
        removed: ["viejo"],
        changed: [{ name: "desde", fields: ["default", "validation", "algo_nuevo"] }],
        reordered: true,
      },
      columns: {
        added: [plainColumn("tienda", "text"), plainColumn("tienda", "text")],
        removed: [],
        changed: [{ name: "total", from: "integer", to: "decimal" }],
        adjusted: [{ name: "total", fields: ["label", "role"] }],
        reordered: true,
      },
    };
    const html = render(<ComparisonView comparison={comparison} />);
    expect(html).toContain('data-kind="removed"');
    expect(html).toContain('data-kind="added"');
    expect(html).toContain("from ventas_dia");
    expect(html).toContain("Se agregó hasta");
    expect(html).toContain("Se quitó viejo");
    expect(html).toContain("cambiaron de orden");
    // What changed is said in the screen language, not with the saved key.
    expect(html).toContain("En desde cambió el valor por defecto, los límites y otros datos");
    expect(html).toContain("total pasó de entero a decimal");
    expect(html).toContain("En total cambió la etiqueta y si es dimensión o medida");
    expect(count(html, "Se agregó tienda (texto)")).toBe(2);
    expect(html).not.toContain("validation");
    expect(html).not.toContain("integer");
    const english = render(<ComparisonView comparison={comparison} />, "en");
    expect(english).toContain("In desde, the default value, the limits, and other data changed");
    expect(english).toContain("total went from integer to decimal");
  });

  it("dice cuando lo único que cambió es el orden de las columnas", () => {
    const html = render(
      <ComparisonView
        comparison={{
          identical: false,
          query: { changed: false, lines: null },
          parameters: empty.parameters,
          columns: { ...empty.columns, reordered: true },
        }}
      />,
    );
    expect(html).toContain("Las columnas cambiaron de orden");
  });

  it("una consulta demasiado larga no se muestra línea por línea", () => {
    const html = render(
      <ComparisonView
        comparison={{ identical: false, query: { changed: true, lines: null }, ...empty }}
      />,
    );
    expect(html).toContain("demasiado larga");
  });
});

describe("versiones", () => {
  const version = (n: number, published = false): VersionSummaryDto => ({
    id: `v${n}`,
    number: n,
    note: n === 2 ? "Cambia el total" : null,
    author: { id: "u1", name: "Ana Prueba" },
    createdAt: "2026-11-18T10:00:00.000Z",
    published,
    connectorId: null,
    connectorVersion: null,
  });
  const panel = (publishedId: string | null) => (
    <VersionsPanel
      client={createDatasetClient("ws")}
      datasetId="d1"
      versions={[version(3), version(2, true), version(1)]}
      publishedId={publishedId}
      saveDraftFirst={async () => true}
      onPublish={() => undefined}
      onRestore={() => undefined}
      busy={false}
      readOnly={false}
    />
  );

  it("lista las versiones, marca la publicada y ofrece volver a las más viejas", () => {
    const html = render(panel("v2"));
    expect(html).toContain("Versión 3");
    expect(html).toContain("Cambia el total");
    expect(html).toContain("Ana Prueba");
    expect(count(html, ">Publicada<")).toBe(1);
    // Publishing 3 (newer) and going back to 1 (older); the published one offers nothing.
    expect(count(html, ">Publicar<")).toBe(1);
    expect(count(html, ">Volver a esta versión<")).toBe(1);
    expect(count(html, ">Llevar al borrador<")).toBe(3);
  });

  it("sin versiones lo dice, y sin publicada no ofrece comparar con ella", () => {
    const html = render(
      <VersionsPanel
        client={createDatasetClient("ws")}
        datasetId="d1"
        versions={[]}
        publishedId={null}
        saveDraftFirst={async () => true}
        onPublish={() => undefined}
        onRestore={() => undefined}
        busy={false}
        readOnly={false}
      />,
    );
    expect(html).toContain("Todavía no hay versiones");
    expect(html).not.toContain('value="published"');
  });
});

describe("política de caché", () => {
  it("antes de leerla muestra que está cargando, en los dos idiomas", () => {
    const client = {} as never;
    expect(render(<CachePolicyForm client={client} datasetId="d1" />)).toContain(
      "Leyendo cada cuánto se lee",
    );
    expect(render(<CachePolicyForm client={client} datasetId="d1" />, "en")).toContain(
      "Reading how often it is read",
    );
  });
});

describe("invalidar la caché", () => {
  it("cada alcance dice qué invalida, en los dos idiomas", () => {
    const run = async () => ({ ok: true as const });
    const dataset = render(<InvalidateCache scope="dataset" run={run} />);
    expect(dataset).toContain("Olvidar lo guardado");
    expect(render(<InvalidateCache scope="connection" run={run} />)).toContain(
      "Olvidar lo guardado de esta conexión",
    );
    expect(render(<InvalidateCache scope="all" run={run} />, "en")).toContain(
      "Forget everything kept in the workspace",
    );
  });
});

describe("caché", () => {
  it("sin ejecuciones lo dicen", () => {
    expect(render(<CacheInfo last={null} />)).toContain("Aún no se ejecutó");
  });

  it("muestran de dónde vinieron los datos y cuánto tardó", () => {
    const last = {
      columns: [{ name: "n", type: "integer" as const }],
      rows: [[1], [2]],
      truncated: true,
      origin: "cache" as const,
      ageSeconds: 30,
      durationMs: 8,
    };
    const html = render(<CacheInfo last={last} />);
    expect(html).toContain("La caché");
    expect(html).toContain("30 s<");
    expect(html).toContain("8 ms");
    expect(html).toContain("cortadas en el tope");
    // Without time expiry (manual policy) and with expiry.
    expect(html).toContain("No vence por tiempo");
    const expiring = render(
      <CacheInfo last={{ ...last, expiresAt: "2026-11-18T12:30:00.000Z" }} />,
    );
    expect(expiring).toContain("Vence");
    expect(expiring).not.toContain("No vence por tiempo");
    // From the live source there is no expiry to show.
    expect(
      render(<CacheInfo last={{ ...last, origin: "source", ageSeconds: null }} />),
    ).not.toContain("Vence");
  });
});

describe("un resultado vencido que se entregó igual (ADR 0111)", () => {
  const stale = {
    columns: [{ name: "n", type: "integer" as const }],
    rows: [[1]],
    truncated: false,
    origin: "cache" as const,
    ageSeconds: 90,
    expiresAt: "2026-11-22T11:59:00.000Z",
    durationMs: 3,
    stale: true,
    refresh: "started" as const,
  };

  it("el aviso dice que es un resultado anterior, desde cuándo venció y que se refresca", () => {
    const html = render(<StaleNotice last={stale} />);
    expect(html).toContain('data-testid="stale-notice"');
    expect(html).toContain("Resultado anterior");
    expect(html).toContain("Venció");
    expect(html).toContain("Se está refrescando en segundo plano");
    const english = render(<StaleNotice last={stale} />, "en");
    expect(english).toContain("Previous result");
    expect(english).toContain("It is being refreshed in the background");
  });

  it("dice qué pasó con el refresco: ya había uno, o no se pudo", () => {
    expect(render(<StaleNotice last={{ ...stale, refresh: "pending" }} />)).toContain(
      "Ya se está refrescando",
    );
    expect(render(<StaleNotice last={{ ...stale, refresh: "unavailable" }} />)).toContain(
      "No se pudo refrescar ahora",
    );
    expect(render(<StaleNotice last={{ ...stale, refresh: null }} />)).toContain(
      "No se pudo refrescar ahora",
    );
  });

  it("un resultado que no está vencido no lleva aviso", () => {
    expect(render(<StaleNotice last={null} />)).toBe("");
    expect(render(<StaleNotice last={{ ...stale, stale: false, refresh: null }} />)).toBe("");
    expect(render(<StaleNotice last={{ ...stale, stale: undefined }} />)).toBe("");
  });

  it("la pestaña de caché marca el estado vencido en lugar del vencimiento", () => {
    const html = render(<CacheInfo last={stale} />);
    expect(html).toContain("Vencido");
    expect(html).not.toContain("No vence por tiempo");
    expect(html).toContain("1 min 30 s");
  });

  it("no escribe ningún color: salen del tema", () => {
    expect(render(<StaleNotice last={stale} />)).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
  });
});

describe("los avisos al encender servir y refrescar (ADR 0111)", () => {
  const stale = { seconds: 3600, available: true, applies: true, unconfirmedReads: false };

  it("en una conexión con umbral de aviso dice, en los dos idiomas, que los refrescos no piden confirmar", () => {
    const html = render(<StaleWarnings stale={{ ...stale, unconfirmedReads: true }} on />);
    expect(html).toContain('data-testid="stale-unconfirmed-reads"');
    expect(html).toContain("Los refrescos corren en segundo plano sin pedir esa confirmación");
    const english = render(<StaleWarnings stale={{ ...stale, unconfirmedReads: true }} on />, "en");
    expect(english).toContain(
      "Refreshes run in the background without asking for that confirmation",
    );
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
  });

  it("el aviso aparece solo cuando la conexión tiene umbral y la opción está encendida", () => {
    expect(render(<StaleWarnings stale={stale} on />)).toBe("");
    expect(render(<StaleWarnings stale={stale} on={false} />)).toBe("");
    expect(
      render(<StaleWarnings stale={{ ...stale, unconfirmedReads: true }} on={false} />),
    ).not.toContain("stale-unconfirmed-reads");
  });

  it("los avisos de siempre siguen: la fuente no lo permite, o la política de hoy no vence", () => {
    expect(render(<StaleWarnings stale={{ ...stale, available: false }} on={false} />)).toContain(
      "no puede entregar lo vencido",
    );
    expect(render(<StaleWarnings stale={{ ...stale, applies: false }} on />)).toContain(
      "la opción no hace nada",
    );
  });
});

describe("lo que el motor cuenta de un rechazo", () => {
  const none = {
    template: [],
    parameters: [],
    readOnly: [],
    errorClass: null,
    limit: null,
    sourceMessage: null,
    help: null,
    typedParameters: [],
  };

  it("si la fuente no entendió la consulta, dice con qué tipo viajó cada parámetro y qué declarar", () => {
    const run = {
      ...none,
      errorClass: "syntax",
      sourceMessage: "operator does not exist: text = numeric",
      typedParameters: [
        { parameter: "codigo", type: "decimal" as const },
        { parameter: "dias", type: "integer" as const },
      ],
    };
    const html = render(<RunFailureList run={run} />);
    expect(html).toContain("Mensaje de la fuente: operator does not exist: text = numeric");
    expect(html).toContain("codigo como número con decimales; dias como número entero");
    expect(html).toContain("se declara como texto");
    expect(html).toContain("se declara como número entero o se convierte en la consulta");
    const english = render(<RunFailureList run={run} />, "en");
    expect(english).toContain("codigo as number with decimals; dias as whole number");
    expect(english).toContain("is declared as text");
    // Without typed parameters there is no notice.
    expect(render(<RunFailureList run={{ ...none, sourceMessage: "x" }} />)).not.toContain(
      "con el tipo que se declaró",
    );
  });

  it("muestra las órdenes que trae la ayuda del error de la fuente", () => {
    const help = {
      text: { es: "Usa otra cuenta.", en: "Use another account." },
      code: "create role x;",
    };
    const html = render(<RunFailureList run={{ ...none, errorClass: "permission", help }} />);
    expect(html).toContain("create role x;");
  });

  it("dice la línea y la columna de cada problema del texto, y el parámetro que falla", () => {
    const html = render(
      <RunFailureList
        run={{
          ...none,
          template: [{ problem: "unclosed_block", line: 3, column: 14 }],
          parameters: [{ parameter: "desde", problem: "required" }],
        }}
      />,
    );
    expect(html).toContain("Línea 3, columna 14: un bloque opcional sin cerrar");
    expect(html).toContain("desde: falta el valor");
    const english = render(
      <RunFailureList run={{ ...none, template: [{ problem: "unknown", line: 1, column: 2 }] }} />,
      "en",
    );
    expect(english).toContain("Line 1, column 2: there is a problem");
  });

  it("el filtro de solo lectura, el tope y el mensaje de la fuente", () => {
    const html = render(
      <RunFailureList
        run={{
          ...none,
          readOnly: [{ problem: "write_word", word: "delete" }],
          errorClass: "timeout",
          limit: { kind: "time", max: 60_000 },
          sourceMessage: "canceling statement due to statement timeout",
        }}
      />,
    );
    expect(html).toContain("tiene una palabra que escribe: «delete»");
    expect(html).toContain("El tope es de 60 segundos.");
    expect(html).toContain("Mensaje de la fuente: canceling statement due to statement timeout");
  });

  it("muchos problemas se cuentan en vez de listarse; sin nada que decir no pinta nada", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      problem: "unknown_parameter" as const,
      line: i + 1,
      column: 1,
    }));
    const html = render(<RunFailureList run={{ ...none, template: many }} />);
    expect(count(html, "<li")).toBe(9);
    expect(html).toContain("Y 4 problemas más.");
    expect(render(<RunFailureList run={none} />)).toBe("");
  });
});

describe("publicar", () => {
  const form = (publishedChanged: boolean, locale: "es" | "en" = "es") =>
    render(
      <SaveVersionForm busy={false} publishedChanged={publishedChanged} onSave={() => undefined} />,
      locale,
    );

  it("avisa que publicar reemplaza lo publicado cuando no es la base del borrador", () => {
    expect(form(true)).toContain("Si publicas, lo reemplazas");
    expect(form(true, "en")).toContain("If you publish, you replace it");
  });

  it("no avisa si lo publicado no cambió, y siempre deja guardar sin publicar", () => {
    expect(form(false)).not.toContain("lo reemplazas");
    expect(form(false)).toContain("Guardar como versión, sin publicar");
  });
});

describe("cómo se ve una columna", () => {
  const look = (column: DatasetColumn, locale: "es" | "en" = "es", repeated = false) =>
    render(<ColumnLook column={column} repeated={repeated} onChange={() => undefined} />, locale);
  const amount = { ...plainColumn("aporte", "decimal"), format: "currency" as const, decimals: 2 };

  it("un número ofrece su forma, sus decimales y en qué está, en los dos idiomas", () => {
    const html = look(amount);
    for (const text of ["Moneda", "Decimales", "Porcentaje"]) expect(html).toContain(text);
    expect(look(amount, "en")).toContain("Currency");
    expect(look({ ...amount, format: "number" })).toContain("Unidad");
  });

  it("un texto no ofrece forma de número: se ve como llega", () => {
    const html = look(plainColumn("zona", "text"));
    expect(html).not.toContain("<select");
    expect(html).toContain("tal como llega");
  });

  it("una fecha dice qué representa cada fila, salvo que su nombre se repita", () => {
    expect(look(plainColumn("dia", "date"))).toContain("<select");
    expect(look(plainColumn("dia", "date"), "es", true)).toContain("dia");
  });
});

describe("aviso de cambio de esquema", () => {
  const change = {
    versionNumber: 3,
    detectedAt: "2026-11-18T12:00:00.000Z",
    changes: [
      { kind: "removed" as const, column: "ventas", type: "decimal" as const },
      { kind: "added" as const, column: "ventas_netas", type: "decimal" as const },
      { kind: "retyped" as const, column: "fecha", from: "date" as const, to: "text" as const },
      { kind: "moved" as const, column: "region", from: 0, to: 2 },
    ],
  };

  it("nombra cada columna que cambió", () => {
    const html = render(<SchemaChangeNotice change={change} affected={[]} />);
    expect(html).toContain("versión 3");
    expect(html).toContain("Falta la columna ventas (decimal)");
    expect(html).toContain("Columna nueva: ventas_netas (decimal)");
    expect(html).toContain("La columna fecha pasó de fecha a texto");
    expect(html).toContain("La columna region cambió de lugar: del 1 al 3");
    expect(html).not.toContain("Lo usan");
  });

  it("dice qué lo usa y habla inglés", () => {
    const html = render(
      <SchemaChangeNotice
        change={change}
        affected={[{ kind: "page", id: "p1", name: "Resumen" }]}
      />,
      "en",
    );
    expect(html).toContain("Column ventas (decimal) is missing");
    expect(html).toContain("Used by: Resumen");
  });
});

describe("la estimación antes de ejecutar", () => {
  const close = () => {};
  const done = (value: Parameters<typeof EstimateNotice>[0]["state"], locale: "es" | "en" = "es") =>
    render(<EstimateNotice state={value} onClose={close} />, locale);

  it("una fuente que no sabe estimar lo dice, sin número", () => {
    const html = done({ kind: "done", value: { kind: "unsupported" }, published: false });
    expect(html).toContain("no sabe estimar");
    expect(html.replace(/<[^>]*>/g, " ")).not.toMatch(/\d/);
    expect(
      done({ kind: "done", value: { kind: "unsupported" }, published: false }, "en"),
    ).toContain("cannot estimate");
  });

  it("una fuente que sabe pero no informó lo dice, sin inventar un número", () => {
    const html = done({
      kind: "done",
      value: { kind: "unknown", maxBytesRead: 10 * 1024 ** 3, confirmReadBytes: null },
      published: false,
    });
    expect(html).toContain("no dijo cuánto leería");
    expect(html).not.toContain("Leería unos");
  });

  it("muestra lo que la fuente informó, el tope, y avisa si lo pasa", () => {
    const within = done({
      kind: "done",
      value: {
        kind: "estimated",
        bytesRead: 2 * 1024 ** 3,
        rows: 1200,
        maxBytesRead: 10 * 1024 ** 3,
        overLimit: false,
        confirmReadBytes: null,
        overConfirm: false,
        withheld: false,
      },
      published: true,
    });
    expect(within).toContain("Leería unos");
    expect(within).toContain("1200");
    expect(within).toContain("no se ejecutó la consulta");
    expect(within).toContain("Mixto Lab no conoce lo que cobra");
    expect(within).toContain("caché");
    expect(within).not.toContain("Pasa el tope");
    const over = done({
      kind: "done",
      value: {
        kind: "estimated",
        bytesRead: 20 * 1024 ** 3,
        rows: null,
        maxBytesRead: 10 * 1024 ** 3,
        overLimit: true,
        confirmReadBytes: null,
        overConfirm: false,
        withheld: false,
      },
      published: false,
    });
    expect(over).toContain("Pasa el tope de lectura");
    expect(over).toContain('role="alert"');
    // What the source did not report is not shown.
    expect(over).not.toContain("Filas que calcula");
  });

  it("con un filtro de filas de por medio no muestra un número: dice por qué, en los dos idiomas", () => {
    const withheld = {
      kind: "done",
      published: true,
      value: {
        kind: "estimated",
        bytesRead: null,
        rows: null,
        maxBytesRead: 10 * 1024 ** 3,
        overLimit: false,
        confirmReadBytes: 1024 ** 3,
        overConfirm: true,
        withheld: true,
      },
    } as const;
    const html = done(withheld);
    expect(html).toContain("No se muestra cuánto leería");
    expect(html).not.toContain("Leería unos");
    expect(done(withheld, "en")).toContain("is not shown");
    expect(html).toContain("La conexión pide confirmar desde");
  });

  it("un fallo al estimar dice por qué, y está en los dos idiomas", () => {
    const failed = done({ kind: "failed", error: "source_syntax" });
    expect(failed).toContain("No se pudo estimar");
    expect(failed).toContain("La fuente no entendió la consulta");
    expect(done({ kind: "failed", error: "source_syntax" }, "en")).toContain(
      "could not be estimated",
    );
  });
});

describe("confirmar antes de ejecutar, cuando el motor lo pide", () => {
  const ask = { estimatedBytesRead: 3 * 1024 ** 3, confirmReadBytes: 1024 ** 3, withheld: false };
  const notice = (value: typeof ask | ReadConfirmationAsk, locale: "es" | "en" = "es") =>
    render(<ReadConfirmNotice ask={value} onConfirm={() => {}} onCancel={() => {}} />, locale);

  it("la confirmación dice lo que dijo el motor: el costo y el umbral, con Ejecutar y Cancelar", () => {
    const html = notice(ask);
    expect(html).toContain("confírmala antes de ejecutar");
    expect(html).toContain("Leería unos");
    expect(html).toContain("La conexión pide confirmar desde");
    expect(html).toContain(">Ejecutar<");
    expect(html).toContain(">Cancelar<");
    expect(html).not.toContain(">Cerrar<");
    const en = notice(ask, "en");
    expect(en).toContain(">Run<");
    expect(en).toContain(">Cancel<");
  });

  it("si la fuente no dijo cuánto leería, lo dice, sin inventar un número", () => {
    const html = notice({ ...ask, estimatedBytesRead: null });
    expect(html).toContain("La fuente no dijo cuánto leería");
    expect(html).not.toContain("Leería unos");
    expect(notice({ ...ask, estimatedBytesRead: null }, "en")).toContain("did not say how much");
  });

  it("con un filtro de filas no muestra el número ni dice que la fuente no informó", () => {
    const html = notice({ ...ask, estimatedBytesRead: null, withheld: true });
    expect(html).toContain("No se muestra cuánto leería");
    expect(html).not.toContain("La fuente no dijo cuánto leería");
    expect(html).toContain("La conexión pide confirmar desde");
  });

  it("lee del rechazo del motor lo que hay que confirmar, y de ningún otro rechazo", () => {
    const details = {
      reason: "read_confirmation_required",
      estimatedBytesRead: 5,
      confirmReadBytes: 2,
      withheld: false,
    };
    expect(readConfirmationAskOf(details)).toEqual({
      estimatedBytesRead: 5,
      confirmReadBytes: 2,
      withheld: false,
    });
    expect(readConfirmationAskOf({ ...details, estimatedBytesRead: null })).toMatchObject({
      estimatedBytesRead: null,
    });
    expect(readConfirmationAskOf({ ...details, reason: "cancelled" })).toBeUndefined();
    expect(readConfirmationAskOf({ reason: "read_confirmation_required" })).toBeUndefined();
    expect(readConfirmationAskOf(undefined)).toBeUndefined();
  });

  it("el cliente entrega lo que hay que confirmar, y reenvía lo aceptado tal cual", async () => {
    const sent: unknown[] = [];
    const client = createDatasetClient("espacio", async (_url, init) => {
      const body: unknown = JSON.parse(String(init?.body));
      sent.push(body);
      const accepted =
        typeof body === "object" && body !== null && "confirmRead" in body
          ? body.confirmRead
          : null;
      if (accepted === null) {
        return Response.json(
          {
            error: {
              code: "conflict",
              message: "The query reads enough to need a confirmation",
              details: {
                reason: "read_confirmation_required",
                estimatedBytesRead: 7,
                confirmReadBytes: 3,
                withheld: false,
              },
            },
          },
          { status: 409 },
        );
      }
      return Response.json({
        runId: "r1",
        columns: [],
        rows: [],
        truncated: false,
        truncatedBy: null,
        origin: "source",
        ageSeconds: null,
        expiresAt: null,
        durationMs: 1,
      });
    });
    const request = { datasetId: "d1", source: "published" as const, params: {} };
    const first = await client.run(request);
    expect(first).toMatchObject({
      ok: false,
      reason: "read_confirmation_required",
      confirm: { estimatedBytesRead: 7, confirmReadBytes: 3, withheld: false },
    });
    const second = await client.run({ ...request, confirmRead: { bytesRead: 7 } });
    expect(second.ok).toBe(true);
    expect(sent).toEqual([request, { ...request, confirmRead: { bytesRead: 7 } }]);
  });
});

describe("el historial de ejecuciones", () => {
  it("al abrir dice que carga, ofrece filtrar por estado y no pregunta a la fuente", () => {
    const client = createDatasetClient("espacio", () => {
      throw new Error("no debería pedirse al renderizar en el servidor");
    });
    const html = render(
      <RunHistory client={client} datasetId="d1" currentUserId="u1" refresh={0} />,
    );
    expect(html).toContain("Cargando el historial");
    expect(html).toContain("Filtros del historial");
    expect(html).toContain("Estado");
    // Until the server says it sees everyone's, choosing a person is not offered.
    expect(html).not.toContain("Solo las mías");
    expect(
      render(<RunHistory client={client} datasetId="d1" currentUserId="u1" refresh={0} />, "en"),
    ).toContain("Loading the history");
  });
});
