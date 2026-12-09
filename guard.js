import { SuperDoc } from 'superdoc';
import 'superdoc/style.css';

const status = document.querySelector('#status');
const toggle = document.querySelector('#guard-enabled');
const editorRoot = document.querySelector('#editor');
const roomPanel = document.querySelector('#collaboration');
const roomStatus = document.querySelector('#room-status');
const params = new URLSearchParams(location.search);
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
const largeReport = params.get('sample') !== 'small';
const sampleUrl = largeReport
  ? new URL('./large-audit-report.docx', import.meta.url)
  : new URL('./linked-fields.docx', import.meta.url);
const sampleName = largeReport ? 'large-audit-report.docx' : 'linked-fields.docx';
const download = document.querySelector('#download-fixture');
download.href = sampleUrl.href;
download.download = sampleName;
const room = local ? params.get('room') : null;
const name = params.get('user') === 'B' ? 'Editor B' : 'Editor A';
const roomMode = params.get('mode') === 'create' ? 'create' : 'join';
const collaboration = room ? {
  providerType: 'hocuspocus',
  documentId: room,
  roomMode,
  serverUrl: 'ws://127.0.0.1:8768',
} : undefined;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
let editor;
let selectionApi;
let fieldCache = new Map();
const dirtyBlocks = new Map();
const readingBlocks = new Map();
let cursor;
let needsFullRefresh = true;
let localChangesPending = false;
let refreshPromise;
let changeSequence = 0;
let localChangeSequence = 0;
let refreshErrorSequence = 0;
let pendingSelection;
let boundaryWrite;

if (local) {
  const roomId = room ?? crypto.randomUUID();
  const roomLink = (user, mode) => '?' + new URLSearchParams({
    room: roomId, user, mode, ...(largeReport ? {} : { sample: 'small' }),
  });
  document.querySelector('#create-room').href = roomLink('A', room ? 'join' : 'create');
  document.querySelector('#join-room').href = roomLink('B', 'join');
  roomStatus.textContent = room ? 'Connecting as ' + name + '…' : 'Open Editor A first, then join from Editor B.';
  roomPanel.hidden = false;
}
if (largeReport) {
  document.querySelector('#try-first').textContent = 'Type inside the Approved result in row ACC-001, then type in its Reviewer notes cell.';
} else {
  document.querySelector('#sample-switch').textContent = 'Open the large audit report';
  document.querySelector('#sample-switch').href = './';
}

function report(message, kind = '') {
  status.textContent = message;
  status.dataset.kind = kind;
}

async function readFieldBlocks(blockId) {
  const { doc } = editor;
  const grouped = new Map();
  for (let offset = 0; ;) {
    const page = blockId
      ? await doc.contentControls.listInRange({ startBlockId: blockId, endBlockId: blockId, offset, limit: 100 })
      : await doc.contentControls.list({ offset, limit: 100 });
    for (const { selectionTarget: range, properties, target } of page.items) {
      if (!properties.tag?.startsWith('protected-') || range?.start.kind !== 'text' || range.end.kind !== 'text') continue;
      const block = range.start.blockId;
      if (block !== range.end.blockId || (blockId && block !== blockId)) continue;
      const fields = grouped.get(block) ?? [];
      fields.push({ start: range.start.offset, end: range.end.offset, name: properties.alias, target });
      grouped.set(block, fields);
    }
    offset += page.items.length;
    if (!page.items.length || offset >= page.total) break;
  }
  return new Map(await Promise.all([...grouped].map(async ([block, fields]) => {
    const { node } = await doc.getNode({ kind: 'block', nodeType: 'paragraph', nodeId: block });
    const text = node.paragraph.inlines.map(inline => inline.run?.text ?? '').join('');
    return [block, { fields, text }];
  })));
}

function markChangedBlocks(records) {
  if (!records?.length || records.some(record => !record.changes.length)) {
    needsFullRefresh = true;
    return;
  }
  for (const { changes } of records) {
    for (const change of changes) {
      if ((change.kind === 'text' || change.kind === 'format') && change.blockId) {
        dirtyBlocks.set(change.blockId, changeSequence);
      } else {
        // Structural edits and incomplete records may affect other blocks.
        needsFullRefresh = true;
        return;
      }
    }
  }
}

