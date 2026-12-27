"use client";

import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  indentOnInput,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { useEffect, useId, useRef } from "react";
import { codeHighlight, codeTheme } from "@/components/code-editor/theme";
import { typeOverSelection } from "@/components/datasets/type-over-selection";
import { documentNonce } from "@/lib/csp-nonce";
import { type CompletionSources, suggest } from "@/lib/page-editor/complete";
import { cursorContext, readJson, valueOfNode } from "@/lib/page-editor/json-tree";

const theme = codeTheme("24rem", "70dvh", false);

/**
 * Los colores de un JSON (claves, textos, números y palabras) y su sangría, que sigue a las llaves
 * y corchetes abiertos.
 */
const jsonLanguage = StreamLanguage.define<{ depth: number }>({
  startState: () => ({ depth: 0 }),
  copyState: (state) => ({ ...state }),
  indent: (state, textAfter, context) =>
    Math.max(0, state.depth - (/^\s*[}\]]/.test(textAfter) ? 1 : 0)) * context.unit,
  languageData: { indentOnInput: /^\s*[}\]]$/ },
  token(stream, state) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) {
      return stream.match(/^\s*:/, false) ? "propertyName" : "string";
    }
    if (stream.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/)) return "number";
    if (stream.match(/^(?:true|false)\b/)) return "bool";
    if (stream.match(/^null\b/)) return "null";
    const next = stream.eat(/./);
    if (next === "{" || next === "[") state.depth += 1;
    else if (next === "}" || next === "]") state.depth -= 1;
    return null;
  },
});

/** Lo que se ofrece donde está el cursor: sale del esquema, de los tipos y de los datos. */
function completionSource(sources: () => CompletionSources) {
  return (context: CompletionContext): CompletionResult | null => {
    const before = context.state.sliceDoc(Math.max(0, context.pos - 1), context.pos);
    if (!context.explicit && !/["\w]/.test(before)) return null;
    const text = context.state.doc.toString();
    const where = cursorContext(text, context.pos);
    if (where === null) return null;
    const typed = text.slice(where.from, context.pos).replace(/^"/, "").toLowerCase();
    // Si la clave ya tiene sus dos puntos, no se escriben otros.
    const hasColon = /^\s*:/.test(text.slice(where.to));
    const options: Completion[] = suggest(sources(), valueOfNode(readJson(text)), where)
      .filter((s) => s.label.toLowerCase().includes(typed))
      .map((s) => ({
        label: s.label,
        type: s.kind === "key" ? "property" : "constant",
        apply: s.kind === "key" && hasColon ? JSON.stringify(s.label) : s.insert,
      }));
    return options.length === 0 ? null : { from: where.from, to: where.to, options, filter: false };
  };
}

/** Un tramo del texto que se quiere mostrar. `at` distingue dos pedidos del mismo tramo. */
export interface EditorJump {
  readonly from: number;
  readonly to: number;
  readonly at: number;
}

export function JsonEditor({
  value,
  onChange,
  onSave,
  sources,
  jump,
  label,
  keyboardHint,
}: {
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  sources: CompletionSources;
  jump: EditorJump | null;
  /** Nombre accesible del campo de texto. */
  label: string;
  /** Cómo salir del editor con el teclado: dentro de él, Tab sangra el texto. */
  keyboardHint: string;
}) {
  const hintId = useId();
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ onChange, onSave, sources });
  latest.current = { onChange, onSave, sources };

  // El editor se crea una vez. Lo que cambia después (texto de fuera, fuentes) entra por `latest`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: crear el editor solo al montar
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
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
        indentOnInput(),
        typeOverSelection,
        jsonLanguage,
        syntaxHighlighting(codeHighlight),
        // Sin íconos: los de la librería son signos que la letra del tema no trae.
        autocompletion({
          icons: false,
          override: [completionSource(() => latest.current.sources)],
        }),
        theme,
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          "aria-label": label,
          "aria-multiline": "true",
          "aria-describedby": hintId,
          spellcheck: "false",
        }),
        keymap.of([
          {
            key: "Mod-s",
            run: () => {
              latest.current.onSave();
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

  // Un texto que llega de fuera (un widget agregado, una versión abierta) reemplaza al del editor.
  useEffect(() => {
    const current = view.current;
    if (!current || current.state.doc.toString() === value) return;
    current.dispatch({ changes: { from: 0, to: current.state.doc.length, insert: value } });
  }, [value]);

  useEffect(() => {
    const current = view.current;
    if (!current || jump === null) return;
    const end = current.state.doc.length;
    current.dispatch({
      selection: { anchor: Math.min(jump.from, end), head: Math.min(jump.to, end) },
      effects: EditorView.scrollIntoView(Math.min(jump.from, end), { y: "center" }),
    });
    current.focus();
  }, [jump]);

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div ref={host} />
      <p id={hintId} className="text-caption text-muted-foreground">
        {keyboardHint}
      </p>
    </div>
  );
}
