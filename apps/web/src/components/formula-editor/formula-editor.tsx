"use client";

import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completionKeymap,
  completionStatus,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, Facet, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap } from "@codemirror/view";
import { FORMULA_NAMES, type FormulaFunction, type FormulaNaming } from "@mixto/core/formula";
import { Button, Select } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { codeHighlight, codeTheme } from "@/components/code-editor/theme";
import { documentNonce } from "@/lib/csp-nonce";
import {
  callAt,
  type FormulaCheck,
  type FormulaName,
  type FormulaTextProblem,
  problemOf,
  suggestionsAt,
  WRITTEN_FUNCTIONS,
} from "@/lib/formula-editor/assist";
import type messages from "../../../messages/es.json";

/**
 * La clave de la ayuda de una función. Que cada función tenga la suya, en es y en, lo comprueba
 * `assist.test.ts`: aquí solo se dice su tipo.
 */
type HelpId = keyof (typeof messages)["formulaEditor"]["fn"];
const helpOf = (fn: FormulaFunction) => fn.id as HelpId;

const theme = [
  codeTheme("4.5rem", "14rem"),
  EditorView.theme({
    // Es un campo de formulario: lleva el borde de los campos del tema (ADR 0222), no el filo de una tarjeta.
    "&.cm-editor": { borderColor: "var(--mx-input-border)" },
    ".cm-formula-problem": {
      textDecoration: "underline wavy var(--mx-danger)",
      textUnderlineOffset: "3px",
    },
  }),
];

/** Los colores de una fórmula: funciones, nombres, textos y números. */
const formulaLanguage = StreamLanguage.define<null>({
  startState: () => null,
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^"(?:[^"]|"")*"?/)) return "string";
    if (stream.match(/^\[(?:[^\]]|\]\])*\]?/)) return "typeName";
    if (stream.match(/^@[A-Za-z0-9_]*/)) return "propertyName";
    if (stream.match(/^\d+(?:\.\d*)?/)) return "number";
    const word = stream.match(/^\p{L}[\p{L}\p{N}_]*/u);
    if (word && typeof word !== "boolean") {
      return FORMULA_NAMES.has(word[0].toUpperCase()) ? "keyword" : null;
    }
    // Un carácter que no es de nada: se avanza uno.
    stream.match(/^[\s\S]/);
    return null;
  },
});

/** Cómo se busca el problema de un texto: con lo que se puede nombrar y la revisión de quien usa el editor. */
type ProblemRule = (text: string) => FormulaTextProblem | null;
const problemRule = Facet.define<ProblemRule, ProblemRule>({
  combine: (rules) => rules[0] ?? (() => null),
});
const problemMark = Decoration.mark({ class: "cm-formula-problem" });
function problemMarks(state: EditorState): DecorationSet {
  const problem = state.facet(problemRule)(state.doc.toString());
  const end = state.doc.length;
  const from = Math.min(problem?.from ?? 0, end);
  const to = Math.min(problem?.to ?? 0, end);
  return problem && to > from ? Decoration.set([problemMark.range(from, to)]) : Decoration.none;
}
/**
 * El subrayado del problema se calcula en la misma transacción que cambia el texto. Si llegara después,
 * en otra, el navegador ya habría puesto la tecla siguiente según el subrayado de antes, y con el cursor
 * justo en su borde la letra caía en otro lugar (con un nombre de una letra, `[m]` quedaba `[]m]`).
 */
