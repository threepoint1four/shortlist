import type Database from "better-sqlite3";

export type DB = Database.Database;
/** Applies each numbered file once, in order. The server and the browser version share the same files. */
export function migrate(db: DB, files: { name: string; sql: string }[]) {
  db.exec("CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set(all(db, "SELECT name FROM migrations").map((r) => r.name));
  for (const { name, sql } of files.sort((a, b) => a.name.localeCompare(b.name))) {
    if (done.has(name)) continue;
    db.transaction(() => { db.exec(sql); run(db, "INSERT INTO migrations VALUES (?, ?)", name, new Date().toISOString()); })();
  }
}
export const newId = () => crypto.randomUUID();
export type Row = Record<string, any>;
export const all = (db: DB, sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as Row[];
export const one = (db: DB, sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as Row | undefined;
export const run = (db: DB, sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
export function insert(db: DB, table: string, row: Row) {
  const keys = Object.keys(row);
  return db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row);
}
export function patch(db: DB, table: string, id: string, row: Row) {
  const keys = Object.keys(row);
  if (keys.length) db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k}=@${k}`).join(",")} WHERE id=@__id`).run({ ...row, __id: id });
}
