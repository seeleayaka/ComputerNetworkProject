import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, indentUnit } from '@codemirror/language';
import { python } from '@codemirror/lang-python';

export function mount(parent, source, offset, changed) {
  const view = new EditorView({
    parent,
    doc: source,
    selection: { anchor: offset },
    extensions: [
      lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), history(),
      EditorState.tabSize.of(4), indentUnit.of('    '), python(), bracketMatching(),
      syntaxHighlighting(defaultHighlightStyle),
      EditorView.contentAttributes.of({ 'aria-label': 'Python 源码', spellcheck: 'false' }),
      keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
      EditorView.updateListener.of(update => {
        if (update.docChanged) changed(update.state.doc.toString());
      }),
    ],
  });
  view.dispatch({ effects: EditorView.scrollIntoView(offset, { y: 'center' }) });
  view.focus();
  return () => view.destroy();
}