const problemField = StateField.define<DecorationSet>({
  create: problemMarks,
  update(marks, transaction) {
    const sameRule =
      transaction.startState.facet(problemRule) === transaction.state.facet(problemRule);
    return transaction.docChanged || !sameRule ? problemMarks(transaction.state) : marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const NONE: readonly string[] = [];

export interface FormulaEditorProps {
  label: string;
  hint?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  /** Lo que se puede nombrar, escrito como lo escribe la fórmula. */
  names: readonly FormulaName[];
  naming: FormulaNaming;
  /** Lo que se revisa de la fórmula ya leída, con las columnas y medidas de verdad. */
  check?: FormulaCheck | undefined;
  /** El texto de un problema, en el idioma de quien escribe. */
  problemText: (problem: FormulaTextProblem) => string;
  /** Las funciones que no van aquí, como las de comparar en un widget que no se compara. */
  hiddenFunctions?: readonly string[] | undefined;
}

/**
 * El editor de fórmulas (F3 tarea 27): el mismo para una métrica del modelo y para un campo calculado
 * del widget. Sugiere mientras se escribe, marca lo que no se entiende en su lugar y explica la función
 * en la que está el cursor, con su ejemplo. La ayuda de cada función sale de las claves de idioma.
 */
export function FormulaEditor({
  label,
  hint,
  value,
  onChange,
  names,
  naming,
  check,
  problemText,
  hiddenFunctions = NONE,
}: FormulaEditorProps) {
  const t = useTranslations("formulaEditor");
  const labelId = useId();
  const noteId = useId();
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  const [cursor, setCursor] = useState(value.length);
  const [chosen, setChosen] = useState<FormulaFunction | null>(null);

  const offered = useMemo(
    () => WRITTEN_FUNCTIONS.filter((fn) => !hiddenFunctions.includes(fn.id)),
    [hiddenFunctions],
  );
  const ruleSlot = useRef(new Compartment());
  const latest = useRef({ onChange, names, offered, t });
  latest.current = { onChange, names, offered, t };

  const rule = useMemo<ProblemRule>(
    () => (text) => problemOf(text, naming, check),
    [naming, check],
  );
  const problem = useMemo(() => rule(value), [rule, value]);
  const call = callAt(value, cursor);
  // La elegida en la lista manda hasta que se vuelve a escribir o se mueve el cursor.
  const helped = chosen ?? call?.fn ?? null;

  // El editor se crea una vez; lo que cambia después entra por `latest`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: crear el editor solo al montar
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    // El editor agrega sus estilos en una etiqueta propia: lleva el nonce del documento (ADR 0058).
    const nonce = documentNonce();
    const complete = (context: CompletionContext): CompletionResult | null => {
      const text = context.state.doc.toString();
      const found = suggestionsAt(text, context.pos, latest.current.names, context.explicit);
      if (found === null) return null;
      const { t: say, offered: allowed } = latest.current;
      const options: Completion[] = [
        ...found.functions
          .filter((fn) => allowed.includes(fn))
          .map((fn) => ({
            label: fn.text,
            detail: say("kind.function"),
            info: say(`fn.${helpOf(fn)}.use`),
            apply: `${fn.text}(`,
            type: "function",
          })),
        ...found.names.map((one) => ({
          label: one.label,
          detail: say(`kind.${one.kind}`),
          info: one.insert,
          apply: one.insert,
          type: "variable",
        })),
      ];
      return options.length === 0
        ? null
        : { from: found.from, to: found.to, options, filter: false };
    };
    const state = EditorState.create({
      doc: value,
      extensions: [
        ...(nonce ? [EditorView.cspNonce.of(nonce)] : []),
        history(),
        bracketMatching(),
        closeBrackets(),
        formulaLanguage,
        syntaxHighlighting(codeHighlight),
        ruleSlot.current.of(problemRule.of(rule)),
        problemField,
        autocompletion({ icons: false, override: [complete] }),
        theme,
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          role: "textbox",
          "aria-labelledby": labelId,
          "aria-describedby": noteId,
          "aria-multiline": "true",
          spellcheck: "false",
        }),
        keymap.of([
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) latest.current.onChange(update.state.doc.toString());
          if (update.docChanged || update.selectionSet) {
            setCursor(update.state.selection.main.head);
            setChosen(null);
          }
        }),
      ],
    });
    const created = new EditorView({ state, parent });
    view.current = created;
    // Con las sugerencias abiertas, Escape las cierra y nada más. Un diálogo que contiene al editor
    // escucha Escape en la captura del documento, antes que el editor, y se cerraría con lo escrito:
    // por eso se atiende en la captura de la ventana, que va primero.
    const closeSuggestions = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !created.hasFocus) return;
      if (completionStatus(created.state) === null) return;
      event.preventDefault();
      event.stopPropagation();
      closeCompletion(created);
    };
    window.addEventListener("keydown", closeSuggestions, { capture: true });
    return () => {
      window.removeEventListener("keydown", closeSuggestions, { capture: true });
      created.destroy();
      view.current = null;
    };
  }, []);

  // Un texto que llega de fuera reemplaza al del editor.
  useEffect(() => {
    const current = view.current;
    if (!current || current.state.doc.toString() === value) return;
    current.dispatch({ changes: { from: 0, to: current.state.doc.length, insert: value } });
  }, [value]);

  // Cambia cómo se revisa (llegó la revisión del servidor, por ejemplo): el subrayado se vuelve a calcular.
  useEffect(() => {
    const current = view.current;
    if (!current || current.state.facet(problemRule) === rule) return;
    current.dispatch({ effects: ruleSlot.current.reconfigure(problemRule.of(rule)) });
  }, [rule]);

  /** Pone un texto donde está el cursor, o en lugar de lo seleccionado. */
  const insert = (text: string) => {
    const current = view.current;
    if (!current) return;
    const { from, to } = current.state.selection.main;
    current.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length },
    });
    current.focus();
  };

  const families = [...new Set(offered.map((fn) => fn.family))];
  /** Las partes de una función, como las nombra su ayuda: lo que va entre sus paréntesis. */
  const parts = (fn: FormulaFunction) => {
    const written = t(`fn.${helpOf(fn)}.signature`);
    const inside = written.slice(written.indexOf("(") + 1, written.lastIndexOf(")"));
    return inside === "" ? [] : inside.split(", ");
  };
  /** Cuánto del texto ocupa el problema: si es todo o nada, no se dice dónde. */
  const width = problem === null ? 0 : problem.to - problem.from;
  const shownProblem =
    problem === null
      ? null
      : width > 0 && width < value.length
        ? t("problemAt", {
            text: value.slice(problem.from, problem.to),
            problem: problemText(problem),
          })
        : t("problemAll", { problem: problemText(problem) });
  const now =
    helped && call ? parts(helped)[Math.min(call.argument, parts(helped).length - 1)] : undefined;

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <span id={labelId} className="text-body font-emphasis">
        {label}
      </span>
      <div ref={host} />
      <div id={noteId} aria-live="polite" className="text-caption">
        {/* Como un campo del formulario: el problema o, si no hay, la ayuda. Que se entiende y cómo se
            maneja con el teclado lo oye quien usa un lector de pantalla; a la vista basta el subrayado. */}
        {shownProblem !== null ? (
          <p className="text-danger">{shownProblem}</p>
        ) : hint ? (
          <p className="text-muted-foreground">{hint}</p>
        ) : null}
        {shownProblem === null && value.trim() !== "" ? (
          <p className="sr-only">{t("fine")}</p>
        ) : null}
        <p className="sr-only">{t("keyboard")}</p>
      </div>

      {helped ? (
        <div className="rounded-theme border bg-muted p-3 text-caption">
          <p className="font-mono">
            <span className="font-emphasis">{helped.text}</span>(
            {parts(helped).map((part, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: las partes se repiten y no cambian de lugar
              <span key={at}>
                {at > 0 ? ", " : ""}
                {part === now ? <strong>{part}</strong> : part}
              </span>
            ))}
            )
          </p>
          <p>{t(`fn.${helpOf(helped)}.use`)}</p>
          {parts(helped).length === 0 ? <p>{t("noArguments")}</p> : null}
          {now ? <p>{t("now", { part: now })}</p> : null}
          <p className="text-muted-foreground">
            {t.rich("example", {
              example: t(`fn.${helpOf(helped)}.example`),
              code: (chunks) => <code className="font-mono">{chunks}</code>,
            })}
          </p>
          {chosen === null ? null : (
            <div className="mt-2">
              <Button variant="secondary" onClick={() => insert(`${helped.text}(`)}>
                {t("insert")}
              </Button>
            </div>
          )}
        </div>
      ) : null}

      <details className="text-caption">
        <summary className="cursor-pointer">{t("functionsLabel")}</summary>
        <p className="text-muted-foreground">{t("functionsHint")}</p>
        {families.map((family) => (
          <div key={family} className="mt-2">
            <p className="font-emphasis">{t(`families.${family}`)}</p>
            <div className="flex flex-wrap gap-1">
              {offered
                .filter((fn) => fn.family === family)
                .map((fn) => (
                  <button
                    key={fn.id}
                    type="button"
                    aria-pressed={chosen === fn}
                    className="rounded-theme border px-1.5 py-0.5 font-mono hover:bg-accent aria-pressed:bg-accent"
                    onClick={() => setChosen(fn)}
                  >
                    {fn.text}
                  </button>
                ))}
            </div>
          </div>
        ))}
      </details>

      {names.length === 0 ? null : (
        <Select
          label={t("insertLabel")}
          value=""
          onChange={(e) => {
            if (e.target.value !== "") insert(e.target.value);
          }}
        >
          <option value="">{t("insertChoose")}</option>
          {names.map((one) => (
            <option key={one.insert} value={one.insert}>
              {one.label} · {t(`kind.${one.kind}`)}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}
