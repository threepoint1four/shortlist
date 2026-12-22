// Keeps your list the same on every device through one JSON file in your own private GitHub repository.
// Each device remembers the last version it agreed on. Comparing that with what's here and what's there shows
// who changed what, so edits made on two devices are combined instead of one replacing the other.
import { all, newId, one, run, type DB, type Row } from "../../../server/db.ts";
import { UserError, getRaw, setRaw } from "../../../server/settings.ts";
import { DEFAULT_SOURCES } from "../../../server/discovery.ts";

export type Rows = Record<string, Row>;
export type Snapshot = Record<string, Rows>;
export interface SyncState { repo: string; token: string; sha: string | null; rev: number; at: string | null; error: string | null }
interface Remote { rev: number; sha: string; tables: Snapshot }
const FILE = "shortlist.json", FORMAT = 1;

/** Settled by each device for itself, so they aren't worth sending. */
const LOCAL = new Set(["watch_hash", "watch_checked_at", "watch_error", "last_checked_at", "last_success_at", "last_error", "last_count"]);
const SEEN = ["id", "posting_key", "role_key", "org_key", "title", "organization", "category", "type", "season", "url", "state", "snoozed_until", "feedback", "opportunity_id", "first_seen_at"];
const sourceKey = (kind: string, config: Row) => `${kind}|${config.board ?? JSON.stringify(config)}`, STARTERS = new Set(DEFAULT_SOURCES.map((s) => sourceKey(s.kind, s.config)));
const TABLES: { name: string; key: (r: Row) => string; sql?: string }[] = [
  { name: "opportunities", key: (r) => r.id },
  ...["events", "tasks", "links", "contacts"].map((name) => ({ name, key: (r: Row) => r.id as string })),
  { name: "field_meta", key: (r) => `${r.opportunity_id}|${r.field}` },
  { name: "history", key: (r) => `${r.opportunity_id}|${r.at}|${r.kind}|${r.text}`, sql: "SELECT opportunity_id, kind, text, from_status, to_status, source, at FROM history ORDER BY id" },
  { name: "import_items", key: (r) => r.source_key },
  { name: "sources", key: (r) => sourceKey(r.kind, JSON.parse(r.config)), sql: "SELECT kind, label, config, enabled, created_at FROM sources" }, // no id, since each device makes its own
  // Only listings you've acted on. The rest come from the daily file.
  { name: "discoveries", key: (r) => r.id, sql: `SELECT ${SEEN.join(",")} FROM discoveries WHERE state NOT IN ('new','gone') OR feedback<>''` },
];

export function snapshot(db: DB): Snapshot {
  const out: Snapshot = {};
  for (const t of TABLES) {
    const rows: Rows = {};
    for (const r of all(db, t.sql ?? `SELECT * FROM ${t.name}`)) { for (const k of LOCAL) delete r[k]; rows[t.key(r)] = r; }
    out[t.name] = rows;
  }
  // Settings merge one by one, so changing your interests on one device and reminders on another keeps both.
  const s = one(db, "SELECT value FROM settings WHERE key='settings'"), flat: Rows = {};
  if (s) for (const [k, v] of Object.entries(JSON.parse(s.value) as Row)) {
    if (k === "profile" || k === "digest") for (const [j, w] of Object.entries(v as Row)) flat[`${k}.${j}`] = { value: JSON.stringify(w) };
    else flat[k] = { value: JSON.stringify(v) };
  }
  out.settings = flat;
  return out;
}

const sorted = (o: Row) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
const line = (r: Row | undefined) => (r ? JSON.stringify(sorted(r)) : "");
export const same = (a: Snapshot, b: Snapshot) => write(a) === write(b);
/** One record per line, in a steady order, so the repository's history reads as a list of changes. */
export const write = (s: Snapshot) => `{\n${Object.keys(s).sort().map((t) => ` ${JSON.stringify(t)}: {${Object.keys(s[t]!).sort().map((k) => `\n  ${JSON.stringify(k)}: ${line(s[t]![k])}`).join(",")}\n }`).join(",\n")}\n}`;

