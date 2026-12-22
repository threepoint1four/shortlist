import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { migrate, type DB } from "./db.ts";

const DIR = new URL("./migrations/", import.meta.url);
export function openDb(file: string): DB {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db, readdirSync(DIR).filter((f) => f.endsWith(".sql")).map((name) => ({ name, sql: readFileSync(new URL(name, DIR), "utf8") })));
  return db;
}