async function readFields() {
  const { doc } = editor;
  while (needsFullRefresh || localChangesPending) {
    const startedAt = changeSequence;
    if (needsFullRefresh) {
      const checkpoint = await doc.changes.snapshot();
      const fields = await readFieldBlocks();
      const after = await doc.info();
      if (startedAt !== changeSequence || checkpoint.revision !== after.revision) continue;
      fieldCache = fields;
      cursor = checkpoint.cursor;
      dirtyBlocks.clear();
      needsFullRefresh = false;
      localChangesPending = false;
    } else if (localChangesPending) {
      const localStartedAt = localChangeSequence;
      const result = await doc.changes.list({ ...(cursor ? { after: cursor } : {}), limit: 1000 });
      cursor = result.cursor;
      if (result.truncated || result.items.length === 1000) needsFullRefresh = true;
      else markChangedBlocks(result.items);
      if (localStartedAt === localChangeSequence) localChangesPending = false;
    }
  }
}

function reportRefreshError(error) {
  refreshErrorSequence += 1;
  needsFullRefresh = true;
  report('Could not read the linked fields. Try the edit again.', 'blocked');
  console.error(error);
}

async function refreshBlock(block, sequence) {
  try {
    const refreshed = await readFieldBlocks(block);
    if (!needsFullRefresh && !localChangesPending && dirtyBlocks.get(block) === sequence) {
      const entry = refreshed.get(block);
      if (entry) fieldCache.set(block, entry);
      else fieldCache.delete(block);
      dirtyBlocks.delete(block);
    }
  } catch (error) {
    reportRefreshError(error);
    return;
  } finally {
    readingBlocks.delete(block);
  }
  void refreshFields();
}

function refreshFields() {
  if (refreshPromise) return refreshPromise;
  if (needsFullRefresh || localChangesPending) {
    refreshPromise = readFields().then(() => {
      refreshPromise = undefined;
      return refreshFields();
    }, error => {
      refreshPromise = undefined;
      reportRefreshError(error);
    });
  } else {
    for (const [block, sequence] of dirtyBlocks) {
      if (!readingBlocks.has(block)) readingBlocks.set(block, refreshBlock(block, sequence));
    }
  }
  return refreshPromise;
}

async function waitForBoundaryCache(write) {
  const errorSequence = refreshErrorSequence;
  // Keep accepting printable keys while this write's new field offset is read back.
  dirtyBlocks.set(write.blockId, ++changeSequence);
  while (boundaryWrite === write && (needsFullRefresh || localChangesPending || dirtyBlocks.has(write.blockId))) {
    const pending = refreshFields() ?? readingBlocks.get(write.blockId);
    if (!pending) throw new Error('Could not refresh the field after typing.');
    await pending;
    if (errorSequence !== refreshErrorSequence) throw new Error('Could not refresh the field after typing.');
  }
}

function blockInput(event, message) {
  cancelInput(event);
  report(message, 'blocked');
}

