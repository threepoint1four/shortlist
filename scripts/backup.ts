// Copies the live database safely while the app runs: npm run backup [folder]
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";

if (existsSync(".env")) process.loadEnvFile(".env");
const data = resolve(process.env.DATA_DIR || "data"), to = resolve(process.argv[2] || join(data, "backups"));
const source = join(data, "shortlist.db");
if (!existsSync(source)) { console.error(`There's no database at ${source} yet.`); process.exit(1); }
mkdirSync(to, { recursive: true, mode: 0o700 });
const file = join(to, `shortlist-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.db`), db = new Database(source, { readonly: true });
await db.backup(file); db.close(); chmodSync(file, 0o600);
const copy = new Database(file, { readonly: true }), ok = copy.pragma("integrity_check", { simple: true }), n = copy.prepare("SELECT COUNT(*) FROM opportunities").pluck().get(); copy.close();
if (ok !== "ok") { console.error("The copy didn't pass its integrity check."); process.exit(1); }
console.log(`Saved ${n} opportunities to ${file}`);
