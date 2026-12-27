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

const theme = codeTheme("14rem", "28rem");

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
  sources,
  catalog,
  label,
  placeholder,
  keyboardHint,
}: {
  value: string;
  onChange: (value: string) => void;
  onSave?: () => void;
  sources: CompletionSources;
  /** De dónde salen las tablas y columnas de la conexión. Sin esto no se ofrece ninguna. */
  catalog?: CatalogLookup | undefined;
  /** Nombre accesible del campo de texto. */
  label: string;
  placeholder: string;
  /**
   * Cómo salir del editor con el teclado. Dentro del editor la tecla Tab sangra el texto, así que
   * quien no usa ratón necesita saber la salida (Esc y luego Tab).
   */
  keyboardHint: string;
}) {
  const hintId = useId();
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  // Lo último que dicen las propiedades, sin reconstruir el editor cada vez.
  const latest = useRef({ onChange, onSave, sources, catalog });
  latest.current = { onChange, onSave, sources, catalog };

  // El editor se crea una vez. Lo que cambia después (texto de fuera, fuentes) entra por `latest`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: crear el editor solo al montar
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const complete = async (context: CompletionContext): Promise<CmResult | null> => {
      const text = context.state.doc.toString();
      const own = completionsAt(text, context.pos, latest.current.sources);
      const lookup = latest.current.catalog;
      const fromCatalog = lookup ? await completeFromCatalog(text, context.pos, lookup) : null;
      // La consulta siguió cambiando mientras se esperaba al servidor: esta respuesta ya no vale.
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
    // El editor agrega sus estilos en una etiqueta propia: lleva el nonce del documento (ADR 0058).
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

  // Un texto que llega de fuera (volver a una versión) reemplaza al del editor.
  useEffect(() => {
    const current = view.current;
    if (!current || current.state.doc.toString() === value) return;
    current.dispatch({ changes: { from: 0, to: current.state.doc.length, insert: value } });
  }, [value]);

  return (
    <div className="flex flex-col gap-1">
      <div ref={host} />
      <p id={hintId} className="text-caption text-muted-foreground">
        {keyboardHint}
      </p>
    </div>
  );
}
