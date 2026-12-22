import type { DB } from "./db.ts";
import type { Settings } from "../shared/model.ts";
import { one, run } from "./db.ts";

export const DEFAULTS: Settings = {
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York",
  discoveryTime: "07:00", discoveryEnabled: true, reminderDays: [7, 3, 1, 0], followUpWeeks: 3,
  digest: { enabled: false, day: 0, time: "18:00", address: "", verified: false },
  gmailScanDays: 180, aiEnabled: true,
  profile: {
    school: "", year: "", graduation: "", skills: [], interests: [], seasons: [], locations: [], remote: true, needsFunding: false,
    workAuth: "", constraints: "",
    topics: { startup: 2, ai_ml: 2, software: 2, research: 2, reu: 2, summer: 2, math: 2, quant: 2, fellowship: 2, competition: 1, university: 1, other: 0 },
  },
};
export function getSettings(db: DB): Settings {
  const row = one(db, "SELECT value FROM settings WHERE key='settings'");
  const s = row ? JSON.parse(row.value) : {};
  return { ...DEFAULTS, ...s, digest: { ...DEFAULTS.digest, ...s.digest }, profile: { ...DEFAULTS.profile, ...s.profile } };
}
export function setRaw(db: DB, key: string, value: unknown) {
  run(db, "INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, JSON.stringify(value));
}
export const getRaw = <T>(db: DB, key: string): T | null => {
  const r = one(db, "SELECT value FROM settings WHERE key=?", key);
  return r ? JSON.parse(r.value) : null;
};
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export function mustBeZone(zone: string): string {
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return zone; } catch { throw new UserError("That time zone isn't recognized."); }
}
export function saveSettings(db: DB, input: Partial<Settings>): Settings {
  const cur = getSettings(db);
  const { address: _a, verified: _v, ...digest } = (input.digest ?? {}) as Partial<Settings["digest"]>; // address changes only through verification
  const next: Settings = {
    ...cur, ...input, digest: { ...cur.digest, ...digest }, profile: { ...cur.profile, ...input.profile },
  };
  mustBeZone(next.timezone);
  if (!TIME.test(next.discoveryTime) || !TIME.test(next.digest.time)) throw new UserError("Times need to look like 07:00.");
  if (!(next.digest.day >= 0 && next.digest.day <= 6)) throw new UserError("Pick a day of the week.");
  if (next.digest.enabled && !next.digest.verified) throw new UserError("Verify your email address before turning on the weekly email.");
  next.reminderDays = [...new Set((next.reminderDays ?? []).map(Number).filter((n) => n >= 0 && n <= 60))].sort((a, b) => b - a);
  next.followUpWeeks = Math.min(Math.max(Math.round(Number(next.followUpWeeks) || 0), 0), 12);
  next.gmailScanDays = Math.min(Math.max(Math.round(Number(next.gmailScanDays) || 180), 1), 730);
  setRaw(db, "settings", next);
  return next;
}
/** An error whose message is written for the person using the app. */
export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
