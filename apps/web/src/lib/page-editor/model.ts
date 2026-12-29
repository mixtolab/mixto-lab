/**
 * Lo que el editor de páginas recibe del servidor (tarea 21 de F2, ADR 0236): los tipos de widget
 * instalados, y los datasets y modelos publicados que la persona puede usar. Datos llanos: cruzan al
 * navegador.
 */
import type { DatasetColumnType, PageFieldRole, PageVariableType } from "@mixto/core";
import type { AskedOption } from "@mixto/widgets";

export interface LocalizedName {
  readonly es: string;
  readonly en: string;
}

export interface EditorSlot {
  readonly name: string;
  readonly label: LocalizedName;
  readonly min: number;
  readonly max: number;
  readonly roles: readonly PageFieldRole[];
  readonly types: readonly DatasetColumnType[];
}

export interface EditorBox {
  readonly w: number;
  readonly h: number;
}

/** Una forma adicional con un eje de fechas y valores: lo que dibuja una minitendencia. */
export interface EditorTrend {
  /** El nombre de la forma en `data.extra`. */
  readonly extra: string;
  /** Su ranura del eje de fechas y la de los valores. */
  readonly axis: string;
  readonly values: string;
  /** La ranura principal cuyas medidas se siguen en el tiempo, y cuántas caben en la otra. */
  readonly source: string;
  readonly max: number;
}

/** Una forma adicional de solo medidas: el total que se muestra bajo sus columnas. */
export interface EditorTotals {
  readonly extra: string;
  readonly values: string;
  /** La ranura principal cuyas medidas se totalizan, y cuántas caben. */
  readonly source: string;
  readonly max: number;
}

/** Una opción que el tipo pide preguntar al agregarlo, con los nombres que él le da (ADR 0264). */
export type EditorAsked = AskedOption & {
  readonly label: LocalizedName;
  /** El nombre de cada valor de una lista cerrada; vacío en un sí o no. */
  readonly valueLabels: Readonly<Record<string, LocalizedName>>;
};

/** Un tipo de widget instalado, con lo que hace falta para agregarlo a una página. */
export interface EditorWidgetType {
  readonly type: string;
  readonly version: number;
  readonly name: LocalizedName;
  readonly description: LocalizedName;
  readonly category: string;
  /** The fixed areas of a container, where other widgets go; `null` for what is not one. */
  readonly areas?: readonly string[] | null;
  /** `null`: el tipo no lleva datos. */
  readonly data: {
    readonly required: boolean;
    readonly slots: readonly EditorSlot[];
    /** Puede preguntarle a un modelo: pide métricas y le basta un resultado (ADR 0246). */
    readonly model: boolean;
    /** Sabe mostrar la comparación con otro período (ADR 0264). */
    readonly compare: boolean;
    /** La forma adicional que dibuja cómo viene una medida en el tiempo, si la tiene. */
    readonly trend: EditorTrend | null;
    /** La forma adicional con el total de las medidas, si la tiene. */
    readonly totals: EditorTotals | null;
    /** Lo que se pregunta al elegir una comparación y al elegir una minitendencia. */
    readonly asked: {
      readonly compare: readonly EditorAsked[];
      readonly trend: readonly EditorAsked[];
    };
  } | null;
  readonly sizes: Readonly<Record<"phone" | "tablet" | "desktop", EditorBox>>;
  /** Lo más chico que se puede dibujar en cada disposición. */
  readonly minSizes: Readonly<Record<"phone" | "tablet" | "desktop", EditorBox>>;
  /** Los tipos de variable que un control escribe al elegir; vacío para lo demás. */
  readonly writes: readonly PageVariableType[];
  /** El esquema JSON de sus opciones: para autocompletar y para sus valores de partida. */
  readonly optionSchema: unknown;
}

export interface EditorParameter {
  readonly name: string;
  readonly type: "text" | "number" | "boolean" | "date" | "date_range" | "list" | "choice";
  readonly itemType: "text" | "number" | null;
  /** Sin valor por defecto: la página tiene que entregarlo. */
  readonly needsValue: boolean;
  /** El dataset trae un valor para cuando la página no dice otro. */
  readonly hasDefault: boolean;
  readonly label: string | null;
  /** Las opciones de un parámetro de opciones; vacío para los demás. */
  readonly choices: readonly { readonly value: string; readonly label: string | null }[];
}

export interface EditorDataset {
  readonly id: string;
  readonly name: string;
  readonly columns: readonly {
    readonly name: string;
    readonly type: DatasetColumnType;
    readonly label: string | null;
  }[];
  readonly parameters: readonly EditorParameter[];
}

export interface EditorModelLevel {
  readonly name: string;
  /** `null`: uno de los de siempre (día, mes), que se nombra en el idioma de la persona. */
  readonly label: string | null;
  readonly type: DatasetColumnType;
}

/** Una métrica o un corte de un modelo publicado. */
export interface EditorModelField {
  readonly name: string;
  readonly label: string;
  readonly description: string | null;
  readonly role: "measure" | "dimension";
  readonly type: DatasetColumnType;
  /** Cada cuánto se puede cortar; vacío si no es una fecha. */
  readonly levels: readonly EditorModelLevel[];
  /** La fecha común: siempre se corta por un nivel. */
  readonly levelRequired: boolean;
  /** Un monto en la moneda de cada fila: se puede pedir convertido. */
  readonly money: boolean;
}

export interface EditorModel {
  readonly id: string;
  readonly name: string;
  readonly fields: readonly EditorModelField[];
  /** En qué monedas se pueden pedir los montos; vacío si el modelo no trae tasas. */
  readonly currencies: readonly string[];
}

/** Un documento de página como objeto llano: puede no ser válido todavía. */
export type DocumentObject = Record<string, unknown>;
