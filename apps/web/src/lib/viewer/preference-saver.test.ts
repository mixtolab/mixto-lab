/** El guardado de la preferencia desde el navegador (ADR 0178): de a una petición y sin perder lo último. */
import { describe, expect, it } from "vitest";
import { createPreferenceSaver, type PreferenceEdit } from "./preference-saver";

/** Un servidor que responde cuando se le dice. */
function manual() {
  const sent: PreferenceEdit[] = [];
  const replies: ((ok: boolean | Error) => void)[] = [];
  const results: boolean[] = [];
  const saver = createPreferenceSaver(
    (edit) => {
      sent.push(edit);
      return new Promise<boolean>((resolve, reject) => {
        replies.push((ok) => (ok instanceof Error ? reject(ok) : resolve(ok)));
      });
    },
    (ok) => results.push(ok),
  );
  /** Responde la petición abierta y deja que siga lo que esperaba. */
  const reply = async (ok: boolean | Error) => {
    replies.shift()?.(ok);
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    await Promise.resolve();
    await Promise.resolve();
  };
  return { saver, sent, results, reply };
}

describe("guardar la preferencia", () => {
  it("va una petición a la vez, y lo elegido mientras tanto se junta con lo último", async () => {
    const { saver, sent, reply } = manual();
    saver.save({ changes: { region: "Sur" }, forget: [] });
    saver.save({ changes: { region: "Este", modo: "a" }, forget: [] });
    saver.save({ changes: {}, forget: ["modo"] });
    saver.save({ changes: { region: "Oeste" }, forget: [] });
    expect(sent).toHaveLength(1);
    await reply(true);
    expect(sent.slice(1)).toEqual([{ changes: { region: "Oeste" }, forget: ["modo"] }]);
  });

  it("elegir después de olvidar vuelve a recordar", async () => {
    const { saver, sent, reply } = manual();
    saver.save({ changes: { a: 1 }, forget: [] });
    saver.save({ changes: {}, forget: ["region", "modo"] });
    saver.save({ changes: { region: "Sur" }, forget: [] });
    await reply(true);
    expect(sent[1]).toEqual({ changes: { region: "Sur" }, forget: ["modo"] });
  });

  it("una que falla se avisa y no traba las siguientes", async () => {
    const { saver, sent, results, reply } = manual();
    saver.save({ changes: { a: 1 }, forget: [] });
    await reply(new Error("sin red"));
    saver.save({ changes: { a: 2 }, forget: [] });
    await reply(true);
    expect([sent.length, results]).toEqual([2, [false, true]]);
  });

  it("sin nada que recordar no pide nada", () => {
    const { saver, sent } = manual();
    saver.save({ changes: {}, forget: [] });
    expect(sent).toEqual([]);
  });
});
