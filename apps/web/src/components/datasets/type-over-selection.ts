import type { Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/**
 * Typing over a selection is done by the editor, not by the browser (ADR 0058).
 *
 * Chrome, on replacing a selection that starts in a colored word, puts what is typed in an element
 * with `style="color: …; font-weight: …"` so that it looks like what it erased. The content policy
 * blocks that attribute (it does not open inline styles) and the browser reports the violation. The
 * attribute was never needed: the editor draws the text from its own state. That is why here that
 * case is taken before the browser: its edit is cancelled and the editor does it, going through the
 * same input handlers as a normal key (closing brackets, autocomplete).
 *
 * It covers what is typed with a selection; paste and drop are already done by the editor. What is
 * written with an input method (composed accents, languages with composition) cannot be cancelled
 * and goes on through the browser: over a colored selection, Chrome may try the attribute again,
 * which the policy blocks with no effect on the text.
 */
export const typeOverSelection = EditorView.domEventHandlers({
  beforeinput(event, view) {
    if (event.inputType !== "insertText" || !event.data || event.isComposing) return false;
    // Where the browser does not let it be cancelled (Chrome on Android), its edit goes on all the
    // same: doing it here too would write twice.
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
