# Assistant Guide

## Stack

Node.js (≥22), pnpm, [Express 5](https://expressjs.com/). Entrypoint `app.mjs`. No DB, no cloud, no build step.

## Layout

- [`app.mjs`](app.mjs) — Express server. Reads its port from the `PORT` env var or from `local.env` (written per workspace by `pnpm dev` or `pnpm dev setup`), serves the home page on `/` and the CSV export on `/export`.
- [`home-page.mjs`](home-page.mjs) — the HTML: region links and the export button.
- [`comparables.mjs`](comparables.mjs) — the in-memory datastore, one row set per region.
- [`export-handler.mjs`](export-handler.mjs) — `GET /export?region=…`, rendering the rows as CSV.
- [`app.test.mjs`](app.test.mjs) — the test suite (`node:test`).

## Checks

```sh
pnpm test       # run the test suite
pnpm lint       # syntax-check every module
```

## Production Branch

The production branch is `production`. Hotfixes go directly to `production`.
