// Everything that reads or changes your list. The server puts this behind a sign-in (api.ts).
// The browser version runs the same routes inside the page, so nothing here may depend on Node.
import type { Context, Hono } from "hono";
import { isDate } from "../shared/dates.ts";
import type { Settings } from "../shared/model.ts";
import { iso, today, type Ctx } from "./context.ts";
import { all, insert, newId, one, patch, run, type DB } from "./db.ts";
import { UserError, getSettings, saveSettings } from "./settings.ts";
import * as opps from "./opps.ts";
import { nextUp } from "./rank.ts";
import { actOnDiscovery, discoverList, rescore, runDiscovery, worthApplying } from "./discovery.ts";
import { listNotifications } from "./notify.ts";
import { ADAPTERS, sourceFromUrl } from "./sources/index.ts";
import { listSuggestions, resolveSuggestion } from "./gmail.ts";
import { ics } from "./ics.ts";
import { commit, exportCsv, parseCsv, parseXlsx, preview, storeImport, type Mapping } from "./importer.ts";
import { runNow, runStatus } from "./scheduler.ts";

const OPP_TABLES = ["opportunities", "events", "tasks", "links", "contacts", "history", "field_meta", "import_items"];

export const settingsView = (ctx: Ctx) => { const { db, config } = ctx; return {
    settings: getSettings(db), runs: runStatus(ctx), sources: all(db, "SELECT * FROM sources ORDER BY created_at").map((s) => ({ id: s.id, kind: s.kind, label: s.label, config: JSON.parse(s.config), enabled: !!s.enabled, lastCheckedAt: s.last_checked_at, lastSuccessAt: s.last_success_at, lastError: s.last_error, lastCount: s.last_count })),
    adapters: Object.entries(ADAPTERS).map(([kind, a]) => ({ kind, name: a.name, describe: a.describe, config: a.config })), google: !!config.google, ai: { available: !!ctx.ai, model: config.aiModel }, email: { ready: ctx.mail.ready, label: ctx.mail.label },
    connections: all(db, "SELECT provider,email,connected_at connectedAt,last_success_at lastSuccessAt,last_error lastError FROM connections"),
}; };

export function eraseAll(db: DB) {
  db.transaction(() => { for (const t of ["opportunities", "undo", "discoveries", "sources", "runs", "jobs", "digests", "suggestions", "notifications", "oauth_states", "imports", "settings", "sessions", "account"]) run(db, `DELETE FROM ${t}`); })();
  db.exec("VACUUM");
}
export function showError(e: Error, c: Context) {
  if (e instanceof UserError) return c.json({ error: e.message }, e.status as 400);
  if (e instanceof SyntaxError) return c.json({ error: "That request couldn't be read." }, 400);
  console.error(`${c.req.method} ${c.req.path} failed:`, e.name, e.message.slice(0, 200)); // never bodies, headers, or query strings
  return c.json({ error: "Something went wrong. Your data is safe. Try again." }, 500);
}

