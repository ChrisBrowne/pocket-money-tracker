import { Elysia } from "elysia";
import { html } from "@elysiajs/html";
import { staticPlugin } from "@elysiajs/static";
import { loadConfig } from "./config";
import { openDatabase } from "./db";
import { logger } from "./logger";
import { sessionMiddleware } from "./auth/session-middleware";
import { apiKeyMiddleware } from "./auth/api-key-middleware";
import { devLoginRoutes } from "./auth/dev-login";
import { googleOAuthRoutes } from "./auth/google-oauth";
import {
  COOKIE_NAME,
  expiredCookieOptions,
  verifySession,
} from "./auth/session";
import { isSome } from "./shared/result";
import { childrenHandlers } from "./children/handlers";
import { transactionHandlers } from "./transactions/handlers";
import { backupHandlers, backupApiHandlers } from "./backup/handlers";
import { NotFoundPage } from "./shared/not-found";

const config = loadConfig();
const db = openDatabase(config.databasePath);

const app = new Elysia()
  .use(html())
  // Static assets live under /static so the plugin never claims app routes.
  // Mounted at "/", it registers its own "/" and "/*" handlers; from
  // @elysiajs/static 1.4.12 those shadow the home page (ADR-0040).
  .use(staticPlugin({ prefix: "/static", assets: "public" }))

  // Request logging per ADR-0029
  .onBeforeHandle({ as: "global" }, ({ store }) => {
    (store as any).__requestStart = performance.now();
  })
  .onAfterHandle({ as: "global" }, ({ request, set, store }) => {
    // HTTP security headers
    set.headers["x-content-type-options"] = "nosniff";
    set.headers["x-frame-options"] = "DENY";
    set.headers["referrer-policy"] = "strict-origin-when-cross-origin";

    // Request logging
    const start = (store as any).__requestStart as number | undefined;
    const duration = start ? Math.round(performance.now() - start) : undefined;
    const url = new URL(request.url);
    if (url.pathname !== "/health") {
      logger.info(
        {
          method: request.method,
          path: url.pathname,
          status: set.status ?? 200,
          duration,
        },
        "request",
      );
    }
  })

  // Health check — no auth required
  .get("/health", () => "<span>ok</span>")

  // Top-level error handler per ADR-0013 and ADR-0030
  .onError({ as: "global" }, ({ code, error, request, set }) => {
    if (code === "NOT_FOUND") {
      // Best-effort session lookup so a logged-in parent landing on a stray
      // URL still gets the menu/exit chrome instead of a chrome-less page
      // that looks like a logout. We can't use sessionMiddleware here because
      // onError runs outside the matched-route pipeline — and when no route
      // matched at all, Elysia never parses cookies, so read the raw header.
      const signed = new Bun.CookieMap(request.headers.get("cookie") ?? "").get(
        COOKIE_NAME,
      );
      const session =
        typeof signed === "string"
          ? verifySession(signed, config.cookieSecret)
          : undefined;
      const sessionName =
        session && isSome(session) ? session.value.name : undefined;
      set.status = 404;
      set.headers["content-type"] = "text/html";
      return <NotFoundPage sessionName={sessionName} />;
    }

    logger.error(
      { err: error, stack: (error as Error).stack },
      "Unhandled error",
    );
    return new Response(
      `<template><div id="global-error" data-testid="global-error" class="fixed bottom-4 left-4 right-4 max-w-lg mx-auto z-50" hx-swap-oob="true"><div class="strip-error"><p class="font-ui text-sm text-ink leading-relaxed">Something went wrong. Please try again.</p></div></div></template>`,
      {
        status: 200,
        headers: { "content-type": "text/html" },
      },
    );
  });

// Auth routes (no session auth) — conditional on DEV_MODE
if (config.devMode) {
  app.use(devLoginRoutes(config));
  logger.warn("DEV_MODE is enabled — using dev login bypass (ADR-0028)");
} else {
  app.use(googleOAuthRoutes(config));
}

// Backup API routes — API key auth
app.group("/api", (group) =>
  group.use(apiKeyMiddleware(config.backupApiKey)).use(backupApiHandlers(db)),
);

// UI routes — session auth
app.group("", (group) =>
  group
    .use(sessionMiddleware(config))
    .use(childrenHandlers(db, config))
    .use(transactionHandlers(db, config))
    .use(backupHandlers(db, config))
    .post("/auth/logout", ({ cookie, set }) => {
      const opts = expiredCookieOptions(config.devMode);
      const sessionCookie = cookie[COOKIE_NAME];
      if (sessionCookie) {
        sessionCookie.set({
          value: "",
          httpOnly: opts.httpOnly,
          sameSite: opts.sameSite,
          secure: opts.secure,
          path: opts.path,
          maxAge: opts.maxAge,
        });
      }
      set.status = 302;
      set.headers["location"] = "/";
      return "";
    }),
);

// Production binds to BIND_ADDRESS (default 127.0.0.1). Behind the homelab's
// Caddy reverse proxy it is 0.0.0.0 so Caddy can reach the app over the LAN,
// and the Proxmox firewall allows the port from Caddy only, so nothing can
// bypass HTTPS (ADR-0039). Loopback stays reachable for the backup cron.
// In dev mode bind to 0.0.0.0 so the app is reachable from other devices on
// the local network (e.g. phones for mobile UI testing) — there is no TLS in
// dev to bypass.
const hostname = config.devMode ? "0.0.0.0" : config.bindAddress;
const server = app.listen({ hostname, port: config.port });

logger.info(
  {
    bindAddress: hostname,
    port: config.port,
    databasePath: config.databasePath,
    devMode: config.devMode,
  },
  "Pocket Money Tracker started",
);

// Graceful shutdown on SIGTERM (systemctl stop)
process.on("SIGTERM", () => {
  logger.info("SIGTERM received, shutting down gracefully");
  server.stop();
  db.close();
  process.exit(0);
});

export { app, db, config };
