import { STATUSES, groupOf, type Group, type Status } from "../shared/model.ts";
import { iso, type Ctx } from "./context.ts";
import { all, insert, newId, one, patch, run, type Row } from "./db.ts";
import { googleGet } from "./google.ts";
import { fromHtml } from "./html.ts";
import { orgKey, titleKey } from "./normalize.ts";
import { clean, guessCategory } from "./text.ts";
import { createOpp, log, saveTask, setMeta, setStatus, withUndo } from "./opps.ts";
import { UserError, getSettings } from "./settings.ts";
import { notify } from "./notify.ts";
import { isSubmitted } from "./rank.ts";
import { todayIn } from "../shared/dates.ts";

export interface Email { id: string; from: string; subject: string; body: string; at: string }
export type UpdateKind = "confirmation" | "assessment" | "interview" | "documents" | "rejection" | "offer";
export const KIND_STATUS: Record<UpdateKind, Status | null> = { confirmation: "applied", assessment: "assessment", interview: "interview", documents: null, rejection: "rejected", offer: "offer" };

const RULES: [UpdateKind, RegExp][] = [
  ["rejection", /\b(not (?:be )?(?:moving|move|proceed(?:ing)?) forward|(?:decided|chosen) to (?:pursue|move forward with|proceed with) other|regret to inform|unable to offer you|not (?:been )?selected|will not be (?:offered|advancing)|no longer (?:being )?consider(?:ed|ing) (?:you|your application))/i],
  ["offer", /\b((?:pleased|excited|delighted|thrilled) to (?:offer you|extend (?:you )?an? (?:offer|invitation to join)|inform you that you have been (?:accepted|selected))|your offer letter|congratulations[^.]{0,80}\b(?:accepted|selected|offer)\b)/i],
  ["documents", /\b(application is (?:currently )?incomplete|(?:missing|still need|have not (?:yet )?received|haven't received|outstanding)[^.]{0,70}(?:document|transcript|recommendation|reference|letter|materials|resume|résumé))/i],
  ["assessment", /\b((?:invit(?:e|ed|ing)|next step|please complete|complete (?:the|your|our|an?)|ready for you)[^.]{0,90}(?:online |coding |technical |skills )?(?:assessment|coding challenge|hackerrank|codesignal|take-?home)|(?:hackerrank|codesignal|coding) (?:assessment|test|challenge) (?:invitation|invite))/i],
  ["interview", /\b((?:invit(?:e|ed|ing) you|(?:would|'d) (?:like|love) to|please|let's) [^.]{0,60}\b(?:schedule|interview|phone screen|speak with you)[^.]{0,60}\binterview\b|invit(?:e|ed|ing) you (?:to|for) (?:an? )?(?:[\w-]+ ){0,4}interview|schedule your [\w\s-]{0,30}interview|interview (?:invitation|confirmation|availability)|your interview (?:is|has been) (?:scheduled|confirmed))/i],
  ["confirmation", /\b(thank(?:s| you) for (?:applying|your (?:recent )?application|submitting your application|your interest in[^.]{0,80}\bapplication)|(?:we|we've|have) (?:have )?(?:successfully )?received your application|your application (?:has been|was) (?:successfully )?(?:received|submitted)|application (?:received|submitted|confirmation)\b)/i],
];
const MARKETING = /\b(job alert|jobs? (?:you may|for you|matching)|recommended (?:jobs|roles)|new (?:jobs|roles|openings)|we're hiring|talent (?:community|network)|apply (?:now|today|by)|don't miss|invites? you to apply|encourage you to apply|start your application|finish your application|complete your application)\b/i;
const HYPOTHETICAL = /\b(if (?:you(?:r|'re| are)?|there|we|selected)|should (?:you|we|your)|may (?:be|contact|invite)|candidates? who|those selected)\b/i;
const MAIL_HOSTS = /(greenhouse|lever|ashbyhq|myworkday|workday|icims|smartrecruiters|jobvite|taleo|successfactors|hackerrank|codesignal|gmail|outlook|google|yahoo|handshake|joinhandshake|linkedin|indeed|slideroom|submittable|interfolio)\b/i;

/** Rules only. Returns nothing unless the message clearly refers to an application of yours. */
export function classify(e: Email): { kind: UpdateKind; organization: string; title: string; excerpt: string } | null {
  const text = `${e.subject}\n${e.body}`.replace(/[’‘]/g, "'").slice(0, 12_000);
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  let hit: { kind: UpdateKind; excerpt: string } | null = null;
  for (const [kind, re] of RULES) {
    const s = sentences.find((x) => re.test(x) && (kind === "confirmation" || kind === "rejection" || !HYPOTHETICAL.test(x)));
    if (s) { hit = { kind, excerpt: clean(s, 260) }; break; }
  }
  if (!hit) return null;
  const submitted = RULES[5]![1].test(text) || /\byour (?:[\w-]+ ){0,3}application\b/i.test(text) || /\byour (?:candidacy|interview|assessment|submission)\b/i.test(text);
  if (!submitted && hit.kind !== "interview" && hit.kind !== "offer" && hit.kind !== "assessment") return null;
  if (MARKETING.test(text) && !RULES.slice(0, 5).some(([k]) => k === hit!.kind) && !/\b(received your application|application (?:has been|was) (?:successfully )?(?:received|submitted)|thank(?:s| you) for (?:applying|submitting))/i.test(text)) return null;
  const name = e.from.match(/^\s*"?([^"<]*?)"?\s*</)?.[1]?.trim() ?? "", host = e.from.match(/@([\w.-]+)/)?.[1] ?? "";
  const NAME = "([A-Z][\\w&.'-]*(?:[ \\t]+(?:of the|of|and|&|[A-Z][\\w&.'-]*)){0,5})";
  const role = text.match(/\b(?:for|to) (?:the |our )?(?:position of |role of )?["“]?([A-Z0-9][^"”\n.!?]{3,90}?)["”]? (?:position|role|opportunity|program|internship)\b/)?.[1] ?? text.match(/\bposition(?: of)?:?\s+["“]?([A-Z][^"”\n.!?]{3,90})/)?.[1] ?? "";
  const org = text.match(new RegExp(`\\b(?:position|role|internship|program|opportunity) (?:at|with) ${NAME}`))?.[1] ?? text.match(new RegExp(`\\b(?:applying (?:to|at)|application (?:to|at|with)|interest in(?: joining)?) (?:the )?${NAME}`))?.[1]
    ?? (name && !/^(no-?reply|notifications?|careers?|recruiting|talent|jobs?)$/i.test(name) ? name.replace(/\b(careers?|recruiting|recruitment|talent( acquisition)?|hiring( team)?|team|no-?reply|jobs?|university|campus|notifications?|via .*)\b/gi, "").replace(/[|@,-]+\s*$/, "").trim() : "")
    ?? "";
  const domain = !MAIL_HOSTS.test(host) ? host.split(".").at(-2) ?? "" : "";
  const organization = clean(org || (domain && domain[0]!.toUpperCase() + domain.slice(1)), 120).replace(/[.,]$/, "");
  return organization || role ? { ...hit, organization, title: clean(role, 160) } : null;
}

const STEP: Record<Group, number> = { saved: 0, shortlisted: 1, preparing: 2, waiting: 3, next: 4, closed: 5 };
/** Finds the tracked application an email is about. Returns candidates when more than one could fit. */
export function matchEmail(ctx: Ctx, s: { organization: string; title: string }): { best: Row | null; options: Row[] } {
  const org = orgKey(s.organization);
  if (!org) return { best: null, options: [] };
  const rows = all(ctx.db, "SELECT * FROM opportunities WHERE archived_at IS NULL AND org_key<>'' AND (org_key=? OR org_key LIKE ?||' %' OR ? LIKE org_key||' %') ORDER BY updated_at DESC LIMIT 40", org, org, org);
  if (!s.title) return { best: rows.length === 1 ? rows[0]! : null, options: rows };
  const want = new Set(titleKey(s.title, s.organization).split(" "));
  const scored = rows.map((r) => { const have = new Set(titleKey(r.title, r.organization).split(" ")), both = [...want].filter((w) => have.has(w)).length; return { r, s: both / Math.max(1, new Set([...want, ...have]).size) }; }).sort((a, b) => b.s - a.s);
  const top = scored[0];
  if (top && top.s >= 0.5 && (scored[1]?.s ?? 0) < top.s) return { best: top.r, options: rows };
  return { best: null, options: rows };
}
/** An older or lower-stage message never proposes moving an application backwards. */
function wouldAdvance(ctx: Ctx, o: Row, status: Status | null, at: string) {
  if (!status) return groupOf(o.status) !== "closed";
  if (o.status === status || groupOf(o.status) === "closed") return false;
  if (STEP[groupOf(status)] < STEP[groupOf(o.status)]) return false;
  if (STEP[groupOf(status)] === STEP[groupOf(o.status)]) {
    const last = one(ctx.db, "SELECT at FROM history WHERE opportunity_id=? AND kind='status' ORDER BY id DESC LIMIT 1", o.id)?.at;
    return status !== "applied" && (!last || at > last);
  }
  return true;
}

export function ingestEmail(ctx: Ctx, e: Email): boolean {
  const c = classify(e);
  if (!c) return false;
  const status = KIND_STATUS[c.kind], { best } = matchEmail(ctx, c);
  if (best && !wouldAdvance(ctx, best, status, e.at)) return false;
  if (one(ctx.db, "SELECT 1 FROM suggestions WHERE dedupe_key=?", `gmail:${e.id}`)) return false;
  // Two messages about the same step for the same application make one suggestion.
  const twin = all(ctx.db, "SELECT * FROM suggestions WHERE kind=? AND state IN ('pending','confirmed','dismissed')", c.kind).find((s) => orgKey(s.organization) === orgKey(c.organization) && titleKey(s.title) === titleKey(c.title) && Math.abs(Date.parse(s.received_at) - Date.parse(e.at)) < 3 * 864e5);
  if (twin) return false;
  const id = newId();
  insert(ctx.db, "suggestions", { id, dedupe_key: `gmail:${e.id}`, kind: c.kind, status, organization: c.organization, title: c.title, opportunity_id: best?.id ?? null, sender: clean(e.from, 200), subject: clean(e.subject, 200), excerpt: c.excerpt, received_at: e.at, link: `https://mail.google.com/mail/#all/${encodeURIComponent(e.id)}`, created_at: iso(ctx) });
  const what = { confirmation: "looks submitted", assessment: "sent an assessment", interview: "mentions an interview", documents: "is missing something", rejection: "sent a decision", offer: "sent good news" }[c.kind];
  notify(ctx, { key: `suggestion:${id}`, kind: "suggestion", title: `${c.organization || c.title} ${what}`, body: "Review the email before anything changes.", link: "/updates", subjectId: id });
  return true;
}

export function listSuggestions(ctx: Ctx) {
  const { db } = ctx, out = [];
  for (const s of all(db, "SELECT * FROM suggestions WHERE state='pending' ORDER BY received_at DESC LIMIT 100")) {
    // Records may have been added or updated by hand since the scan, so match again each time.
    let o = s.opportunity_id ? one(db, "SELECT * FROM opportunities WHERE id=?", s.opportunity_id) ?? null : null;
    const m = matchEmail(ctx, { organization: s.organization, title: s.title });
    o ??= m.best;
    if (o && !wouldAdvance(ctx, o, s.status, s.received_at)) { patch(db, "suggestions", s.id, { state: "superseded", opportunity_id: o.id }); continue; }
    if (o && o.id !== s.opportunity_id) patch(db, "suggestions", s.id, { opportunity_id: o.id });
    out.push({
      id: s.id, kind: s.kind as UpdateKind, status: s.status as Status | null, organization: s.organization, title: s.title, sender: s.sender, subject: s.subject, excerpt: s.excerpt, receivedAt: s.received_at, link: s.link,
      match: o ? { id: o.id, title: o.title, organization: o.organization, status: o.status as Status } : null, options: o ? [] : m.options.slice(0, 8).map((r) => ({ id: r.id, title: r.title, organization: r.organization, status: r.status as Status })),
      change: !s.status ? "Add a task to send the missing item" : o ? `Move from ${STATUSES[o.status as Status].label} to ${STATUSES[s.status as Status].label}` : m.options.length ? "Choose one to see what will change" : `Add as ${STATUSES[s.status as Status].label.toLowerCase()}`,
    });
  }
  return out;
}
export type Suggestion = ReturnType<typeof listSuggestions>[number];

export function resolveSuggestion(ctx: Ctx, id: string, a: { action: "confirm" | "dismiss"; opportunityId?: string | null; status?: Status; title?: string; organization?: string; createNew?: boolean }) {
  const { db } = ctx, s = one(db, "SELECT * FROM suggestions WHERE id=?", id);
  if (!s) throw new UserError("That update is no longer here.", 404);
  if (s.state !== "pending") return { undoId: null, opportunityId: s.opportunity_id as string | null };
  if (a.action === "dismiss") return { ...withUndo(ctx, "Dismissed", { suggestions: [id] }, () => { patch(db, "suggestions", id, { state: "dismissed" }); }), opportunityId: null };
  const title = clean(a.title ?? s.title, 200), organization = clean(a.organization ?? s.organization, 200);
  const o = a.createNew ? null : a.opportunityId ? one(db, "SELECT * FROM opportunities WHERE id=?", a.opportunityId) : (s.opportunity_id && one(db, "SELECT * FROM opportunities WHERE id=?", s.opportunity_id)) || matchEmail(ctx, { organization, title }).best;
  const status = (a.status ?? s.status) as Status | null, day = todayIn(getSettings(db).timezone, new Date(s.received_at));
  let oppId = o?.id as string | undefined;
  const r = withUndo(ctx, "Confirmed update", { suggestions: [id], opps: o ? [o.id] : [] }, () => {
    const created: string[] = [];
    // A confirmation email arrives when you submit, so its date is used and labeled as coming from email.
    if (!oppId) {
      const known = isSubmitted(status ?? "applied") && s.kind === "confirmation";
      oppId = createOpp(ctx, { title: title || `Application to ${organization}`, organization, category: guessCategory(title), status: status ?? "applied", appliedOn: known ? day : null, appliedUnknown: !known }, "email", false);
      created.push(oppId);
      setMeta(ctx, oppId, "appliedOn", { source: "email", evidence: s.excerpt, sourceUrl: s.link });
    } else if (status && (a.status || wouldAdvance(ctx, o!, status, s.received_at))) setStatus(ctx, oppId, status, status === "applied" ? { appliedOn: o!.applied_on ?? day, source: "email" } : { source: "email" });
    if (s.kind === "documents") saveTask(ctx, oppId, { title: `Send what's missing: ${clean(s.excerpt, 120)}`, dependsOnOther: /recommend|reference|letter/i.test(s.excerpt) });
    log(ctx, oppId, "email", `Confirmed from email: “${s.excerpt}”`, "email");
    patch(db, "suggestions", id, { state: "confirmed", opportunity_id: oppId });
    return { created };
  });
  return { undoId: r.undoId, opportunityId: oppId! };
}

// ---------- scanning ----------

const SEARCH = `-in:chats -category:promotions -category:social {"your application" "thank you for applying" "thanks for applying" "application received" "application submitted" "coding assessment" "online assessment" hackerrank codesignal "schedule your interview" "interview invitation" "invite you to interview" "moving forward" "offer letter" "application is incomplete" "regret to inform" "pleased to offer"}`;
const decode = (d?: string) => (d ? Buffer.from(d, "base64url").toString("utf8") : "");
function bodyOf(p: any): string {
  if (!p) return "";
  if (p.mimeType === "text/plain" && p.body?.data) return decode(p.body.data);
  const kids = (p.parts ?? []) as any[], plain = kids.find((k) => k.mimeType === "text/plain");
  if (plain) return bodyOf(plain);
  if (p.mimeType === "text/html" && p.body?.data) return fromHtml(decode(p.body.data));
  for (const k of kids) { const t = bodyOf(k); if (t) return t; }
  return "";
}
/** First run looks back as far as you chose. Later runs overlap by two days so nothing slips between them. */
export async function scanGmail(ctx: Ctx): Promise<{ checked: number; found: number }> {
  const { db } = ctx, c = one(db, "SELECT * FROM connections WHERE provider='gmail'");
  if (!c) throw new UserError("Connect Gmail first.");
  const started = ctx.now().getTime(), since = c.cursor ? Number(c.cursor) - 2 * 864e5 : started - getSettings(db).gmailScanDays * 864e5;
  try {
    const get = await googleGet(ctx, "gmail"), ids: string[] = [];
    let page = "", cut = false;
    do {
      const r = await get(`https://gmail.googleapis.com/gmail/v1/users/me/messages?${new URLSearchParams({ q: `${SEARCH} after:${Math.floor(since / 1000)}`, maxResults: "100", ...(page ? { pageToken: page } : {}) })}`);
      ids.push(...(r?.messages ?? []).map((m: any) => m.id)); page = r?.nextPageToken ?? "";
      if (ids.length >= 1500) { cut = !!page; break; }
    } while (page);
    let found = 0;
    const mails: Email[] = [], queue = ids.filter((id) => !one(db, "SELECT 1 FROM suggestions WHERE dedupe_key=?", `gmail:${id}`));
    await Promise.all(Array.from({ length: 5 }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const m = await get(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`);
        if (!m) continue;
        const h = (n: string) => m.payload?.headers?.find((x: any) => x.name.toLowerCase() === n)?.value ?? "";
        mails.push({ id: m.id, from: h("from"), subject: h("subject"), body: bodyOf(m.payload), at: new Date(Number(m.internalDate)).toISOString() });
      }
    }));
    // Oldest first, so later news builds on earlier news.
    for (const m of mails.sort((a, b) => a.at.localeCompare(b.at))) if (ingestEmail(ctx, m)) found++;
    run(db, "UPDATE connections SET last_success_at=?, last_error=?, cursor=? WHERE provider='gmail'", iso(ctx), cut ? "Checked the newest 1,500 messages. Choose a shorter history to cover everything." : null, String(started));
    return { checked: ids.length, found };
  } catch (e) {
    run(db, "UPDATE connections SET last_error=? WHERE provider='gmail'", clean((e as Error).message, 300));
    throw e;
  }
}
