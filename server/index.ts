import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { loadConfig } from "./config.ts";
import { openDb } from "./open.ts";
import { safeFetch } from "./safe-fetch.ts";
import { createMailer } from "./mail.ts";
import { createAi } from "./ai.ts";
import { createApi } from "./api.ts";
import { startScheduler } from "./scheduler.ts";
import { catchUp } from "./discovery.ts";
import type { Ctx } from "./context.ts";

process.chdir(fileURLToPath(new URL("..", import.meta.url))); // .env and data/ are found however this is started
process.umask(0o077); // the database and keys are readable only by you
if (existsSync(".env")) process.loadEnvFile(".env");
const config = loadConfig(), dist = fileURLToPath(new URL("../dist/", import.meta.url));
const ctx: Ctx = {
  db: openDb(join(config.dataDir, "shortlist.db")), config, now: () => new Date(), fetch: safeFetch, googleFetch: fetch,
  mail: createMailer(config), ai: createAi(config), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), kick: () => {},
};
catchUp(ctx);
const stop = startScheduler(ctx), app = createApi(ctx);
app.use("/assets/*", async (c, next) => { await next(); if (c.res.ok) c.header("cache-control", "public, max-age=31536000, immutable"); });
app.use("*", serveStatic({ root: dist, rewriteRequestPath: (p) => p }));
app.get("*", (c) => existsSync(join(dist, "index.html")) ? c.html(readFileSync(join(dist, "index.html"), "utf8"), 200, { "cache-control": "no-cache" }) : c.text("Run `npm run build` first, then reload.", 503));

const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => console.log(`Shortlist is running at ${config.origin}`));
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { stop(); server.close(); ctx.db.close(); process.exit(0); });
