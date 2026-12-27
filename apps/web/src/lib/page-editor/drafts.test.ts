import { describe, expect, it } from "vitest";
import {
  type DraftStorage,
  newDraftId,
  readDrafts,
  removeDraft,
  removeSavedDrafts,
  writeDraft,
} from "./drafts";

function memory(broken = false): DraftStorage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      if (broken) throw new Error("QuotaExceededError");
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe("borradores del editor en el navegador", () => {
  const draft = (id: string, text: string, at: number, base = 1) => ({ id, base, text, at });

  it("cada editor tiene el suyo, del último escrito al primero", () => {
    const storage = memory();
    writeDraft(storage, "ana", "p1", draft("a", "uno", 1));
    writeDraft(storage, "ana", "p1", draft("b", "dos", 2));
    writeDraft(storage, "ana", "p1", draft("a", "uno bis", 3, 2));
    expect(readDrafts(storage, "ana", "p1")).toEqual([
      draft("a", "uno bis", 3, 2),
      draft("b", "dos", 2),
    ]);
    removeDraft(storage, "ana", "p1", "a");
    expect(readDrafts(storage, "ana", "p1")).toEqual([draft("b", "dos", 2)]);
  });

  it("al guardar solo se borra lo que dice lo mismo que lo guardado", () => {
    const storage = memory();
    writeDraft(storage, "ana", "p1", draft("a", '{"a": 1}', 1));
    writeDraft(storage, "ana", "p1", draft("b", '{"a": 2}', 2));
    removeSavedDrafts(storage, "ana", "p1", '{ "a": 1 }');
    expect(readDrafts(storage, "ana", "p1").map((d) => d.id)).toEqual(["b"]);
  });

  it("no lee lo que no tiene su forma", () => {
    const storage = memory();
    storage.setItem("mixto.page-draft:ana:p1:x", "suelto");
    storage.setItem("mixto.page-draft:ana:p1:y", '{"schemaVersion":9,"base":1,"text":"","at":1}');
    expect(readDrafts(storage, "ana", "p1")).toEqual([]);
  });

  it("los identificadores no se repiten", () => {
    expect(new Set(Array.from({ length: 100 }, newDraftId)).size).toBe(100);
  });

  it("no se ven los de otra persona ni los de otra página", () => {
    const storage = memory();
    writeDraft(storage, "ana", "p1", draft("a", "de ana", 1));
    expect(readDrafts(storage, "eli", "p1")).toEqual([]);
    expect(readDrafts(storage, "ana", "p2")).toEqual([]);
  });

  it("si el navegador no deja escribir o leer, no rompe nada", () => {
    const storage = memory(true);
    expect(writeDraft(storage, "ana", "p1", draft("a", "x", 1))).toBe(false);
    const blocked: DraftStorage = {
      ...storage,
      get length(): number {
        throw new Error("SecurityError");
      },
    };
    expect(readDrafts(blocked, "ana", "p1")).toEqual([]);
  });
});
