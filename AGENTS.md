# Integrate the field edit guard into another SuperDoc app

Use [`guard.js`](guard.js) as the implementation reference. The demo uses `sdtLocked` inline content controls so users can still format the text, while an input guard blocks edits to selected field values. Keep the target app’s existing editor setup and use its own rule for which fields to protect.

## Code to reuse

| Code in `guard.js` | How to adapt it |
| --- | --- |
| `refreshFields()` | Read protected controls and cache their block IDs, start and end offsets, and paragraph text against the current document revision. The demo filters tags starting with `protected-` and reads one page of up to 100 controls. Use your app’s field identifiers and handle pagination. Refresh when the document opens or changes, including edits from collaborators if your app uses collaboration. |
| `guard()` | Read the current model selection synchronously. For selected text, check every selection segment for overlap with a protected field. For typing at a caret, check the insertion point. For a collapsed delete, check the range the command would remove, even if the caret is outside the field. If the cached model no longer matches the current revision, refresh it before allowing the affected input. |
| `deletionRange()` | Use this as a starting point for character and word deletes. The demo uses grapheme boundaries for character deletes and a simple English word approximation. Match your SuperDoc build’s actual deletion rules before depending on the guard for other input patterns. |
| `blockInput()` and the capture-phase listeners | Run the same guard for `keydown`, `beforeinput`, `cut`, and `paste`. SuperDoc can handle printable keys directly on `keydown`. Cancel matching edits before the editor processes them. Let formatting shortcuts reach the editor. Scope the listeners to the relevant editor and remove them when it unmounts. |

## Connect it to your app

1. Use `superdoc.activeEditor` after the editor is ready. In the demo, `editor.host.readLiveSelectionSyncSnapshot()` reads the live selection and `editor.host.getDocumentVersion()` checks the cached field ranges. These are internal APIs. Check that both are available in your pinned SuperDoc build. Keep these calls behind a small adapter so they can be replaced independently.
2. Initialize and refresh the field cache from the editor’s lifecycle callbacks. Replace the demo’s toggle and status UI with your app’s controls and feedback. [`index.html`](index.html) shows the demo wiring, and [`linked-fields.docx`](linked-fields.docx) is a test fixture with two locked controls.
3. Verify that typing inside a protected value is blocked, typing outside works, and Backspace, Delete, cut, and paste cannot change the value from either side or across a selection. Apply Bold to a selection crossing a field and confirm formatting goes through. Test word-delete shortcuts on the platforms your app supports.

This example covers inline controls in the sample document. It conservatively blocks insertions at exact field boundaries. Soft-wrap line deletion, drag-and-drop, and IME composition are outside the verified scope. For those cases, use the target editor’s actual edit ranges before considering them covered.
