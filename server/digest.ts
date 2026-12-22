import { DateTime } from "luxon";
import { randomInt } from "node:crypto";
import { formatDate, relativeDate } from "../shared/dates.ts";
import { UncertainSend, iso, today, type Ctx } from "./context.ts";
import { agenda, loadItems } from "./opps.ts";
import { nextUp } from "./rank.ts";
import { worthApplying } from "./discovery.ts";
import { eventLabel } from "./notify.ts";
import { one, run } from "./db.ts";
import type { Message } from "./mail.ts";
import { UserError, getRaw, getSettings, setRaw } from "./settings.ts";
import { sameSecret, sha256 } from "./crypto.ts";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function buildDigest(ctx: Ctx): Omit<Message, "to"> & { empty: boolean } {
  const base = ctx.config.origin, day = today(ctx);
  const actions = nextUp(loadItems(ctx), day, 5), matches = worthApplying(ctx, 3).filter((m) => m.from === "discovery"), dates = agenda(ctx, 14, 6).filter((d) => ["deadline", "recommendation", "assessment", "interview"].includes(d.type));
  const pending = one(ctx.db, "SELECT COUNT(*) n FROM suggestions WHERE state='pending'")!.n as number;
  type Line = { title: string; sub: string; url: string };
  const sections: { h: string; lines: Line[] }[] = [
    { h: "Do this week", lines: actions.map((a) => ({ title: a.next.text, sub: a.next.nudge ? `${a.title}. ${a.next.nudge.why}` : `${a.title}${a.nextDate ? `, ${eventLabel(a.nextDate.type).toLowerCase()} ${relativeDate(a.nextDate.date, day, a.nextDate.precision)}` : ""}`, url: `${base}/opportunities/${a.id}` })) },
    { h: "Worth a look", lines: matches.map((m) => ({ title: `${m.title}, ${m.organization}`, sub: `${m.state === "check_first" ? "Check first. " : ""}${m.reason}`, url: `${base}/discover?id=${m.id}` })) },
    { h: "Coming up", lines: dates.map((d) => ({ title: `${formatDate(d.date, day)}: ${d.title}`, sub: `${eventLabel(d.type)}${d.confirmed ? "" : ", not confirmed"}`, url: `${base}/opportunities/${d.opportunityId}` })) },
    { h: "Waiting for your review", lines: pending ? [{ title: `${pending} email ${pending === 1 ? "update" : "updates"} to confirm`, sub: "Nothing changes until you do.", url: `${base}/updates` }] : [] },
  ].filter((s) => s.lines.length);
  const text = sections.map((s) => `${s.h}\n${s.lines.map((l) => `- ${l.title}\n  ${l.sub}\n  ${l.url}`).join("\n")}`).join("\n\n") || "Nothing needs your attention this week.";
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;background:#fff;color:#000;font:16px/1.45 -apple-system,Segoe UI,Helvetica,Arial,sans-serif"><div style="max-width:520px;margin:0 auto;padding:28px 20px">
<div style="font-size:20px;font-weight:650;margin-bottom:20px">Your week in Shortlist</div>
${sections.map((s) => `<div style="font-weight:650;color:#000;margin:24px 0 4px">${s.h}</div>${s.lines.map((l) => `<a href="${esc(l.url)}" style="display:block;padding:10px 0;border-bottom:1px solid #e9e9e9;color:#000;text-decoration:none"><span style="font-weight:600">${esc(l.title)}</span><br><span style="font-size:14px;color:#5e5e5e">${esc(l.sub)}</span></a>`).join("")}`).join("") || "<p>Nothing needs your attention this week.</p>"}
<p style="font-size:13px;color:#5e5e5e;margin-top:28px"><a href="${esc(base)}/settings/email" style="color:#5e5e5e">Change or pause this email</a></p></div></body></html>`;
  return { subject: actions[0] ? `This week: ${actions[0].next.text}` : "Your week in Shortlist", text, html, empty: !sections.length };
}

export const weekOf = (d: DateTime) => `${d.weekYear}-W${String(d.weekNumber).padStart(2, "0")}`;
/** The most recent scheduled moment, if it's recent enough to still be worth sending. */
export function digestSlot(ctx: Ctx): { week: string; at: DateTime } | null {
  const s = getSettings(ctx.db), now = DateTime.fromJSDate(ctx.now(), { zone: s.timezone }), [hour, minute] = s.digest.time.split(":").map(Number) as [number, number];
  let at = now.set({ hour, minute, second: 0, millisecond: 0 });
  at = at.minus({ days: (at.weekday % 7 - s.digest.day + 7) % 7 });
  if (at > now) at = at.minus({ days: 7 });
  return now.diff(at, "hours").hours <= 36 ? { week: weekOf(at), at } : null;
}
export function nextDigest(ctx: Ctx): string {
  const s = getSettings(ctx.db), now = DateTime.fromJSDate(ctx.now(), { zone: s.timezone }), [hour, minute] = s.digest.time.split(":").map(Number) as [number, number];
  let at = now.set({ hour, minute, second: 0, millisecond: 0 }).plus({ days: (s.digest.day - (now.weekday % 7) + 7) % 7 });
  if (at <= now) at = at.plus({ days: 7 });
  return at.toUTC().toISO()!;
}

/** Claims the week before sending. An uncertain result is never retried, so a week can't be sent twice. */
export async function sendDigest(ctx: Ctx, week: string): Promise<"sent" | "skipped" | "failed" | "uncertain"> {
  const { db } = ctx, s = getSettings(db).digest;
  if (!s.enabled || !s.verified || !ctx.mail.ready) return "skipped";
  const claimed = run(db, "INSERT INTO digests (week,status,address,updated_at) VALUES (?,'sending',?,?) ON CONFLICT(week) DO UPDATE SET status='sending', address=excluded.address, updated_at=excluded.updated_at WHERE digests.status='failed'", week, s.address, iso(ctx)).changes;
  if (!claimed) return "skipped";
  const mark = (status: string, error: string | null = null) => run(db, "UPDATE digests SET status=?, error=?, updated_at=? WHERE week=?", status, error, iso(ctx), week);
  let message;
  try { message = buildDigest(ctx); } catch (e) { mark("failed", (e as Error).message); return "failed"; }
  try {
    const { empty: _, ...m } = message;
    await ctx.mail.send({ to: s.address, ...m });
    mark("sent");
    return "sent";
  } catch (e) {
    const uncertain = e instanceof UncertainSend;
    mark(uncertain ? "uncertain" : "failed", (e as Error).message);
    return uncertain ? "uncertain" : "failed";
  }
}

// ---------- verifying the address ----------

export async function startVerify(ctx: Ctx, address: string) {
  if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(address) || address.length > 200) throw new UserError("Enter a valid email address.");
  if (!ctx.mail.ready) throw new UserError("Email delivery isn't set up yet. See Settings in the README.");
  const last = getRaw<{ at: number }>(ctx.db, "verify");
  if (last && ctx.now().getTime() - last.at < 60_000) throw new UserError("Wait a minute before asking for another code.", 429);
  const code = String(randomInt(1e6)).padStart(6, "0");
  setRaw(ctx.db, "verify", { address, hash: sha256(code + address), at: ctx.now().getTime(), tries: 0 });
  await ctx.mail.send({ to: address, subject: `${code} is your Shortlist code`, text: `Enter ${code} in Shortlist to turn on your weekly email. It works for 15 minutes.`, html: `<p>Enter <b>${code}</b> in Shortlist to turn on your weekly email. It works for 15 minutes.</p>` });
}
export function finishVerify(ctx: Ctx, code: string) {
  const v = getRaw<{ address: string; hash: string; at: number; tries: number }>(ctx.db, "verify");
  if (!v || ctx.now().getTime() - v.at > 15 * 60_000 || v.tries >= 5) throw new UserError("That code has expired. Ask for a new one.");
  if (!sameSecret(v.hash, sha256(String(code).trim() + v.address))) { setRaw(ctx.db, "verify", { ...v, tries: v.tries + 1 }); throw new UserError("That code doesn't match."); }
  const s = getSettings(ctx.db);
  setRaw(ctx.db, "settings", { ...s, digest: { ...s.digest, address: v.address, verified: true } });
  run(ctx.db, "DELETE FROM settings WHERE key='verify'");
}
