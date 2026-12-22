import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { iso, type Ctx } from "./context.ts";
import { insert, one, run } from "./db.ts";
import { checkPassword, hashPassword, sameSecret, sha256, token } from "./crypto.ts";
import { UserError, saveSettings } from "./settings.ts";
import { seedSources } from "./discovery.ts";
import { buildDigest, finishVerify, startVerify } from "./digest.ts";
import { disconnect, finishConnect, isProvider, startConnect } from "./google.ts";
import { readGoogleSheet, storeImport } from "./importer.ts";
import { runNow, tick } from "./scheduler.ts";
import { body, dataRoutes, eraseAll, settingsView, showError } from "./routes.ts";

const COOKIE = "shortlist_session", SESSION_DAYS = 30;

export function createApi(ctx: Ctx) {
  const { db, config } = ctx, app = new Hono(), secure = config.origin.startsWith("https://");
  const allowed = new Set([new URL(config.origin).host, ...(config.host === "127.0.0.1" ? [`localhost:${config.port}`, `127.0.0.1:${config.port}`] : [])]);
  const failures = new Map<string, { n: number; until: number }>();

  app.use("*", secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", "data:"], frameSrc: ["'self'"], frameAncestors: ["'self'"], objectSrc: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"] },
    xFrameOptions: "SAMEORIGIN", referrerPolicy: "no-referrer", strictTransportSecurity: secure ? "max-age=31536000" : false,
  }));
  app.use("/api/*", async (c, next) => {
    // A known Host blocks DNS rebinding. A matching Origin on writes blocks cross-site requests.
    if (!allowed.has(c.req.header("host") ?? "") && !allowed.has(new URL(c.req.url).host)) return c.json({ error: "Unknown host." }, 421);
    if (!["GET", "HEAD"].includes(c.req.method) && c.req.path !== "/api/cron") {
      const o = c.req.header("origin");
      if (!o || !allowed.has(safeHost(o))) return c.json({ error: "This request came from another site." }, 403);
    }
    c.header("cache-control", "no-store");
    await next();
  });
  app.use("/api/*", bodyLimit({ maxSize: 15_000_000, onError: (c) => c.json({ error: "That file is too large. The limit is 15 MB." }, 413) }));
  app.onError(showError);

  const authed = (c: Context) => { const t = getCookie(c, COOKIE); return !!t && !!one(db, "SELECT 1 FROM sessions WHERE token_hash=? AND expires_at>?", sha256(t), iso(ctx)); };
  const login = (c: Context) => {
    const t = token();
    run(db, "DELETE FROM sessions WHERE expires_at<?", iso(ctx));
    insert(db, "sessions", { token_hash: sha256(t), created_at: iso(ctx), expires_at: new Date(ctx.now().getTime() + SESSION_DAYS * 864e5).toISOString() });
    setCookie(c, COOKIE, t, { httpOnly: true, sameSite: "Lax", secure, path: "/", maxAge: SESSION_DAYS * 86400 });
  };
  const throttle = () => { const f = failures.get("login"); if (f && f.until > Date.now()) throw new UserError("Too many tries. Wait a minute and try again.", 429); };
  const failed = () => { const f = failures.get("login") ?? { n: 0, until: 0 }; f.n++; if (f.n >= 5) f.until = Date.now() + Math.min(60_000 * 2 ** (f.n - 5), 15 * 60_000); failures.set("login", f); };

  app.get("/api/session", (c) => c.json({ signedIn: authed(c), needsSetup: !one(db, "SELECT 1 FROM account"), needsCode: !!config.setupCode, demo: config.demo }));
  app.post("/api/setup", async (c) => {
    throttle();
    const b = await body(c);
    if (one(db, "SELECT 1 FROM account")) throw new UserError("This app already has an account.", 409);
    if (config.setupCode && !sameSecret(String(b.code ?? ""), config.setupCode)) { failed(); throw new UserError("That setup code doesn't match.", 403); }
    if (typeof b.password !== "string" || b.password.length < 10) throw new UserError("Use at least 10 characters.");
    const hash = await hashPassword(b.password);
    if (!run(db, "INSERT OR IGNORE INTO account VALUES (1,?,?)", hash, iso(ctx)).changes) throw new UserError("This app already has an account.", 409);
    if (typeof b.timezone === "string") try { saveSettings(db, { timezone: b.timezone }); } catch { /* keep the default */ }
    seedSources(ctx);
    login(c); ctx.kick();
    return c.json({ ok: true });
  });
  app.post("/api/login", async (c) => {
    throttle();
    const b = await body(c), a = one(db, "SELECT * FROM account");
    if (!a || !(await checkPassword(String(b.password ?? ""), a.password_hash))) { failed(); throw new UserError("That password isn't right.", 401); }
    failures.clear(); login(c);
    return c.json({ ok: true });
  });
  // For an outside scheduler. The key lives in a header so it never lands in access logs.
  app.post("/api/cron", async (c) => {
    if (!config.cronSecret || !sameSecret(c.req.header("authorization") ?? "", `Bearer ${config.cronSecret}`)) return c.json({ error: "Not allowed." }, 401);
    void tick(ctx);
    return c.json({ ok: true });
  });

  // Everything below needs the account's session.
  app.use("/api/*", async (c, next) => { if (!authed(c)) return c.json({ error: "Sign in to continue." }, 401); await next(); });
  app.post("/api/logout", (c) => { run(db, "DELETE FROM sessions WHERE token_hash=?", sha256(getCookie(c, COOKIE) ?? "")); deleteCookie(c, COOKIE, { path: "/" }); return c.json({ ok: true }); });
  app.post("/api/password", async (c) => {
    throttle();
    const b = await body(c), a = one(db, "SELECT * FROM account")!;
    if (!(await checkPassword(String(b.current ?? ""), a.password_hash))) { failed(); throw new UserError("Your current password isn't right."); }
    if (typeof b.next !== "string" || b.next.length < 10) throw new UserError("Use at least 10 characters.");
    run(db, "UPDATE account SET password_hash=?", await hashPassword(b.next)); run(db, "DELETE FROM sessions"); login(c);
    return c.json({ ok: true });
  });

  dataRoutes(app, ctx);

  // ----- email digest -----
  app.get("/api/digest/preview", (c) => { const d = buildDigest(ctx); return c.json({ subject: d.subject, html: d.html }); });
  app.post("/api/digest/verify", async (c) => { await startVerify(ctx, String((await body(c)).address ?? "").trim()); return c.json({ ok: true }); });
  app.post("/api/digest/confirm", async (c) => { finishVerify(ctx, String((await body(c)).code ?? "")); return c.json(settingsView(ctx)); });

  // ----- google -----
  app.post("/api/google/:provider/connect", (c) => { const p = c.req.param("provider"); if (!isProvider(p)) throw new UserError("Not found.", 404); return c.json({ url: startConnect(ctx, p) }); });
  app.delete("/api/google/:provider", async (c) => { const p = c.req.param("provider"); if (!isProvider(p)) throw new UserError("Not found.", 404); await disconnect(ctx, p); return c.json(settingsView(ctx)); });
  app.get("/api/google/callback", async (c) => {
    try {
      const p = await finishConnect(ctx, c.req.query("state") ?? "", c.req.query("code") ?? "");
      if (p === "gmail") void runNow(ctx, "gmail").catch(() => {});
      return c.redirect(p === "gmail" ? "/settings/gmail?connected=1" : "/import?connected=1");
    } catch (e) { return c.redirect(`/settings/gmail?problem=${encodeURIComponent(e instanceof UserError ? e.message : "Google didn't finish connecting. Try again.")}`); }
  });

  // ----- the rest of import and account -----
  app.post("/api/import/sheet", async (c) => { const s = await readGoogleSheet(ctx, String((await body(c)).url ?? "")); return c.json(storeImport(ctx, s.name, s.tables)); });
  app.post("/api/delete-everything", async (c) => {
    throttle();
    if (!(await checkPassword(String((await body(c)).password ?? ""), one(db, "SELECT * FROM account")!.password_hash))) { failed(); throw new UserError("That password isn't right."); }
    for (const p of ["gmail", "sheets"] as const) await disconnect(ctx, p);
    eraseAll(db);
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });
  app.all("/api/*", (c) => c.json({ error: "Not found." }, 404));
  return app;
}
const safeHost = (o: string) => { try { return new URL(o).host; } catch { return ""; } };
