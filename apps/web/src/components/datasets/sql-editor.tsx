"use client";

import {
  autocompletion,
  type Completion as CmCompletion,
  type CompletionResult as CmResult,
  type CompletionContext,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { StandardSQL, sql } from "@codemirror/lang-sql";
import { bracketMatching, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder as placeholderText,
} from "@codemirror/view";
import { useEffect, useId, useRef } from "react";
import { codeHighlight, codeTheme } from "@/components/code-editor/theme";
import { documentNonce } from "@/lib/csp-nonce";
import {
  type CatalogLookup,
  type CompletionKind,
  type CompletionSources,
  completeFromCatalog,
  completionsAt,
  mergeCompletions,
} from "@/lib/sql-autocomplete";
import { typeOverSelection } from "./type-over-selection";

const theme = codeTheme("9rem", "min(22rem, 40dvh)", false);

const COMPLETION_TYPE: Record<CompletionKind, string> = {
  parameter: "variable",
  variable: "constant",
  column: "property",
  keyword: "keyword",
  table: "class",
};

export function SqlEditor({
  value,
  onChange,
  onSave,
  onRun,
  sources,
  catalog,
  label,
  placeholder,
  keyboardHint,
}: {
  value: string;
  onChange: (value: string) => void;
  onSave?: () => void;
  /** Mod-Enter: reads what is written. */
  onRun?: () => void;
  sources: CompletionSources;
  /** Where the tables and columns of the connection come from. Without this none is offered. */
  catalog?: CatalogLookup | undefined;
  /** Accessible name of the text field. */
  label: string;
  placeholder: string;
  /**
   * How to leave the editor with the keyboard. Inside the editor the Tab key indents the text, so
   * whoever does not use a mouse needs to know the way out (Esc and then Tab).
   */
  keyboardHint: string;
}) {
  const hintId = useId();
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  // The latest the properties say, without rebuilding the editor each time.
  const latest = useRef({ onChange, onSave, onRun, sources, catalog });
  latest.current = { onChange, onSave, onRun, sources, catalog };

  // The editor is created once. What changes afterwards (text from outside, sources) comes in
  // through `latest`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: create the editor only on mount
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const complete = async (context: CompletionContext): Promise<CmResult | null> => {
      const text = context.state.doc.toString();
      const own = completionsAt(text, context.pos, latest.current.sources);
      const lookup = latest.current.catalog;
      const fromCatalog = lookup ? await completeFromCatalog(text, context.pos, lookup) : null;
      // The query kept changing while waiting for the server: this answer no longer holds.
      if (context.aborted) return null;
      const found = mergeCompletions(own, fromCatalog);
      if (!found) return null;
      const options: CmCompletion[] = found.options.map((o) => ({
        label: o.label,
        type: COMPLETION_TYPE[o.kind],
        apply: o.insert,
        ...(o.detail === undefined ? {} : { detail: o.detail }),
      }));
      return { from: found.from, to: found.to, options, filter: false };
    };
    // The editor adds its styles in a tag of its own: it carries the document nonce (ADR 0058).
    const nonce = documentNonce();
    const state = EditorState.create({
      doc: value,
      extensions: [
        ...(nonce ? [EditorView.cspNonce.of(nonce)] : []),
        lineNumbers(),
        history(),
        highlightActiveLine(),
        bracketMatching(),
        closeBrackets(),
        typeOverSelection,
        sql({ dialect: StandardSQL }),
        syntaxHighlighting(codeHighlight),
        autocompletion({ override: [complete] }),
        placeholderText(placeholder),
        theme,
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          "aria-label": label,
          "aria-multiline": "true",
          "aria-describedby": hintId,
        }),
        keymap.of([
          {
            key: "Mod-s",
            run: () => {
              latest.current.onSave?.();
              return true;
            },
          },
          {
            key: "Mod-Enter",
            run: () => {
              latest.current.onRun?.();
              return latest.current.onRun !== undefined;
            },
          },
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...historyKeymap,
          indentWithTab,
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) latest.current.onChange(update.state.doc.toString());
        }),
      ],
    });
    const created = new EditorView({ state, parent });
    view.current = created;
    return () => {
      created.destroy();
      view.current = null;
    };
  }, []);

  // A text that arrives from outside (going back to a version) replaces that of the editor.
  useEffect(() => {
    const current = view.current;
    if (!current || current.state.doc.toString() === value) return;
    current.dispatch({ changes: { from: 0, to: current.state.doc.length, insert: value } });
  }, [value]);

  return (
    <div className="relative">
      <div ref={host} />
      {/* It is read on coming into the editor: whoever sees it leaves with the mouse. */}
      <p id={hintId} className="sr-only">
        {keyboardHint}
      </p>
    </div>
  );
}
