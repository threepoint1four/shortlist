// Makes the browser's SQLite answer the same calls as the server's (better-sqlite3), so both run the same code.
import type { Database as Raw, PreparedStatement } from "@sqlite.org/sqlite-wasm";
import type { DB, Row } from "../../../server/db.ts";

const KEEP = 300; // compiled statements to hold on to
export function wrap(raw: Raw): DB {
  const ready = new Map<string, { s: PreparedStatement; names: Map<string, number> }>();
  let depth = 0;
  const compile = (sql: string) => {
    const hit = ready.get(sql);
    if (hit) { ready.delete(sql); ready.set(sql, hit); return hit; }
    if (ready.size >= KEEP) { const [old, x] = ready.entries().next().value!; x.s.finalize(); ready.delete(old); }
    const made = { s: raw.prepare(sql), names: new Map<string, number>() };
    ready.set(sql, made);
    return made;
  };
  const plain = (v: unknown) => (v === undefined ? null : v) as never;
  const using = <T,>(sql: string, args: unknown[], work: (s: PreparedStatement) => T): T => {
    const { s, names } = compile(sql), named = args.length === 1 && args[0] !== null && typeof args[0] === "object" && !(args[0] instanceof Uint8Array);
    try {
      if (named) for (const [k, v] of Object.entries(args[0] as Row)) {
        if (!names.has(k)) names.set(k, s.getParamIndex(`@${k}`) ?? 0);
        if (names.get(k)) s.bind(names.get(k)!, plain(v));
      } else args.forEach((v, i) => s.bind(i + 1, plain(v)));
      return work(s);
    } finally { s.reset(); s.clearBindings(); }
  };
  const read = (s: PreparedStatement, max: number) => {
    const out: Row[] = [];
    let cols: string[] | null = null;
    while (out.length < max && s.step()) { cols ??= s.getColumnNames(); const v = s.get([]) as unknown[], r: Row = {}; for (let i = 0; i < cols.length; i++) r[cols[i]!] = v[i]; out.push(r); }
    return out;
  };
  const db = {
    prepare: (sql: string) => ({
      all: (...a: unknown[]) => using(sql, a, (s) => read(s, Infinity)),
      get: (...a: unknown[]) => using(sql, a, (s) => read(s, 1)[0]),
      run: (...a: unknown[]) => using(sql, a, (s) => { const before = raw.changes(true); while (s.step()); return { changes: Number(raw.changes(true)) - Number(before) ? Number(raw.changes()) : 0, lastInsertRowid: 0 }; }),
    }),
    exec: (sql: string) => { raw.exec(sql); return db; },
    pragma: (text: string) => raw.exec(`PRAGMA ${text}`),
    transaction: (work: (...a: unknown[]) => unknown) => (...a: unknown[]) => {
      const mark = `t${depth}`;
      raw.exec(depth ? `SAVEPOINT ${mark}` : "BEGIN"); depth++;
      try { const r = work(...a); depth--; raw.exec(depth ? `RELEASE ${mark}` : "COMMIT"); return r; }
      catch (e) { depth = Math.min(depth, Number(mark.slice(1))); raw.exec(depth ? `ROLLBACK TO ${mark}; RELEASE ${mark}` : "ROLLBACK"); throw e; }
    },
    close: () => { for (const x of ready.values()) x.s.finalize(); ready.clear(); raw.close(); },
  };
  return db as unknown as DB;
}
