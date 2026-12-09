# Field Edit Guard

A single-editor SuperDoc demo that uses real `sdtLocked` inline content controls. The browser guard blocks text edits that would change linked values and leaves the built-in formatting tools available.

[Open the hosted demo](https://demo.field-edit-guard.pages.dev/)

## Use it in your app

The public selection reads can briefly agree on an outdated caret. In the hosted demo, immediate Backspace after extending a selection with Shift–Right can still clear a protected field. Treat the keyboard-selection guard as a prototype.

Point your coding agent at [`AGENTS.md`](AGENTS.md) to implement the field edit guard in your SuperDoc app. It explains which code to reuse, how to connect it to your editor, and what to verify.

## Run locally

Install Node.js 22.12 or later. From the repository root, install the pinned dependencies and start Vite.

```sh
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173/) or the URL Vite prints. Run `npm run build` to build the demo into `dist/`. SuperDoc installs its document engine as an npm dependency.

## Try collaboration locally

Keep Vite running and start `npm run dev:collab` in a second terminal. On the demo page, open **Editor A** first. Once its sidebar says it is connected, open **Editor B** from the same page or from Editor A. The two editors share the sample until the local server stops. The server listens on loopback and keeps rooms in memory.

Run `npm test` with Google Chrome installed to exercise the guard in two isolated browser sessions. The tests start local servers, verify that both peers see allowed edits, and check that attempts to change protected values are rejected.

## Large audit report

The demo opens a synthetic report with 384 protected result fields across six tables, plus editable reviewer notes. Choose **Open the small sample** for the two-field example. The two local editor links carry the current sample into a shared room. The large report models the lower end of Fieldguide’s reported field count.

Run `npm test -- -g 'large report'` to run the two-editor scenario on this fixture. Regenerate the fixture with `python3 scripts/build_large_report.py`.

## Try it

- With **Guard linked values** enabled, type in **Approved** or delete toward it from either side. The edit should be blocked.
- Type at the start or end of **Approved**. New characters should appear before or after the protected field, and you should be able to keep typing on that side.
- Select text across the field and apply Bold. Formatting should still work.
- Disable the guard and type inside the field to see what the native SDT lock allows on its own.

The application is in [`guard.js`](guard.js) and [`index.html`](index.html). The sample document is synthetic. The guard uses the public selection and Document APIs. It refreshes a paragraph’s cached ranges when a change record identifies it, and falls back to a full refresh when it can’t identify the affected paragraphs safely. You can keep editing unrelated paragraphs during a scoped refresh. After a click or a keyboard selection shortcut, the guard blocks edits until the public selection snapshot matches the selection read from the editor. A very fast keystroke may need to be retried. Input can also pause while a local change record is being read or a full refresh is pending. Plain typing at either edge of a single protected field is redirected outside it. Other boundary edits keep the conservative rule. Soft-wrap line deletion, drag-and-drop, and IME are outside the verified scope.
