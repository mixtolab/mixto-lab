/**
 * Las opciones con que nace un widget: solo las que su tipo exige sin valor por defecto (una
 * pestaña, un bloque de texto). Salen del esquema de opciones del tipo, sin nombrar ninguno; los
 * textos que hagan falta usan `text`, en el idioma de quien lo agrega.
 */
import { isRecord } from "./document";

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function starterOptions(schema: unknown, text: string): Record<string, unknown> {
  const root = record(schema);
  const sample = (node: unknown, index: number, depth: number): unknown => {
    const s = record(node);
    if (depth > 12) return null;
    if (typeof s.$ref === "string") {
      const name = s.$ref.replace(/^#\/(\$defs|definitions)\//, "");
      return sample(record(root.$defs ?? root.definitions)[name], index, depth + 1);
    }
    if ("default" in s) return s.default;
    if ("const" in s) return s.const;
    if (Array.isArray(s.enum)) return s.enum[0];
    const options = [...list(s.anyOf), ...list(s.oneOf)];
    if (options.length > 0) return sample(options[0], index, depth + 1);
    if (s.type === "object" || s.properties) return object(s, index, depth);
    if (s.type === "array") {
      const count = typeof s.minItems === "number" ? s.minItems : 0;
      return Array.from({ length: count }, (_, i) => sample(s.items, i, depth + 1));
    }
    if (s.type === "string") {
      // Con forma fija es un identificador; sin ella, un texto que se ve.
      return s.pattern ? `item_${index + 1}` : text.slice(0, 200) || "—";
    }
    if (s.type === "number" || s.type === "integer") {
      return typeof s.minimum === "number" ? s.minimum : 0;
    }
    if (s.type === "boolean") return false;
    return null;
  };
  const object = (node: Record<string, unknown>, index: number, depth: number) => {
    const properties = record(node.properties);
    return Object.fromEntries(
      list(node.required).map((key) => [
        String(key),
        sample(properties[String(key)], index, depth + 1),
      ]),
    );
  };
  return object(root, 0, 0);
}
