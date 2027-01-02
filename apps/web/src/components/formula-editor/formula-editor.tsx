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
import {
  Decoration,
  type DecorationSet,
  EditorView,
  placeholder as emptyText,
  keymap,
} from "@codemirror/view";
import { FORMULA_NAMES, type FormulaFunction } from "@mixto/core/formula";
import { Button, Select } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { type Ref, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from "react";
import { codeHighlight, codeTheme } from "@/components/code-editor/theme";
import { documentNonce } from "@/lib/csp-nonce";
import {
  asksAt,
  callAt,
  type FormulaCheck,
  type FormulaName,
  type FormulaReading,
  type FormulaTextProblem,
  placementOf,
  problemOf,
  type Stretch,
  suggestionsAt,
  WRITTEN_FUNCTIONS,
  writtenAs,
} from "@/lib/formula-editor/assist";
import type messages from "../../../messages/es.json";

/**
 * The key of the help of a function. That each function has its own, in es and en, is checked by
 * `assist.test.ts`: here only its type is said.
 */
type HelpId = keyof (typeof messages)["formulaEditor"]["fn"];
const helpOf = (fn: FormulaFunction) => fn.id as HelpId;

const theme = [
  codeTheme("4.5rem", "14rem"),
  EditorView.theme({
    // It is a form field: it carries the border of the theme fields (ADR 0222), not the edge of a card.
    "&.cm-editor": { borderColor: "var(--mx-input-border)" },
    ".cm-formula-problem": {
      textDecoration: "underline wavy var(--mx-danger)",
      textUnderlineOffset: "3px",
    },
  }),
];

/** The colors of a formula: functions, names, texts and numbers. */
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
    // A character that is nothing: it advances one.
    stream.match(/^[\s\S]/);
    return null;
  },
});

/**
 * How the problem of a text is looked for: with what can be named and the check of whoever uses the editor.
 */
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
 * The underline of the problem is calculated in the same transaction that changes the text. If it
 * arrived later, in another, the browser would already have put the next key according to the previous
 * underline, and with the cursor right on its edge the letter fell elsewhere (with a one-letter name,
 * `[m]` was left as `[]m]`).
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

/** In a line of the page: as high as the controls beside it, and it grows if the formula takes more lines. */
const lineTheme = [
  EditorView.theme({
    "&.cm-editor": { borderColor: "var(--mx-input-border)", backgroundColor: "var(--mx-surface)" },
    "&.cm-editor:not(.cm-suggesting):has(.cm-formula-problem)": { borderColor: "var(--mx-danger)" },
    ".cm-scroller": { lineHeight: "1.125rem" },
    ".cm-content": { padding: "var(--line-gap) 0" },
    ".cm-line": { padding: "0 0.625rem 0 1.625rem" },
    "&:not(.cm-suggesting) .cm-formula-problem": {
      textDecoration: "underline wavy var(--mx-danger)",
      textUnderlineOffset: "3px",
    },
  }),
  codeTheme("0", "7rem"),
];
/** A formula in a line has no others: what is pasted with them is joined. */
const oneLine = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.docChanged || transaction.newDoc.lines === 1) return transaction;
  const text = transaction.newDoc.toString();
  const { anchor } = transaction.newSelection.main;
  return {
    changes: {
      from: 0,
      to: transaction.startState.doc.length,
      insert: text.replace(/\n/g, " "),
    },
    selection: { anchor: Math.min(anchor, text.length) },
  };
});

const NONE: readonly string[] = [];

export interface FormulaEditorProps {
  label: string;
  hint?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  /** What can be named, written as the formula writes it. */
  names: readonly FormulaName[];
  naming: FormulaReading;
  /** What is checked of the already read formula, with the real columns and measures. */
  check?: FormulaCheck | undefined;
  /** The text of a problem, in the language of whoever writes. */
  problemText: (problem: FormulaTextProblem) => string;
  /**
   * The functions that do not go here, like the comparing ones in a widget that does not compare.
   */
  hiddenFunctions?: readonly string[] | undefined;
  /**
   * What can be named is touched beside it: it takes only the room of the text, which says this
   * while it is empty, and one line under it.
   */
  placeholder?: string | undefined;
  /**
   * It is a line of the page, and what is said of it, its problem too, goes in the element with this id:
   * it carries nothing else with it.
   */
  saidIn?: string | undefined;
  /** Names are being offered for what is written, or not any more: until then it is half a word, and not a wrong one. */
  onSuggesting?: ((isOpen: boolean) => void) | undefined;
  handle?: Ref<FormulaHandle> | undefined;
}