function cancelInput(event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

async function writeAtFieldEdge(write) {
  const { doc } = editor;
  const boundary = { target: write.target, edge: write.edge };
  try {
    let { offset } = write;
    let { revision } = await doc.info();
    if (boundaryWrite !== write) return;
    const placement = await selectionApi.placeAroundContentControl(boundary);
    if (!placement.ok) throw new Error('Could not place the caret outside the field.');

    while (boundaryWrite === write && write.text) {
      const selection = await doc.selection.current();
      if (boundaryWrite !== write) return;
      const target = selection?.selectionTarget;
      if (!selection?.empty || target?.start.kind !== 'text' ||
          target.start.blockId !== write.blockId || target.start.offset !== offset) {
        throw new Error('The field boundary moved before the edit.');
      }

      const text = write.text;
      write.text = '';
      const result = await doc.insert({ target, value: text }, { expectedRevision: revision });
      if (!result.success) throw new Error('Could not insert the text outside the field: ' + (result.failure?.code ?? 'unknown'));
      if (boundaryWrite !== write) return;

      const end = result.effects?.insertedText?.at(-1)?.selectionTarget?.end;
      if (end?.kind !== 'text' || end.blockId !== write.blockId) {
        report('Text inserted. Click after it to keep typing.');
        return;
      }
      // A prefix moves the field start. Keep the caret on its outside edge.
      const moved = write.edge === 'before'
        ? await selectionApi.placeAroundContentControl(boundary)
        : await selectionApi.applyAndWait({ kind: 'selection', start: end, end });
      if (boundaryWrite !== write) return;
      if (!moved.ok) {
        console.error('Could not advance past the inserted text: ' + moved.reason);
        report('Text inserted. Click after it to keep typing.');
        return;
      }
      offset = end.offset;
      if (!write.text) await waitForBoundaryCache(write);
      if (write.text) ({ revision } = await doc.info());
    }
    if (boundaryWrite === write) report('Allowed · Text inserted ' + write.edge + ' the linked field.');
  } catch (error) {
    if (boundaryWrite === write) {
      console.error(error);
      report('Could not insert outside the field. Try typing again.', 'blocked');
    }
  } finally {
    if (boundaryWrite === write) boundaryWrite = undefined;
  }
}

function selectionEndpoints(selection) {
  const target = selection?.selectionTarget;
  return target ? JSON.stringify([target.start, target.end]) : null;
}

function settleSelection(snapshot) {
  if (pendingSelection?.checked && snapshot.status === 'ready' &&
      selectionEndpoints(snapshot) === pendingSelection.endpoints) {
    pendingSelection = undefined;
    editorRoot.removeAttribute('aria-busy');
  }
}

function readPendingSelection() {
  const pending = pendingSelection;
  if (!pending?.canRead || pending.reading) return;
  pending.reading = true;
  // Read after the input event has finished dispatching to SuperDoc.
  setTimeout(async () => {
    if (pendingSelection !== pending) return;
    try {
      const selection = await editor.doc.selection.current();
      if (pendingSelection !== pending) return;
      pending.endpoints = selectionEndpoints(selection);
      pending.checked = true;
      settleSelection(selectionApi.getSnapshot());
    } catch (error) {
      console.error(error);
    } finally {
      pending.reading = false;
    }
  }, 0);
}

function beginSelectionChange(change) {
  pendingSelection = change;
  editorRoot.setAttribute('aria-busy', 'true');
  readPendingSelection();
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

function guard(event, action, text) {
  if (!toggle.checked || !editor || !(event.target instanceof Node) || !editorRoot.contains(event.target)) return;

  if (pendingSelection) {
    readPendingSelection();
    blockInput(event, pendingSelection.kind === 'keyboard'
      ? 'The keyboard selection is updating. Try the edit again.'
      : 'The caret is moving. Try the edit again.');
    return;
  }
  if (boundaryWrite) {
    if (text) {
      cancelInput(event);
      boundaryWrite.text += text;
    } else {
      blockInput(event, 'Finishing the edit outside the linked field. Try again.');
    }
    return;
  }

  // The public selection API returns the best-known snapshot synchronously.
  const selection = selectionApi.current();
  if (selection?.target?.kind !== 'text') {
    blockInput(event, 'The editor selection is unavailable. Place the caret and try again.');
    return;
  }
  const { segments } = selection.target;
  if (needsFullRefresh || localChangesPending || segments.some(({ blockId }) => dirtyBlocks.has(blockId))) {
    void refreshFields();
    blockInput(event, 'Linked field positions are refreshing. Try the edit again.');
    return;
  }

  const insertion = action.startsWith('insert');
  const [point] = segments;
  if (text && segments.length === 1 && point.range.start === point.range.end) {
    const offset = point.range.start;
    const fields = fieldCache.get(point.blockId)?.fields ?? [];
    const touching = fields.filter(field => offset >= field.start && offset <= field.end);
    const [field] = touching;
    if (touching.length === 1 && field.target?.kind === 'inline' && field.start !== field.end &&
        (field.start === offset || field.end === offset)) {
      cancelInput(event);
      const edge = field.start === offset ? 'before' : 'after';
      boundaryWrite = { blockId: point.blockId, offset, target: field.target, edge, text };
      void writeAtFieldEdge(boundaryWrite);
      return;
    }
  }

  const hit = segments.map(({ blockId, range }) => {
    const entry = fieldCache.get(blockId);
    if (!entry) return undefined;
    if (range.start !== range.end) {
      return entry.fields.find(field => range.start < field.end && range.end > field.start);
    }
    if (insertion) {
      // Other boundary edits keep the conservative protection rule.
      return entry.fields.find(field => range.start >= field.start && range.start <= field.end);
    }
    if (!action.endsWith('Backward') && !action.endsWith('Forward')) return undefined;
    const affected = deletionRange(entry.text, range.start, action);
    return entry.fields.find(field => affected.start < field.end && affected.end > field.start);
  }).find(Boolean);

  if (hit) blockInput(event, 'Blocked · This edit would change “' + hit.name + '”.');
  else report('Allowed · This edit leaves linked values intact.');
}

window.addEventListener('pointerdown', event => {
  if (event.isPrimary && event.button === 0) boundaryWrite = undefined;
  if (!editor || !event.isPrimary || event.button !== 0 || !(event.target instanceof Node) || !editorRoot.contains(event.target)) return;
  beginSelectionChange({ kind: 'pointer', id: event.pointerId, canRead: false });
}, { capture: true });

function finishPointerSelection(event) {
  if (pendingSelection?.kind !== 'pointer' || pendingSelection.id !== event.pointerId) return;
  pendingSelection.canRead = true;
  readPendingSelection();
}

window.addEventListener('pointerup', finishPointerSelection, { capture: true });
window.addEventListener('pointercancel', finishPointerSelection, { capture: true });

window.addEventListener('keydown', event => {
  if (event.isComposing) return;
  const movesCaret = /^(Arrow|Home|End|Page)/.test(event.key);
  const selectsAll = (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a';
  if (movesCaret || selectsAll) {
    boundaryWrite = undefined;
    if (editor && event.target instanceof Node && editorRoot.contains(event.target) &&
        (selectsAll || event.shiftKey || pendingSelection?.kind === 'keyboard')) {
      beginSelectionChange({ kind: 'keyboard', canRead: true });
    }
  }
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
    guard(event, 'insertText', event.key);
  } else if (event.key === 'Enter') {
    guard(event, 'insertParagraph');
  }
}, { capture: true });

window.addEventListener('beforeinput', event => {
  if (/^(insert|delete)/.test(event.inputType)) {
    const text = event.inputType === 'insertText' && !event.isComposing ? event.data : undefined;
    guard(event, event.inputType, text);
  }
}, { capture: true });
window.addEventListener('cut', event => guard(event, 'deleteByCut'), { capture: true });
window.addEventListener('paste', event => guard(event, 'insertFromPaste'), { capture: true });

toggle.addEventListener('change', () => {
  report(toggle.checked ? 'Guard on. Linked values are protected.' : 'Guard off. The SDT lock is still in place.');
});

try {
  const response = await fetch(sampleUrl);
  if (!response.ok) throw new Error('Sample document could not be loaded.');
  const file = new File([await response.blob()], sampleName);
  new SuperDoc({
    selector: '#editor',
    toolbar: '#toolbar',
    document: { data: file, ...(collaboration ? { id: room, collaboration } : {}) },
    ...(collaboration ? { user: { name, email: name === 'Editor A' ? 'editor-a@example.test' : 'editor-b@example.test' } } : {}),
    documentMode: 'editing',
    telemetry: { enabled: false },
    async onReady({ superdoc }) {
      editor = superdoc.activeEditor;
      selectionApi = superdoc.ui.selection;
      selectionApi.observe(settleSelection);
      superdoc.ui.document.onChange(change => {
        if (change.cause !== 'remote') return;
        changeSequence += 1;
        markChangedBlocks(change.records);
        void refreshFields();
      });
      await refreshFields();
      if (needsFullRefresh) return;
      toggle.disabled = false;
      report('Guard on. Linked values are protected.');
      // Exposed for the local browser verification.
      window.demoEditor = editor;
      window.demoSuperdoc = superdoc;
    },
    onEditorUpdate({ isRemote }) {
      if (!editor || isRemote) return;
      changeSequence += 1;
      localChangeSequence += 1;
      localChangesPending = true;
      void refreshFields();
    },
    onCollaborationReady() {
      if (room) roomStatus.textContent = 'Connected as ' + name;
    },
    onException({ error }) {
      if (room) roomStatus.textContent = 'Could not connect as ' + name + '.';
      report(String(error), 'blocked');
    },
    onContentError({ error }) {
      report(String(error), 'blocked');
    },
  });
} catch (error) {
  report(String(error), 'blocked');
}