export function dataRoutes(app: Hono, ctx: Ctx) {
  const { db } = ctx;
  // ----- home -----
  app.get("/api/home", (c) => c.json({
    today: today(ctx), nextUp: nextUp(opps.loadItems(ctx), today(ctx)), worth: worthApplying(ctx, 9), agenda: opps.agenda(ctx), suggestions: listSuggestions(ctx).length,
    library: one(db, "SELECT COUNT(*) n FROM opportunities WHERE archived_at IS NULL")!.n, profileReady: !!getSettings(db).profile.year,
    sourceIssues: one(db, "SELECT COUNT(*) n FROM sources WHERE enabled=1 AND last_error IS NOT NULL")!.n, runs: runStatus(ctx).discovery,
  }));
  app.get("/api/queue", (c) => c.json({ today: today(ctx), items: worthApplying(ctx, 25, true) }));
  app.get("/api/calendar", (c) => {
    const from = c.req.query("from"), to = c.req.query("to");
    if (!isDate(from) || !isDate(to)) throw new UserError("Pick a valid range.");
    return c.json({ today: today(ctx), items: opps.calendar(ctx, from, to) });
  });

  // ----- opportunities -----
  app.get("/api/opportunities", (c) => c.json({ ...opps.listGroups(ctx, c.req.query()), today: today(ctx) }));
  app.get("/api/opportunities/ids", (c) => c.json(opps.listIds(ctx, c.req.query())));
  app.get("/api/facets", (c) => c.json(opps.facets(ctx)));
  app.post("/api/quick-add", async (c) => c.json(opps.quickAdd(ctx, await body(c))));
  app.get("/api/opportunities/:id", (c) => c.json(opps.detail(ctx, c.req.param("id"))));
  app.patch("/api/opportunities/:id", async (c) => {
    const id = c.req.param("id"), b = await body(c);
    opps.mustGet(db, id);
    const label = b.snoozedUntil ? "Snoozed" : b.priority === "starred" ? "Starred" : "Saved changes";
    return c.json(opps.withUndo(ctx, label, { opps: [id] }, () => opps.updateOpp(ctx, id, b)));
  });
  app.post("/api/opportunities/:id/extract", (c) => {
    const o = opps.mustGet(db, c.req.param("id"));
    if (!o.url) throw new UserError("Add a link first.");
    opps.enqueueExtraction(ctx, o.id); ctx.kick();
    return c.json({ ok: true });
  });
  app.post("/api/opportunities/:id/confirm-field", async (c) => {
    const { field } = await body(c);
    run(db, "UPDATE field_meta SET confirmed=1 WHERE opportunity_id=? AND field=?", c.req.param("id"), String(field));
    return c.json({ ok: true });
  });
  app.delete("/api/opportunities/:id", (c) => {
    const o = opps.mustGet(db, c.req.param("id"));
    if (!o.archived_at) throw new UserError("Delete it from your list first.");
    run(db, "DELETE FROM opportunities WHERE id=?", o.id);
    return c.json({ ok: true });
  });
  app.post("/api/bulk", async (c) => {
    const b = await body(c), ids = [...new Set((b.ids ?? []).map(String))].slice(0, 5000) as string[];
    if (!ids.length) throw new UserError("Select at least one item.");
    const n = ids.length === 1 ? "" : ` ${ids.length} items`;
    const labels: Record<string, string> = { status: `Moved${n}`, archive: `Deleted${n}`, purge: `Deleted${n}`, restore: `Restored${n}`, tag: `Tagged${n}`, priority: `Updated${n}`, snooze: `Snoozed${n}` };
    if (!labels[b.action]) throw new UserError("That action isn't available.");
    if (b.action === "purge") { // only from the Deleted page, and for good
      const marks = ids.map(() => "?").join(","), r = db.prepare(`DELETE FROM opportunities WHERE archived_at IS NOT NULL AND id IN (${marks})`).run(...ids);
      if (!r.changes) throw new UserError("Delete it from your list first.");
      return c.json({ ok: true, deleted: r.changes });
    }
    return c.json(opps.withUndo(ctx, labels[b.action]!, { opps: ids }, () => { for (const id of ids) {
      if (b.action === "status") opps.setStatus(ctx, id, opps.checkStatus(b.status), { appliedOn: b.appliedOn, appliedUnknown: b.appliedUnknown });
      else if (b.action === "archive" || b.action === "restore") opps.setArchived(ctx, id, b.action === "archive");
      else if (b.action === "tag") opps.updateOpp(ctx, id, { tags: [...JSON.parse(opps.mustGet(db, id).tags), String(b.tag ?? "")] });
      else if (b.action === "priority") opps.updateOpp(ctx, id, { priority: b.priority });
      else opps.updateOpp(ctx, id, { snoozedUntil: b.until });
    } }));
  });
  app.post("/api/undo/:id", (c) => c.json(opps.undo(ctx, c.req.param("id"))));

  app.post("/api/opportunities/:id/tasks", async (c) => { const id = c.req.param("id"), b = await body(c); return c.json(opps.withUndo(ctx, b.done ? "Done" : "Saved task", { opps: [id] }, () => { opps.saveTask(ctx, id, b); })); });
  app.post("/api/opportunities/:id/events", async (c) => { const id = c.req.param("id"), b = await body(c); return c.json(opps.withUndo(ctx, b.done ? "Done" : "Saved date", { opps: [id] }, () => { opps.saveEvent(ctx, id, { ...b, confirmed: b.confirmed ?? (b.id ? undefined : true), source: undefined }); })); });
  app.post("/api/opportunities/:id/nudge", async (c) => { const id = c.req.param("id"), { action } = await body(c); return c.json(opps.withUndo(ctx, action === "done" ? "Followed up" : action === "later" ? "Reminder set" : "No follow-up needed", { opps: [id] }, () => opps.answerNudge(ctx, id, String(action)))); });
  app.post("/api/opportunities/:id/links", async (c) => {
    const id = c.req.param("id"), b = await body(c), url = opps.webUrl(String(b.url ?? ""));
    const kind = ["draft", "resume", "transcript", "source", "other"].includes(b.kind) ? b.kind : "other";
    return c.json(opps.withUndo(ctx, "Added link", { opps: [id] }, () => { opps.mustGet(db, id); insert(db, "links", { id: newId(), opportunity_id: id, label: String(b.label || new URL(url).hostname).slice(0, 150), url, kind, created_at: iso(ctx) }); }));
  });
  app.post("/api/opportunities/:id/contacts", async (c) => {
    const id = c.req.param("id"), b = await body(c);
    if (!String(b.name ?? "").trim()) throw new UserError("Add a name.");
    return c.json(opps.withUndo(ctx, "Added contact", { opps: [id] }, () => { opps.mustGet(db, id); insert(db, "contacts", { id: newId(), opportunity_id: id, name: String(b.name).slice(0, 150), role: String(b.role ?? "").slice(0, 150), email: String(b.email ?? "").slice(0, 200), created_at: iso(ctx) }); }));
  });
  app.post("/api/opportunities/:id/log", async (c) => {
    const id = c.req.param("id"), text = String((await body(c)).text ?? "").trim().slice(0, 1000);
    if (!text) throw new UserError("Write a short note first.");
    opps.mustGet(db, id); opps.log(ctx, id, "contact", text);
    return c.json({ ok: true });
  });
  app.delete("/api/opportunities/:id/:child/:cid", (c) => {
    const { id, child, cid } = c.req.param(), names: Record<string, string> = { tasks: "Removed task", events: "Removed date", links: "Removed link", contacts: "Removed contact" };
    if (!names[child]) throw new UserError("Not found.", 404);
    return c.json(opps.withUndo(ctx, names[child]!, { opps: [id] }, () => { run(db, `DELETE FROM ${child} WHERE id=? AND opportunity_id=?`, cid, id); }));
  });

  // ----- discover, updates, notifications -----
  app.get("/api/discover", (c) => { const q = c.req.query(); return c.json({ ...discoverList(ctx, { ...q, offset: Number(q.offset) || 0, limit: Number(q.limit) || 20 }), today: today(ctx), runs: runStatus(ctx).discovery }); });
  app.post("/api/discover/:id", async (c) => { const b = await body(c); return c.json(actOnDiscovery(ctx, c.req.param("id"), String(b.action), b.until)); });
  app.get("/api/suggestions", (c) => c.json(listSuggestions(ctx)));
  app.post("/api/suggestions/:id", async (c) => { const b = await body(c); if (b.status) opps.checkStatus(b.status); return c.json(resolveSuggestion(ctx, c.req.param("id"), b)); });
  app.get("/api/notifications", (c) => c.json(listNotifications(ctx)));
  app.post("/api/notifications", async (c) => {
    const b = await body(c), ids = (b.ids ?? []).map(String).slice(0, 200), set = { read: "read_at=COALESCE(read_at,?)", dismiss: "dismissed_at=?", snooze: "snoozed_until=?" }[b.action as "read"];
    if (!set || (b.action === "snooze" && !isDate(b.until))) throw new UserError("That action isn't available.");
    for (const id of ids) run(db, `UPDATE notifications SET ${set} WHERE id=?`, b.action === "snooze" ? b.until : iso(ctx), id);
    return c.json({ ok: true });
  });

  // ----- settings, sources, runs -----
  app.get("/api/settings", (c) => c.json(settingsView(ctx)));
  app.patch("/api/settings", async (c) => { const b = (await body(c)) as Partial<Settings>; saveSettings(db, b); if (b.profile || b.timezone) rescore(ctx); return c.json(settingsView(ctx)); });
  app.post("/api/sources", async (c) => {
    const b = await body(c);
    let kind = String(b.kind ?? ""), conf: Record<string, string> = b.config ?? {}, label = String(b.label ?? "").trim();
    if (b.url) { const s = sourceFromUrl(opps.webUrl(String(b.url))); if (!s) throw new UserError("That link couldn't be used as a source."); kind = s.kind; conf = s.config; label ||= s.label; }
    const a = ADAPTERS[kind];
    if (!a) throw new UserError("That source type isn't supported.");
    conf = Object.fromEntries(a.config.map((f) => [f.key, String(conf[f.key] ?? "").trim()]).filter(([, v]) => v));
    if (conf.url) conf.url = opps.webUrl(conf.url);
    if (kind !== "simplify" && a.config.length && !Object.keys(conf).length) throw new UserError(`Fill in ${a.config[0]!.label.toLowerCase()}.`);
    if (one(db, "SELECT 1 FROM sources WHERE kind=? AND config=?", kind, JSON.stringify(conf))) throw new UserError("You're already checking that source.");
    const id = newId();
    insert(db, "sources", { id, kind, label: (label || conf.query || a.name).slice(0, 100), config: JSON.stringify(conf), created_at: iso(ctx) });
    const r = await runDiscovery(ctx, id); // try it now, so a mistake shows up right away
    const name = one(db, "SELECT label FROM sources WHERE id=?", id)!.label;
    return c.json({ ...settingsView(ctx), result: r.failed.length || r.checked ? r.text : `Added ${name}. It has no internships listed right now, and it's checked every day` });
  });
  app.patch("/api/sources/:id", async (c) => { const b = await body(c); patch(db, "sources", c.req.param("id"), { ...(typeof b.enabled === "boolean" && { enabled: b.enabled ? 1 : 0 }), ...(b.label && { label: String(b.label).slice(0, 100) }) }); return c.json(settingsView(ctx)); });
  app.delete("/api/sources/:id", (c) => { run(db, "DELETE FROM sources WHERE id=?", c.req.param("id")); return c.json(settingsView(ctx)); });
  app.post("/api/run/:kind", async (c) => {
    const k = c.req.param("kind");
    if (k !== "discovery" && k !== "gmail") throw new UserError("Not found.", 404);
    const wait = runNow(ctx, k); // a full check takes a minute or more, so answer now and let the page follow along
    const quick = await Promise.race([wait, new Promise<null>((r) => setTimeout(() => r(null), 800))]);
    wait.catch(() => {});
    return c.json({ started: true, result: quick });
  });

  // ----- import, export, delete -----
  app.post("/api/import/file", async (c) => {
    const f = (await c.req.parseBody()).file;
    if (!(f instanceof File)) throw new UserError("Choose a CSV or Excel file.");
    const buf = new Uint8Array(await f.arrayBuffer()), zip = buf[0] === 0x50 && buf[1] === 0x4b;
    let tables;
    try { tables = zip ? parseXlsx(buf) : [{ name: f.name.replace(/\.\w+$/, ""), rows: parseCsv(new TextDecoder().decode(buf)) }].filter((t) => t.rows.length); }
    catch (e) { if (e instanceof UserError) throw e; throw new UserError("That file couldn't be read. Export it again as .xlsx or .csv."); }
    return c.json(storeImport(ctx, f.name, tables));
  });
  app.post("/api/import/:id/preview", async (c) => {
    const imp = one(db, "SELECT name, tables FROM imports WHERE id=?", c.req.param("id"));
    if (!imp) throw new UserError("That import has expired. Upload the file again.", 404);
    return c.json(preview(ctx, JSON.parse(imp.tables), (await body(c)).mappings as Mapping[], imp.name));
  });
  app.post("/api/import/:id/commit", async (c) => { const b = await body(c), sum = commit(ctx, c.req.param("id"), b.mappings, b.choices ?? {}); rescore(ctx); return c.json(sum); });
  app.get("/api/export/:what", (c) => {
    const w = c.req.param("what"), name = `shortlist-${w.replace(/\..*/, "")}-${today(ctx)}`;
    if (w === "opportunities.csv" || w === "calendar.csv") return c.body("\ufeff" + exportCsv(ctx, w.split(".")[0]!), 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` });
    if (w === "calendar.ics") {
      const id = c.req.query("id"), file = ics(ctx, id);
      if (!file) throw new UserError(id ? "That date isn't coming up anymore." : "There are no dates ahead to add.", 404);
      return c.body(file, 200, { "content-type": "text/calendar; charset=utf-8", "content-disposition": `attachment; filename="${name}.ics"` });
    }
    if (w !== "everything.json") throw new UserError("Not found.", 404);
    const out = Object.fromEntries([...OPP_TABLES, "discoveries", "sources", "suggestions"].map((t) => [t, all(db, `SELECT * FROM ${t}`)]));
    return c.body(JSON.stringify({ exportedAt: iso(ctx), settings: getSettings(db), ...out }, null, 1), 200, { "content-type": "application/json", "content-disposition": `attachment; filename="${name}.json"` });
  });
}
/** Request bodies are checked field by field where they're used. This only guarantees an object. */
export async function body(c: Context): Promise<any> {
  const b: unknown = await c.req.json();
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new UserError("That request couldn't be read.");
  return b;
}