/** `base` is the last version both sides agreed on, or null the first time a device connects. */
export function merge(base: Snapshot | null, mine: Snapshot, theirs: Snapshot): Snapshot {
  // A new device starts with every built-in source. Those count as already agreed, so ones you removed elsewhere go away here too.
  if (!base && Object.keys(theirs.sources ?? {}).length) base = { sources: Object.fromEntries(Object.entries(mine.sources ?? {}).filter(([k]) => STARTERS.has(k))) };
  const out: Snapshot = {};
  for (const t of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const b = base?.[t] ?? {}, m = mine[t] ?? {}, r = theirs[t] ?? {}, rows: Rows = (out[t] = {});
    for (const k of new Set([...Object.keys(m), ...Object.keys(r)])) {
      const was = b[k], a = m[k], c = r[k], A = line(a), C = line(c), W = line(was);
      if (A === C) rows[k] = a!;
      else if (!a) { if (!was || C !== W) rows[k] = c!; }        // new there, or deleted here but edited there since: keep it
      else if (!c) { if (!was || A !== W) rows[k] = a; }         // new here, or deleted there but edited here since: keep it
      else if (A === W) rows[k] = c;
      else if (C === W) rows[k] = a;
      else { // both changed: take each side's own edits, and the later one where they collide
        const [x0, y0] = [a.updated_at ?? a.checked_at, c.updated_at ?? c.checked_at], later = x0 && y0 && x0 !== y0 ? (x0 > y0 ? a : c) : was ? a : c;
        rows[k] = Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(c)])].map((f) => { const w = was?.[f] ?? null, x = a[f] ?? null, y = c[f] ?? null; return [f, x === y ? x : was && x === w ? y : was && y === w ? x : (later[f] ?? null)]; }));
      }
    }
  }
  const kept = out.opportunities ?? {};
  for (const t of ["events", "tasks", "links", "contacts", "field_meta", "history", "import_items"]) for (const [k, r] of Object.entries(out[t] ?? {})) if (!kept[r.opportunity_id]) delete out[t]![k];
  for (const r of Object.values(out.discoveries ?? {})) if (r.opportunity_id && !kept[r.opportunity_id]) r.opportunity_id = null;
  return out;
}

/** Makes the database match, touching only rows that differ. */
export function apply(db: DB, from: Snapshot, to: Snapshot) {
  db.transaction(() => {
    db.exec("PRAGMA defer_foreign_keys = ON");
    for (const { name, key } of TABLES) {
      const cols = new Set(all(db, `SELECT name FROM pragma_table_info('${name}')`).map((c) => c.name as string)), had = from[name] ?? {}, want = to[name] ?? {};
      const changed = Object.keys(want).filter((k) => line(had[k]) !== line(want[k])), dropped = Object.keys(had).filter((k) => !want[k]);
      if (name === "history") { // rewritten per item, because its order is the order it was written in
        const items = new Set([...changed, ...dropped].map((k) => (want[k] ?? had[k])!.opportunity_id as string));
        for (const id of items) { run(db, "DELETE FROM history WHERE opportunity_id=?", id); for (const r of Object.values(want).filter((r) => r.opportunity_id === id).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) put(db, name, r, cols); }
        continue;
      }
      const matching = (r: Row): [string, unknown[]] => (name === "field_meta" ? ["opportunity_id=? AND field=?", [r.opportunity_id, r.field]] : name === "import_items" ? ["source_key=?", [r.source_key]] : name === "sources" ? ["kind=? AND config=?", [r.kind, r.config]] : ["id=?", [r.id]]);
      for (const k of dropped) {
        const [where, args] = matching(had[k]!);
        if (name === "discoveries") run(db, "UPDATE discoveries SET state='new', feedback='', snoozed_until=NULL, opportunity_id=NULL WHERE id=?", had[k]!.id);
        else run(db, `DELETE FROM ${name} WHERE ${where}`, ...args);
      }
      for (const k of changed) {
        const r = want[k]!, [where, args] = matching(had[k] ?? r), old = one(db, `SELECT * FROM ${name} WHERE ${where}`, ...args);
        if (!old) {
          put(db, name, name === "sources" ? { id: newId(), ...r } : name === "discoveries" ? { ...r, checked_at: r.first_seen_at } : r, cols);
          // The daily file may have filed the same posting under another of its listings here.
          if (name === "discoveries") run(db, "UPDATE discoveries SET state=?, feedback=?, snoozed_until=?, opportunity_id=? WHERE state='new' AND id<>? AND (posting_key=? OR (role_key=? AND season=?))", r.state, r.feedback, r.snoozed_until, r.opportunity_id, r.id, r.posting_key, r.role_key, r.season);
          continue;
        }
        const set = Object.keys(r).filter((c) => cols.has(c) && c !== "id" && old[c] !== r[c]);
        if (set.length) run(db, `UPDATE ${name} SET ${set.map((c) => `${c}=?`).join(",")} WHERE ${where}`, ...set.map((c) => r[c]), ...args);
      }
    }
    if (Object.keys(to.settings ?? {}).length && line(from.settings) !== line(to.settings)) {
      const s: Row = {};
      for (const [k, r] of Object.entries(to.settings!)) { const [a, b] = k.split(".") as [string, string?], v = JSON.parse(r.value); if (b) (s[a] ??= {})[b] = v; else s[a] = v; }
      setRaw(db, "settings", s);
    }
  })();
}
function put(db: DB, table: string, r: Row, cols: Set<string>) {
  const use = Object.keys(r).filter((c) => cols.has(c));
  run(db, `INSERT INTO ${table} (${use.join(",")}) VALUES (${use.map(() => "?").join(",")})`, ...use.map((c) => r[c]));
}

