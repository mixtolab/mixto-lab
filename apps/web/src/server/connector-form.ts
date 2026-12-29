/**
 * From a connector's manifest to the form the person sees, in their language. The only thing it
 * needs to know of a connector is its declaration.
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
      // A multi-line secret can be loaded from a file: without a declared cap, the screen uses the
      // server's so as not to read a file the server is going to reject.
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

/** What the load screen needs from a connector that reads uploaded files. */
export interface UploadForm {
  /** The extensions it accepts, without the dot. */
  extensions: string[];
  /** The fields with which it is said how to read each file, in the person's language. */
  fields: FormField[];
}

/**
 * The load screen of a connector, or `null` if the connector does not read uploaded files. It comes
 * from the manifest just like the connection form: no connector brings its own screen.
 */
export function toUploadForm(manifest: ConnectorManifest, locale: string): UploadForm | null {
  if (manifest.family === "sql" || manifest.resource.upload === undefined) return null;
  return {
    extensions: [...manifest.resource.upload.extensions],
    fields: manifest.resource.fields.map((field) => toFormField(field, locale)),
  };
}

/**
 * Does it define its resources with the `read` options? It is the connector that neither queries in
 * its source (SQL), nor reads what a person uploads (files), nor asks to choose from the catalog:
 * what is read is said by its options, like the route of an API (ADR 0091). One with a catalog
 * needs a resource to be chosen from it, and that screen belongs to another task.
 */
export function readsByOptions(manifest: ConnectorManifest): boolean {
  return (
    manifest.family !== "sql" &&
    manifest.resource.upload === undefined &&
    !manifest.capabilities.includes("catalog")
  );
}

/**
 * The resources screen of a connector, or `null` if the connector does not define its resources
 * with options (`readsByOptions`). It comes from the manifest just like the connection form: no
 * connector brings its own screen (ADR 0091).
 */
export function toResourceForm(
  manifest: ConnectorManifest,
  locale: string,
): { fields: FormField[] } | null {
  if (manifest.family === "sql" || !readsByOptions(manifest)) return null;
  return { fields: manifest.resource.fields.map((field) => toFormField(field, locale)) };
}
