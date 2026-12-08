# Field Edit Guard

A single-editor SuperDoc demo that uses real `sdtLocked` inline content controls. The browser guard blocks text edits that would change linked values and leaves the built-in formatting tools available.

[Open the hosted demo](https://5cd365fe.field-edit-guard.pages.dev/)

## Use it in your app

Point your coding agent at [`AGENTS.md`](AGENTS.md) to implement the field edit guard in your SuperDoc app. It explains which code to reuse, how to connect it to your editor, and what to verify.

## Run locally

Install Node.js 22.12 or later. From the repository root, install the pinned dependencies and start Vite.

```sh
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173/) or the URL Vite prints. Run `npm run build` to build the demo into `dist/`. SuperDoc installs its document engine as an npm dependency.

## Try it

- With **Guard linked values** enabled, type in **Approved** or delete toward it from either side. The edit should be blocked.
- Select text across the field and apply Bold. Formatting should still work.
- Disable the guard and type inside the field to see what the native SDT lock allows on its own.

The application is in [`guard.js`](guard.js) and [`index.html`](index.html). The sample document is synthetic. The guard uses an internal SuperDoc API for synchronous selection and the document’s field offsets. Exact boundary insertions are conservatively blocked. Soft-wrap line deletion, drag-and-drop, and IME are outside the verified scope.
