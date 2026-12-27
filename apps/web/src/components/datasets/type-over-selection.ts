import type { Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/**
 * Escribir sobre una selección lo hace el editor, no el navegador (ADR 0058).
 *
 * Chrome, al reemplazar una selección que empieza en una palabra coloreada, pone lo escrito en un
 * elemento con `style="color: …; font-weight: …"` para que se vea como lo que borró. La política
 * de contenido bloquea ese atributo (no abre estilos en línea) y el navegador avisa la violación.
 * El atributo nunca hacía falta: el editor dibuja el texto desde su propio estado. Por eso aquí se
 * toma ese caso antes que el navegador: se cancela su edición y la hace el editor, pasando por los
 * mismos manejadores de escritura que una tecla normal (cerrar paréntesis, autocompletar).
 *
 * Cubre lo que se teclea con una selección; pegar y soltar ya los hace el editor. Lo que se escribe
 * con un método de entrada (acentos compuestos, idiomas con composición) no se puede cancelar y
 * sigue por el navegador: sobre una selección coloreada, Chrome puede volver a intentar el
 * atributo, que la política bloquea sin efecto en el texto.
 */
export const typeOverSelection = EditorView.domEventHandlers({
  beforeinput(event, view) {
    if (event.inputType !== "insertText" || !event.data || event.isComposing) return false;
    // Donde el navegador no deja cancelar (Chrome en Android), su edición sigue igual: hacerla
    // también aquí escribiría dos veces.
    if (!event.cancelable) return false;
    if (view.composing || view.state.readOnly) return false;
    const { main } = view.state.selection;
    if (main.empty) return false;
    const text = event.data;
    event.preventDefault();
    let typed: Transaction | undefined;
    const insert = () => {
      typed ??= view.state.update(view.state.replaceSelection(text), {
        userEvent: "input.type",
        scrollIntoView: true,
      });
      return typed;
    };
    const handled = view.state
      .facet(EditorView.inputHandler)
      .some((handler) => handler(view, main.from, main.to, text, insert));
    if (!handled) view.dispatch(insert());
    return true;
  },
});
