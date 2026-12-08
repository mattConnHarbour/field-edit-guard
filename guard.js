import { SuperDoc } from 'superdoc';
import 'superdoc/style.css';

const sampleUrl = new URL('./linked-fields.docx', import.meta.url);
document.querySelector('#download-fixture').href = sampleUrl.href;

const status = document.querySelector('#status');
const toggle = document.querySelector('#guard-enabled');
const editorRoot = document.querySelector('#editor');
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
let editor;
let snapshot;
let reading = false;

function report(message, kind = '') {
  status.textContent = message;
  status.dataset.kind = kind;
}

async function refreshFields() {
  if (reading) return;
  reading = true;
  try {
    const revision = editor.host.getDocumentVersion();
    const result = await editor.doc.contentControls.list({ limit: 100 });
    const entries = result.items.filter(({ properties }) => properties.tag?.startsWith('protected-'));
    const fields = entries.flatMap(({ selectionTarget: range, properties }) =>
      range?.start.blockId === range?.end.blockId && range?.start.kind === 'text'
        ? [{ block: range.start.blockId, start: range.start.offset, end: range.end.offset, name: properties.alias }]
        : []
    );
    const blocks = [...new Set(fields.map(field => field.block))];
    const blockText = new Map(await Promise.all(blocks.map(async block => {
      const { node } = await editor.doc.getNode({ kind: 'block', nodeType: 'paragraph', nodeId: block });
      return [block, node.paragraph.inlines.map(inline => inline.run?.text ?? '').join('')];
    })));
    if (revision === editor.host.getDocumentVersion()) snapshot = { revision, fields, blockText };
  } catch (error) {
    snapshot = undefined;
    report('Could not read the linked fields. Reload to try again.', 'blocked');
    console.error(error);
  } finally {
    reading = false;
  }
}

function blockInput(event, message) {
  event.preventDefault();
  event.stopImmediatePropagation();
  report(message, 'blocked');
}

function deletionRange(text, caret, action) {
  const backward = action.endsWith('Backward');
  if (action.includes('Line')) {
    // The sample's linked fields are in short, single-line paragraphs.
    return backward ? { start: 0, end: caret } : { start: caret, end: text.length };
  }
  if (action.includes('Word')) {
    // This demo uses simple plain-text word boundaries for its English sample.
    const side = backward ? text.slice(0, caret) : text.slice(caret);
    const match = backward
      ? side.match(/[\p{L}\p{N}_]+\s*$|[^\p{L}\p{N}_\s]+\s*$|\s+$/u)
      : side.match(/^\s*(?:[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]+)|^\s+/u);
    const distance = match?.[0].length ?? 0;
    return backward ? { start: caret - distance, end: caret } : { start: caret, end: caret + distance };
  }
  const segments = [...segmenter.segment(text)];
  const neighbor = backward
    ? segments.findLast(({ index }) => index < caret)
    : segments.find(({ index, segment }) => index + segment.length > caret);
  if (!neighbor) return { start: caret, end: caret };
  return { start: neighbor.index, end: neighbor.index + neighbor.segment.length };
}

function guard(event, action) {
  if (!toggle.checked || !editor || !(event.target instanceof Node) || !editorRoot.contains(event.target)) return;

  // Use the editor host’s synchronous model selection, not window selection or painted bounds.
  const selection = editor.host.readLiveSelectionSyncSnapshot();
  if (selection.target?.kind !== 'text') return;
  if (!snapshot || snapshot.revision !== editor.host.getDocumentVersion()) {
    void refreshFields();
    blockInput(event, 'Linked field positions are refreshing. Try the edit again.');
    return;
  }

  const insertion = action.startsWith('insert');
  const hit = snapshot.fields.find(field => selection.target.segments.some(({ blockId, range }) => {
    if (blockId !== field.block) return false;
    if (range.start !== range.end) return range.start < field.end && range.end > field.start;
    if (insertion) {
      // At exact edges, this prototype errs on the side of protecting the value.
      return range.start >= field.start && range.start <= field.end;
    }
    if (!action.endsWith('Backward') && !action.endsWith('Forward')) return false;
    const affected = deletionRange(snapshot.blockText.get(field.block), range.start, action);
    return affected.start < field.end && affected.end > field.start;
  }));

  if (hit) blockInput(event, 'Blocked · This edit would change “' + hit.name + '”.');
  else report('Allowed · This edit leaves linked values intact.');
}

window.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (event.key === 'Backspace' || event.key === 'Delete') {
    if (event.metaKey && (event.key !== 'Backspace' || event.ctrlKey || event.altKey || event.shiftKey)) return;
    const direction = event.key === 'Backspace' ? 'Backward' : 'Forward';
    const extent = event.metaKey || event.altKey || event.ctrlKey ? 'Word' : 'Content';
    guard(event, 'delete' + extent + direction);
    return;
  }

  // SuperDoc also dispatches printable keys directly from keydown.
  // Leave modifier shortcuts such as Bold to the editor.
  if (!event.metaKey && !event.ctrlKey && event.key.length === 1) {
    guard(event, 'insertText');
  } else if (event.key === 'Enter') {
    guard(event, 'insertParagraph');
  }
}, { capture: true });

window.addEventListener('beforeinput', event => {
  if (/^(insert|delete)/.test(event.inputType)) guard(event, event.inputType);
}, { capture: true });
window.addEventListener('cut', event => guard(event, 'deleteByCut'), { capture: true });
window.addEventListener('paste', event => guard(event, 'insertFromPaste'), { capture: true });

toggle.addEventListener('change', () => {
  report(toggle.checked ? 'Guard on. Linked values are protected.' : 'Guard off. The SDT lock is still in place.');
});

try {
  const response = await fetch(sampleUrl);
  if (!response.ok) throw new Error('Sample document could not be loaded.');
  const file = new File([await response.blob()], 'linked-fields.docx');
  new SuperDoc({
    selector: '#editor',
    toolbar: '#toolbar',
    document: { data: file },
    documentMode: 'editing',
    telemetry: { enabled: false },
    async onReady({ superdoc }) {
      editor = superdoc.activeEditor;
      await refreshFields();
      if (!snapshot) return;
      toggle.disabled = false;
      report('Guard on. Linked values are protected.');
      // Exposed for the local browser verification.
      window.demoEditor = editor;
      window.demoSuperdoc = superdoc;
    },
    onEditorUpdate() {
      if (editor) void refreshFields();
    },
    onContentError({ error }) {
      report(String(error), 'blocked');
    },
  });
} catch (error) {
  report(String(error), 'blocked');
}
