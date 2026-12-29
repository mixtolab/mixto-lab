/**
 * Del manifiesto de un conector al formulario que ve la persona, en su idioma. Lo único que
 * necesita saber de un conector es su declaración.
 */
import {
  type ConnectorField,
  type ConnectorManifest,
  DEFAULT_SECRET_MAX_LENGTH,
  localize,
} from "@mixto/connectors";
import type { FormDefinition, FormField, FormValue } from "@/lib/connector-form";

function toFormField(field: ConnectorField, locale: string): FormField {
  const base: FormField = {
    key: field.key,
    kind: field.kind,
    label: localize(field.label, locale),
    required: field.required,
    advanced: field.advanced === true,
    multiline: false,
    options: [],
  };
  if (field.help) base.help = localize(field.help, locale);
  if (field.visibleWhen) {
    const { equals } = field.visibleWhen;
    base.visibleWhen = {
      field: field.visibleWhen.field,
      equals: (typeof equals === "object" ? [...equals] : [equals]) as FormValue[],
    };
  }
  switch (field.kind) {
    case "text":
      base.multiline = field.multiline === true;
      if (field.example !== undefined) base.example = field.example;
      if (field.maxLength !== undefined) base.maxLength = field.maxLength;
      if (field.default !== undefined) base.default = field.default;
      break;
    case "secret":
      base.multiline = field.multiline === true;
      if (field.maxLength !== undefined) base.maxLength = field.maxLength;
      // Un secreto de varias líneas se puede cargar desde un archivo: sin tope declarado, la
      // pantalla usa el del servidor para no leer un archivo que el servidor va a rechazar.
      else if (base.multiline) base.maxLength = DEFAULT_SECRET_MAX_LENGTH;
      break;
    case "integer":
      if (field.min !== undefined) base.min = field.min;
      if (field.max !== undefined) base.max = field.max;
      if (field.default !== undefined) base.default = field.default;
      break;
    case "boolean":
      if (field.default !== undefined) base.default = field.default;
      break;
    case "select":
      base.options = field.options.map((o) => ({
        value: o.value,
        label: localize(o.label, locale),
        ...(o.unencrypted ? { unencrypted: true as const } : {}),
      }));
      if (field.default !== undefined) base.default = field.default;
      break;
  }
  return base;
}

export function toFormDefinition(manifest: ConnectorManifest, locale: string): FormDefinition {
  return {
    connectorId: manifest.id,
    name: localize(manifest.name, locale),
    ...(manifest.description ? { description: localize(manifest.description, locale) } : {}),
    ...(manifest.icon ? { icon: manifest.icon } : {}),
    fields: manifest.config.fields.map((field) => toFormField(field, locale)),
  };
}

/** Lo que la pantalla de carga necesita de un conector que lee archivos que se suben. */
export interface UploadForm {
  /** Las extensiones que acepta, sin punto. */
  extensions: string[];
  /** Los campos con que se dice cómo leer cada archivo, en el idioma de la persona. */
  fields: FormField[];
}

/**
 * La pantalla de carga de un conector, o `null` si el conector no lee archivos que se suben. Sale
 * del manifiesto igual que el formulario de la conexión: ningún conector trae pantalla propia.
 */
export function toUploadForm(manifest: ConnectorManifest, locale: string): UploadForm | null {
  if (manifest.family === "sql" || manifest.resource.upload === undefined) return null;
  return {
    extensions: [...manifest.resource.upload.extensions],
    fields: manifest.resource.fields.map((field) => toFormField(field, locale)),
  };
}

/**
 * ¿Define sus recursos con las opciones de `read`? Es el conector que ni consulta en su fuente
 * (SQL), ni lee lo que una persona sube (archivos), ni pide elegir del catálogo: lo que se lee lo
 * dicen sus opciones, como la ruta de una API (ADR 0091). Uno con catálogo necesita elegir un
 * recurso de él, y esa pantalla es de otra tarea.
 */
export function readsByOptions(manifest: ConnectorManifest): boolean {
  return (
    manifest.family !== "sql" &&
    manifest.resource.upload === undefined &&
    !manifest.capabilities.includes("catalog")
  );
}

/**
 * La pantalla de recursos de un conector, o `null` si el conector no define sus recursos con
 * opciones (`readsByOptions`). Sale del manifiesto igual que el formulario de la conexión: ningún
 * conector trae pantalla propia (ADR 0091).
 */
export function toResourceForm(
  manifest: ConnectorManifest,
  locale: string,
): { fields: FormField[] } | null {
  if (manifest.family === "sql" || !readsByOptions(manifest)) return null;
  return { fields: manifest.resource.fields.map((field) => toFormField(field, locale)) };
}
