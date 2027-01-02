/**
 * The help on the encryption of a connection names what is on the screen: the option, its choices and
 * the fold they are in. If one of them changes its name, whoever follows the help would not find it.
 */
import {
  ENCRYPTION_REQUIRED_HELP,
  NOT_ENCRYPTED_HELP,
  UNVERIFIED_CERTIFICATE_HELP,
} from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { getConnectorRegistry } from "./connectors";

const HELPS = [
  ["disable", NOT_ENCRYPTED_HELP],
  ["verify-full", ENCRYPTION_REQUIRED_HELP],
  ["require", UNVERIFIED_CERTIFICATE_HELP],
] as const;

const encrypting = [...getConnectorRegistry().list()].flatMap(({ id, config }) => {
  const field = config.fields.find((one) => one.key === "sslMode");
  return field?.kind === "select" ? [[id, field] as const] : [];
});

describe("the help on the encryption of a connection", () => {
  it("is of every database that lets it be chosen", () => {
    expect(encrypting.map(([id]) => id).sort()).toEqual([
      "mariadb",
      "mongodb",
      "mysql",
      "postgres",
      "sqlserver",
    ]);
  });

  it.each(encrypting)("calls the option and its choices as the form of %s", (_id, field) => {
    expect(field.advanced).toBe(true);
    for (const [value, { text }] of HELPS) {
      const choice = field.options.find((option) => option.value === value);
      expect(text.en).toContain(`«${en.connections.form.advanced}»`);
      expect(text.es).toContain(`«${es.connections.form.advanced}»`);
      expect(text.en).toContain(`«${field.label.en}»`);
      expect(text.es).toContain(`«${field.label.es}»`);
      expect(text.en).toContain(`«${choice?.label.en}»`);
      expect(text.es).toContain(`«${choice?.label.es}»`);
    }
  });
});