// ---------- the private repository ----------

export const getState = (db: DB) => getRaw<SyncState>(db, "sync");
const setState = (db: DB, s: SyncState) => setRaw(db, "sync", s);
export type Http = (url: string, init?: RequestInit) => Promise<Response>;

async function call(http: Http, s: Pick<SyncState, "token">, path: string, init: RequestInit = {}): Promise<Response> {
  let r: Response;
  try { r = await http(`https://api.github.com${path}`, { ...init, cache: "no-store", headers: { accept: "application/vnd.github+json", authorization: `Bearer ${s.token}`, "x-github-api-version": "2022-11-28", ...init.headers } }); }
  catch { throw new UserError("GitHub couldn't be reached. Your changes are saved here and will sync later.", 503); }
  if (r.status === 401) throw new UserError("GitHub no longer accepts this key. It may have expired. Make a new one and connect again.", 400);
  if (r.status === 429 || (r.status === 403 && r.headers.get("x-ratelimit-remaining") === "0")) throw new UserError("GitHub asked to slow down. Syncing will try again soon.", 503);
  return r;
}
/** Your list must never land somewhere public, so this is checked on connecting and again each time the app opens. */
async function checkRepo(http: Http, s: Pick<SyncState, "token" | "repo">) {
  const r = await call(http, s, `/repos/${s.repo}`);
  if (r.status === 404 || r.status === 403) throw new UserError(`This key can't see ${s.repo}. Check the name, and that the key is allowed to use it.`);
  if (!r.ok) throw new UserError(`GitHub answered with an error (${r.status}). Try again later.`, 503);
  const d = await r.json();
  if (d.private !== true) throw new UserError(`${s.repo} is public, so anyone could read your list. Make it private, then connect again.`);
}
const decode = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
const encode = (text: string) => { const b = new TextEncoder().encode(text); let s = ""; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); };