/** What whoever has the names beside the editor does in it. */
export interface FormulaHandle {
  /** Writes it where one is, as what is asked for there. */
  readonly put: (name: FormulaName) => void;
  /** Starts with that text. Each stretch is an example: what is touched next takes its place. */
  readonly start: (text: string, stretches: readonly Stretch[]) => void;
  /** Whoever goes on with the keyboard gets to it. */
  readonly focus: () => void;
}

/** With a finger, taking the focus would bring up the keyboard over what is being touched. */
const TOUCHES = "(pointer: coarse)";

/**
 * The formula editor (F3 task 27): the same for a model metric and for a calculated field of the
 * widget. It suggests while typing, marks what is not understood in its place and explains the function
 * the cursor is in, with its example. The help of each function comes from the language keys.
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
  placeholder,
  saidIn,
  onSuggesting,
  handle,
}: FormulaEditorProps) {
  const t = useTranslations("formulaEditor");
  const labelId = useId();
  const noteId = useId();
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  const [cursor, setCursor] = useState(value.length);
  const [chosen, setChosen] = useState<FormulaFunction | null>(null);
  /** The last name that was touched, while nothing else is done. */
  const touched = useRef<Stretch | null>(null);
  /** The examples that are still to be changed. */
  const examples = useRef<readonly Stretch[]>([]);

  const offered = useMemo(
    () => WRITTEN_FUNCTIONS.filter((fn) => !hiddenFunctions.includes(fn.id)),
    [hiddenFunctions],
  );
  const ruleSlot = useRef(new Compartment());
  const latest = useRef({ onChange, onSuggesting, names, offered, t });
  latest.current = { onChange, onSuggesting, names, offered, t };

  const rule = useMemo<ProblemRule>(
    () => (text) => problemOf(text, naming, check),
    [naming, check],
  );
  const problem = useMemo(() => rule(value), [rule, value]);
  const call = callAt(value, cursor);
  // The one chosen in the list rules until one types again or moves the cursor.
  const helped = chosen ?? call?.fn ?? null;

  // The editor is created once; what changes afterwards comes in through `latest`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: create the editor only on mount
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    // The editor adds its styles in a tag of its own: it carries the document nonce (ADR 0058).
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
        ...found.names.map((one) => {
          const written = writtenAs(one, asksAt(text, found.from));
          return {
            label: one.label,
            detail: say(`kind.${one.kind}`),
            info: written,
            apply: written,
            type: "variable",
          };
        }),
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
        ...(placeholder === undefined ? [] : [emptyText(placeholder)]),
        autocompletion({ icons: false, override: [complete] }),
        saidIn === undefined ? theme : [lineTheme, oneLine],
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          role: "textbox",
          "aria-labelledby": labelId,
          "aria-describedby": saidIn === undefined ? noteId : `${saidIn} ${noteId}`,
          "aria-multiline": String(saidIn === undefined),
          spellcheck: "false",
        }),
        keymap.of([
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        EditorView.editorAttributes.of((current) =>
          completionStatus(current.state) === null ? null : { class: "cm-suggesting" },
        ),
        EditorView.updateListener.of((update) => {
          const isOpen = completionStatus(update.state) !== null;
          if (isOpen !== (completionStatus(update.startState) !== null)) {
            latest.current.onSuggesting?.(isOpen);
          }
          if (update.docChanged) latest.current.onChange(update.state.doc.toString());
          if (update.docChanged || update.selectionSet) {
            setCursor(update.state.selection.main.head);
            setChosen(null);
            touched.current = null;
            if (update.docChanged) examples.current = [];
          }
        }),
      ],
    });
    const created = new EditorView({ state, parent });
    view.current = created;
    // With the suggestions open, Escape closes them and nothing else. A dialog that contains the
    // editor listens for Escape in the document capture, before the editor, and would close with
    // what was written: that is why it is handled in the window capture, which goes first.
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

  // A text that arrives from outside replaces that of the editor.
  useEffect(() => {
    const current = view.current;
    if (!current || current.state.doc.toString() === value) return;
    current.dispatch({ changes: { from: 0, to: current.state.doc.length, insert: value } });
  }, [value]);

  // How it is checked changes (the server check arrived, for example): the underline is calculated again.
  useEffect(() => {
    const current = view.current;
    if (!current || current.state.facet(problemRule) === rule) return;
    current.dispatch({ effects: ruleSlot.current.reconfigure(problemRule.of(rule)) });
  }, [rule]);

  /** Puts a text where the cursor is, or in place of what is selected. */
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

  const settle = (current: EditorView) => {
    if (!window.matchMedia(TOUCHES).matches) current.focus();
  };
  useImperativeHandle(handle, () => ({
    focus: () => view.current?.focus(),
    put: (name) => {
      const current = view.current;
      if (!current) return;
      const { from, to } = current.state.selection.main;
      const placement = placementOf(
        current.state.doc.toString(),
        [from, to],
        name,
        touched.current,
      );
      const end = placement.from + placement.insert.length;
      const grown = end - placement.to;
      const rest = examples.current.flatMap(([start, stop]): Stretch[] =>
        start < placement.to ? [] : [[start + grown, stop + grown]],
      );
      const [next, ...later] = rest;
      current.dispatch({
        changes: placement,
        selection: next ? { anchor: next[0], head: next[1] } : { anchor: end },
        scrollIntoView: true,
      });
      touched.current = next ? null : [placement.from, end];
      examples.current = next ? [next, ...later] : [];
      settle(current);
    },
    start: (text, stretches) => {
      const current = view.current;
      if (!current) return;
      const [first] = stretches;
      current.dispatch({
        changes: { from: 0, to: current.state.doc.length, insert: text },
        selection: first ? { anchor: first[0], head: first[1] } : { anchor: text.length },
      });
      examples.current = stretches;
      settle(current);
    },
  }));

  const families = [...new Set(offered.map((fn) => fn.family))];
  /** The parts of a function, as its help names them: what goes between its parentheses. */
  const parts = (fn: FormulaFunction) => {
    const written = t(`fn.${helpOf(fn)}.signature`);
    const inside = written.slice(written.indexOf("(") + 1, written.lastIndexOf(")"));
    return inside === "" ? [] : inside.split(", ");
  };
  /** How much of the text the problem takes up: if it is all or nothing, where is not said. */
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

  if (saidIn !== undefined) {
    return (
      <div className="relative min-w-55 flex-1 [--line-gap:0.625rem] md:[--line-gap:0.375rem]">
        <span id={labelId} className="sr-only">
          {label}
        </span>
        <span
          aria-hidden
          className="absolute top-(--line-gap) left-2.5 z-1 mt-px font-mono text-body leading-4.5 text-muted-foreground"
        >
          =
        </span>
        <div ref={host} />
        <span id={noteId} className="sr-only">
          {t("keyboard")}
        </span>
      </div>
    );
  }

  const compact = placeholder !== undefined;
  /** What is missing goes at the end: it is not wrong, it is still being written. */
  const unfinished =
    compact && problem !== null && problem.from > 0 && problem.from >= value.trimEnd().length;

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <span id={labelId} className={compact ? "sr-only" : "text-body font-emphasis"}>
        {label}
      </span>
      <div ref={host} />
      <div
        id={noteId}
        aria-live="polite"
        // With room for two lines: what is under it does not move while one writes.
        className={`text-caption ${compact ? "min-h-8" : ""}`}
      >
        {/* As a form field: the problem or, if none, the help. That it is understood and how it is handled
            with the keyboard is heard by whoever uses a screen reader; by sight the underline is enough. */}
        {helped && compact && (problem === null || unfinished) ? (
          <p className="text-muted-foreground">
            <code className="font-mono text-foreground">{t(`fn.${helpOf(helped)}.signature`)}</code>{" "}
            {t(`fn.${helpOf(helped)}.use`)}
          </p>
        ) : shownProblem !== null ? (
          <p className={unfinished ? "text-muted-foreground" : "text-danger"}>{shownProblem}</p>
        ) : hint ? (
          <p className="text-muted-foreground">{hint}</p>
        ) : null}
        {shownProblem === null && value.trim() !== "" ? (
          <p className="sr-only">{t("fine")}</p>
        ) : null}
        <p className="sr-only">{t("keyboard")}</p>
      </div>

      {helped && !compact ? (
        <div className="rounded-theme border bg-muted p-3 text-caption">
          <p className="font-mono">
            <span className="font-emphasis">{helped.text}</span>(
            {parts(helped).map((part, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the parts repeat and do not change place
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

      {compact ? null : (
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
      )}

      {compact || names.length === 0 ? null : (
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
