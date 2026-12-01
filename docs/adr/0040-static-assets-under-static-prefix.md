# ADR-0040: Static assets served under `/static/`

## Status

Accepted

Amends ADR-0030 (the HTMX script path) and ADR-0038 (the font URLs).

## Context

`public/` (Tailwind output, vendored HTMX, self-hosted fonts) was served by `@elysiajs/static` with `prefix: "/"`, so assets lived at the site root: `/styles.css`, `/htmx.min.js`, `/fonts/*.woff2`.

Unless `NODE_ENV=production` (which we never set, including on the LXC), the plugin runs in dynamic mode. At the root prefix that mode registers its own `GET /` and `GET /*` handlers, which then compete with the app's routes. The home page only won because of a quirk in the plugin's ignore-pattern matching: every lookup of the asset directory itself counted as "ignored", so the plugin stepped aside. `@elysiajs/static` 1.4.12 fixed that matching as a security fix (string `ignorePatterns` such as `.env` and `.git` were not being applied). After the fix, `GET /` returned 404 and the home page was unreachable. The e2e suite caught this while we were upgrading dependencies to clear `bun audit` findings. Production would have broken the same way.

The `/*` catch-all was also doing an unintended job. Because every URL matched a route, Elysia always parsed cookies, and the global `NOT_FOUND` handler relied on that to show the menu to a logged-in parent who hits a stray URL. Without a catch-all, no route matches an unknown URL, so `cookie` is undefined in `onError` and the handler threw (a 500 instead of the neon 404).

Options considered:

1. **Hold `@elysiajs/static` at 1.4.11.** Quick, and the missed fix doesn't affect us (`public/` holds no `.env` or `.git`). But it keeps the plugin and the app in a hidden contest over the same routes, and any future release could break it again. Rejected.
2. **Keep the root prefix with `alwaysStatic: true`.** This mounts one route per file and no catch-all. But it reads the files at startup, which breaks `make dev` (the CSS watcher rewrites `styles.css` without restarting the server), and it still puts plugin routes in the app's URL space. Rejected.
3. **Serve assets under a dedicated `/static/` prefix.** The plugin can then only answer URLs under `/static/`, so it can never claim an app route. Chosen.

## Decision

`public/` is served at `/static/`. Assets are referenced as `/static/styles.css`, `/static/htmx.min.js` and `/static/fonts/*.woff2`. The files on disk stay where they are; only the URL prefix changes.

The `NOT_FOUND` branch of the global error handler reads the session cookie from the raw `Cookie` header (`Bun.CookieMap`) instead of Elysia's parsed `cookie`, because no parsing happens when no route matched.

## Consequences

- The plugin owns `/static/*` and nothing else, so app routes no longer depend on its internals. We can take `@elysiajs/static` updates without this class of breakage.
- Any new asset reference must use the `/static/` prefix. A bare `/foo.css` now gets the app's 404 page, not the file.
- Asset URLs changed. Browsers fetch them again once after the deploy. Nothing outside the app links to them, and the Caddy proxy passes `/static/*` through unchanged (it only blocks `/api`).
- Unknown URLs now 404 through Elysia's own router rather than the plugin's `/*` handler. The 404 page still shows the menu to logged-in parents, now via the header-based cookie read.
- ADR-0030's `<script src="/htmx.min.js">` and ADR-0038's `/fonts/*.woff2` should be read as `/static/htmx.min.js` and `/static/fonts/*.woff2`.
