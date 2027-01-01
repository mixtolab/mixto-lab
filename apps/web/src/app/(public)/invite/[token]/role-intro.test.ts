import { BUILT_IN_ROLE_KEYS } from "@mixto/core";
import { describe, expect, it } from "vitest";
import en from "../../../../../messages/en.json";
import es from "../../../../../messages/es.json";

/** A role without its words comes out on the screen as its key: «page_editor». */
describe.each([
  ["es", es],
  ["en", en],
])("the built-in roles in %s", (_, messages) => {
  it.each(BUILT_IN_ROLE_KEYS)("%s has its name and what whoever is invited can do", (role) => {
    expect(messages.roles).toHaveProperty(role);
    expect(messages.invite.as).toHaveProperty(role);
  });
});