async function pull(http: Http, s: SyncState): Promise<Remote | null> {
  const r = await call(http, s, `/repos/${s.repo}/contents/${FILE}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new UserError(`GitHub answered with an error (${r.status}). Syncing will try again.`, 503);
  const meta = await r.json();
  let text: string;
  if (meta.content) text = decode(meta.content);
  else { const b = await call(http, s, `/repos/${s.repo}/git/blobs/${meta.sha}`); if (!b.ok) throw new UserError(`GitHub answered with an error (${b.status}). Syncing will try again.`, 503); text = decode((await b.json()).content); } // files over 1 MB
  let d: { app?: string; format?: number; rev?: number; tables?: Snapshot };
  try { d = JSON.parse(text); } catch { throw new UserError(`${FILE} in your repository can't be read. Restore an earlier version of it on GitHub, or delete it to start from this device.`); }
  if (d.app !== "shortlist" || !d.tables) throw new UserError(`${FILE} in your repository isn't a Shortlist file, so it was left alone.`);
  if ((d.format ?? 0) > FORMAT) throw new UserError("Another device has a newer version of Shortlist. Reload this page to update, then sync.");
  return { rev: d.rev ?? 0, sha: meta.sha, tables: d.tables };
}
async function push(http: Http, s: SyncState, rev: number, tables: Snapshot, sha: string | null): Promise<string | null> {
  const text = `{"app":"shortlist","format":${FORMAT},"rev":${rev},"tables":${write(tables)}}\n`;
  const r = await call(http, s, `/repos/${s.repo}/contents/${FILE}`, { method: "PUT", body: JSON.stringify({ message: "Update my list", content: encode(text), ...(sha && { sha }) }) });
  if (r.status === 409 || r.status === 422) return null; // another device got there first
  if (r.status === 403 || r.status === 404) throw new UserError("This key can read your repository but can't save to it. Make one with Contents set to Read and write.");
  if (!r.ok) throw new UserError(`GitHub answered with an error (${r.status}). Syncing will try again.`, 503);
  return (await r.json()).content.sha;
}

export interface SyncResult { changed: boolean; sent: boolean }
const checked = new Set<string>();
/** One exchange with the repository. Safe to call at any time: with nothing new on either side it changes nothing. */
export async function sync(db: DB, http: Http, now: () => Date, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<SyncResult> {
  const start = getState(db);
  if (!start) return { changed: false, sent: false };
  const note = (x: Partial<SyncState>) => { const s = getState(db); if (s && s.token === start.token && s.repo === start.repo) setState(db, { ...s, ...x }); };
  try {
    if (!checked.has(start.token + start.repo)) { await checkRepo(http, start); checked.add(start.token + start.repo); }
    let changed = false;
    for (let round = 0; round < 6; round++) {
      const remote = await pull(http, start), s = getState(db);
      if (!s || s.token !== start.token) return { changed, sent: false }; // disconnected meanwhile
      // GitHub can briefly answer with a version older than the one just saved. Merging that would undo recent work.
      // One that stays older is a version you restored on GitHub yourself, so in the end it is taken as it is.
      if (remote && remote.rev < s.rev && round < 4) { await wait(1500 * (round + 1)); continue; }
      // From here to the end of apply nothing else can run, so no edit slips in between.
      const base = getRaw<Snapshot>(db, "sync_base"), mine = snapshot(db), next = remote ? merge(base, mine, remote.tables) : mine;
      if (!same(mine, next)) { apply(db, mine, next); changed = true; }
      if (remote && same(next, remote.tables)) {
        setRaw(db, "sync_base", next); note({ sha: remote.sha, rev: remote.rev, at: now().toISOString(), error: null });
        return { changed, sent: false };
      }
      const rev = Math.max(remote?.rev ?? 0, s.rev) + 1, sha = await push(http, s, rev, next, remote?.sha ?? null);
      if (!sha) { await wait(400 * (round + 1)); continue; }
      if (getState(db)?.token === start.token) { setRaw(db, "sync_base", next); note({ sha, rev, at: now().toISOString(), error: null }); }
      return { changed, sent: true };
    }
    throw new UserError("Another device is saving at the same time. Syncing will try again shortly.", 503);
  } catch (e) { note({ error: e instanceof UserError ? e.message : "Syncing didn't finish. It will try again." }); throw e; }
}
export async function connect(db: DB, http: Http, now: () => Date, repo: string, token: string) {
  repo = repo.trim().replace(/^https?:\/\/github\.com\//, "").replace(/(\.git)?\/*$/, ""); token = token.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new UserError("Write the repository as name/repository.");
  if (!/^[\w-]{20,}$/.test(token)) throw new UserError("That doesn't look like a GitHub key. Copy it again from GitHub.");
  await checkRepo(http, { repo, token }); checked.add(token + repo);
  const old = getState(db);
  if (old?.repo !== repo) run(db, "DELETE FROM settings WHERE key='sync_base'"); // another repository has no shared past with this device
  setState(db, { repo, token, sha: null, rev: old?.repo === repo ? old.rev : 0, at: null, error: null });
  return sync(db, http, now);
}
export const disconnect = (db: DB) => run(db, "DELETE FROM settings WHERE key IN ('sync','sync_base')");

/** Reads the "Everything" file from Shortlist on a Mac, or from another browser. */
export function fromExport(d: Row): Snapshot {
  if (!Array.isArray(d?.opportunities) || !d.settings) throw new UserError("That isn't a Shortlist export. In Shortlist on your Mac, open Settings, Data and account, and choose Everything (JSON).");
  const out: Snapshot = {};
  for (const t of TABLES) out[t.name] = Object.fromEntries(((d[t.name] ?? []) as Row[]).filter((r) => t.name !== "discoveries" || !["new", "gone"].includes(r.state) || r.feedback).map((r) => {
    const x = t.name === "discoveries" ? Object.fromEntries(SEEN.map((c) => [c, r[c] ?? null])) : { ...r };
    for (const k of LOCAL) delete x[k];
    if (t.name === "history" || t.name === "sources") delete x.id;
    return [t.key(x), x];
  }));
  out.settings = {};
  for (const [k, v] of Object.entries(d.settings as Row)) if (k === "profile" || k === "digest") for (const [j, w] of Object.entries(v as Row)) out.settings[`${k}.${j}`] = { value: JSON.stringify(w) }; else out.settings[k] = { value: JSON.stringify(v) };
  return out;
}
/** Adds an export to what's already here. Bringing in the same file twice changes nothing the second time. */
export function restore(db: DB, d: Row) {
  const mine = snapshot(db), next = merge(null, mine, fromExport(d)), had = Object.keys(mine.opportunities!).length;
  apply(db, mine, next);
  return { items: Object.keys(next.opportunities!).length - had, total: Object.keys(next.opportunities!).length };
}
