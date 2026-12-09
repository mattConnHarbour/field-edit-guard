# Integrate the field edit guard into another SuperDoc app

Use [`guard.js`](guard.js) as the implementation reference. The demo uses `sdtLocked` inline content controls so users can still format the text, while an input guard blocks edits to selected field values. Keep the target app’s existing editor setup and use its own rule for which fields to protect.

## Code to reuse

| Code in `guard.js` | How to adapt it |
| --- | --- |
| `refreshFields()` | Cache protected field ranges and text by paragraph. The demo filters tags starting with `protected-` and paginates the list. It uses local change records from `doc.changes.list()` and remote records from `superdoc.ui.document.onChange()` to refresh affected paragraphs with `listInRange()`. It rebuilds the cache for structural or incomplete changes. |
| `guard()` | Read the most recent selection snapshot synchronously. For selected text, check every selection segment for overlap with a protected field. For typing at a caret, check the insertion point. For a collapsed delete, check the range the command would remove, even if the caret is outside the field. Pause input if the selection touches a paragraph being refreshed or the affected paragraphs are still unknown. |
| `writeAtFieldEdge()` | For plain typing at either edge of a single protected inline field, cancel the browser input, place the caret on the corresponding outside edge, and insert the text with a revision check. Keep the caret outside and collect further typing while the affected cache entry refreshes. |
| `deletionRange()` | Use this as a starting point for character and word deletes. The demo uses grapheme boundaries for character deletes and a simple English word approximation. Match your SuperDoc build’s actual deletion rules before depending on the guard for other input patterns. |
| `blockInput()` and the capture-phase listeners | Run the same guard for `keydown`, `beforeinput`, `cut`, and `paste`. SuperDoc can handle printable keys directly on `keydown`. Cancel matching edits before the editor processes them. Let formatting shortcuts reach the editor. Scope the listeners to the relevant editor and remove them when it unmounts. |

## Connect it to your app

1. Use `superdoc.activeEditor` after the editor is ready. `superdoc.ui.selection.current()` returns the best-known selection synchronously. After a click or a keyboard selection shortcut, `readPendingSelection()` uses the asynchronous Document API to confirm the selection and waits until the UI snapshot matches. The guard rejects edit input during that wait. The demo builds a baseline against a document revision and journal cursor, then refreshes specific paragraphs as change records arrive. Verify selection timing in your app before relying on the guard.
2. Initialize and refresh the field cache from the editor’s lifecycle callbacks. Replace the demo’s toggle and status UI with your app’s controls and feedback. [`index.html`](index.html) shows the demo wiring, and [`linked-fields.docx`](linked-fields.docx) is a test fixture with two locked controls.
3. Verify that typing inside a protected value is blocked, typing outside works, and Backspace, Delete, cut, and paste cannot change the value from either side or across a selection. Apply Bold to a selection crossing a field and confirm formatting goes through. Test word-delete shortcuts on the platforms your app supports.

This example covers inline controls in the sample document. It conservatively blocks other boundary edits, including typing where two protected fields touch. Soft-wrap line deletion, drag-and-drop, and IME composition are outside the verified scope. For those cases, use the target editor’s actual edit ranges before considering them covered.
