import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Bell, Bookmark, Check, ChevronLeft, ChevronRight, Circle, Clock, Ellipsis, EyeOff, Pencil, RefreshCw, Search, Trash2, X } from "lucide-react";
import { CATEGORIES, EVENT_TYPES, STATUSES, STATUS_KEYS, type Match, type Mine, type OppItem, type Status } from "../../shared/model.ts";
import { addDays, formatDate, formatTime, relativeDate, weekday } from "../../shared/dates.ts";
import type { CalendarEntry } from "../../server/opps.ts";
import type { Suggestion } from "../../server/gmail.ts";
import { A, WEB, act, ago, api, go, openItem, plural, typing, useApi, useDebounced, useLastVisit, useMedia, useStored, useUrl, setParam, sinceWhen, when } from "./lib.tsx";
import { Button, Chip, DateLabel, Empty, IconButton, Loading, OrgMark, Popover, MenuItem, Problem, QuickFilters, StageMark, type Quick } from "./ui.tsx";
import { AddAll, AddDate } from "./calendar.tsx";
import { ApplyLink, MarkBox, RowActions, actOn, checkNow, followUp, markApplied, remove, snooze, useHeld, type Target } from "./actions.tsx";
import { openAdd } from "./add.tsx";

type RunInfo = { last: { at: string; summary: string } | null; next: string | null; running: boolean };
interface HomeData { today: string; nextUp: OppItem[]; worth: Match[]; agenda: CalendarEntry[]; suggestions: number; library: number; profileReady: boolean; sourceIssues: number; runs: RunInfo }

export function Home() {
  const { data: d, error, refetch } = useApi<HomeData>("/home");
  if (error && !d) return <Problem error={error} retry={refetch} />;
  if (!d) return <Loading rows={9} />;
  if (!d.library && !d.worth.length) return <Welcome d={d} />;
  const listed = new Set(d.nextUp.map((i) => i.id)), next = d.worth.filter((m) => !listed.has(m.id)).slice(0, 6);
  return <div className="home">
    {error && <Problem error={error} retry={refetch} stale />}
    {WEB && !d.library && <p className="notice">Already have a list? <A to="/settings/sync">Sync it from another device</A> or <A to="/import">bring in a file</A>.</p>}
    {d.suggestions > 0 && <A to="/updates" className="nudge"><span>{plural(d.suggestions, "email update")} to review</span><ChevronRight size={16} /></A>}
    {d.nextUp.length > 0 && <section><h2>To do</h2><ul className="next-list">{d.nextUp.map((i) => <NextRow key={i.id} i={i} today={d.today} />)}</ul></section>}
    <section><div className="section-title"><h2>Apply next</h2>{next.length > 0 && <Button kind="primary" onClick={() => go("/apply")}>Start applying</Button>}</div>
      {!d.profileReady && <p className="quiet">Add your class year in <A to="/settings/profile">Settings</A> to confirm eligibility. Until then, each match says what to check.</p>}
      {next.length ? <ul className="matches">{next.map((m) => <MatchRow key={m.from + m.id} m={m} today={d.today} compact />)}</ul> : <p className="quiet">Nothing strong is open right now. New listings are checked every day.</p>}
      <p className="small muted">{d.runs.running ? "Checking for new listings now…" : `Listings checked ${ago(d.runs.last?.at)}.`} {d.sourceIssues > 0 && <A to="/settings/sources">{plural(d.sourceIssues, "source")} couldn't be checked</A>}</p></section>
    {d.agenda.length > 0 && <section><h2>Coming up</h2><ul className="agenda">{d.agenda.map((e) => <AgendaRow key={e.type + e.id} e={e} today={d.today} />)}</ul><A to="/calendar" className="small">Open calendar</A></section>}
  </div>;
}
function Welcome({ d }: { d: HomeData }) {
  return <div className="welcome"><h2>Start with what you already have</h2><ol className="starts">
    <li><button type="button" onClick={() => openAdd()}><b>Paste a link</b><span>Save a posting in a few seconds and let Shortlist read the details.</span></button></li>
    <li><button type="button" onClick={() => openAdd({ applied: true })}><b>Log applications you already sent</b><span>A name is enough. Dates are optional.</span></button></li>
    {WEB && <li><A to="/settings/sync"><b>Get your list from another device</b><span>Connect the private repository you sync through.</span></A></li>}
    <li><A to="/import"><b>{WEB ? "Bring in a list you already have" : "Bring in your spreadsheet"}</b><span>{WEB ? "From Shortlist on your Mac, or from Google Sheets, Excel, or CSV." : "Import from Google Sheets, Excel, or CSV with a preview first."}</span></A></li>
    <li><A to="/settings/profile"><b>Describe what you're looking for</b><span>Your class year and interests decide which new listings you see.</span></A></li></ol>
    <p className="small muted">{d.runs.running ? "Checking for new listings now…" : WEB ? "Getting today's listings. The first time takes a few seconds." : d.runs.next ? `The first check for new listings runs ${when(d.runs.next)}.` : ""}</p></div>;
}
function NextRow({ i, today }: { i: OppItem; today: string }) {
  const p = `/opportunities/${i.id}`, { nudge } = i.next, real = i.next.taskId || i.next.eventId, apply = !real && i.next.text === "Apply";
  return <li className="next-row">{nudge ? <IconButton label={`I followed up: ${i.title}`} className="done-btn" onClick={() => followUp(i, "done")}><Check size={14} /></IconButton> : real ? <IconButton label={`Done: ${i.next.text}`} className="done-btn" onClick={() => act(api(`${p}/${i.next.taskId ? "tasks" : "events"}`, "POST", { id: i.next.taskId ?? i.next.eventId, done: true }), `Done: ${i.next.text}`)}><Check size={14} /></IconButton> : <span className="next-mark"><StageMark group={i.group} size={18} /></span>}
    <button type="button" className="row-main" onClick={() => openItem(i.id)}><span className="row-title"><b>{apply ? i.title : i.next.text}</b><small>{nudge ? `${i.title}. ${nudge.why}` : apply ? [i.organization, i.compensation].filter(Boolean).join(", ") : <>{i.title}{i.organization && `, ${i.organization}`}</>}</small></span>{(!nudge || i.nextDate) && <DateLabel d={i.nextDate} today={today} />}</button>
    <RowActions item={i} today={today} /></li>;
}
/** One date. Under a heading that already gives the day, it only adds the time. */
function AgendaRow({ e, today, headed }: { e: CalendarEntry; today: string; headed?: boolean }) {
  return <li><button type="button" className={`agenda-item${e.settled ? " settled" : ""}`} onClick={() => openItem(e.opportunityId)}>{!headed && <time dateTime={e.date}>{relativeDate(e.date, today, e.precision)}{e.time && <small>{formatTime(e.time)}</small>}</time>}<i className={`dot ev-${e.type}`} /><span><b>{e.type === "task" ? e.label : EVENT_TYPES[e.type as "deadline"]}{headed && e.time && `, ${formatTime(e.time)}`}</b><small>{e.title}{!e.confirmed && ["deadline", "opening"].includes(e.type) && ", not confirmed"}</small></span></button>{!e.settled && !e.overdue && e.precision !== "month" && <AddDate d={e} />}</li>;
}

const asTarget = (m: Match): Target => ({ id: m.id, title: m.title, organization: m.organization, url: m.url, from: m.from });
const place = (l: string) => l.replace(/\s*\([^)]*\)?/g, "").split(";")[0]!.trim();
const facts = (m: Match) => <small>{[m.organization, place(m.location), m.season, m.compensation].filter(Boolean).join(", ")}</small>;
const dates = (m: Match, today: string) => m.deadline && <>Deadline {formatDate(m.deadline.date, today, m.deadline.precision)}{m.deadline.confirmed ? "" : " (not confirmed)"}. </>;
export function MatchRow({ m, today, compact, onOrg }: { m: Match; today: string; compact?: boolean; onOrg?: (org: string) => void }) {
  const lib = m.from === "library", t = asTarget(m), send = (action: string, text: string, extra = {}) => act(actOn(m.id, action, extra), text), week = addDays(today, 7);
  return <li className={`match${compact ? " compact" : ""}${m.mark ? " marked" : ""}`}><OrgMark name={m.organization || m.title} /><div className="match-body">
    <div className="match-top">{lib ? <button type="button" className="match-title" onClick={() => openItem(m.id)}>{m.title}</button> : <a className="match-title" href={m.url} target="_blank" rel="noreferrer">{m.title}</a>}{m.isNew && !compact && <span className="new">New</span>}</div>
    {facts(m)}
    <p>{m.weak ? <><b>{m.weak}.</b> {m.reason}</> : m.reason}{lib && m.deadline && compact && ` Deadline ${formatDate(m.deadline.date, today, m.deadline.precision)}.`}</p>
    {compact && !m.checks.length ? null : m.checks.length > 0 ? <p className="check-first"><b>Check first:</b> {m.checks.slice(0, compact ? 2 : 4).map((x) => x.replace(/\.$/, "")).join(". ")}.</p> : <p className="confirmed"><Check size={13} />{lib ? "Eligibility and timing confirmed" : "Eligibility and timing confirmed by the listing"}</p>}
    {m.similarTo && !m.mark && <p className="check-first">{m.similarTo.mark === "applied" ? "You applied to " : "Might be the same as "}{m.similarTo.id ? <button type="button" className="link" onClick={() => openItem(m.similarTo!.id)}>{m.similarTo.title}</button> : m.similarTo.title}{m.similarTo.mark === "applied" ? ", which might be the same" : m.similarTo.mark ? ", which is on your list" : ""}.</p>}
    {!compact && <small className="source">{dates(m, today)}From <a href={m.evidenceUrl} target="_blank" rel="noreferrer">{m.source}</a>, checked {ago(m.checkedAt)}.{!!m.more && onOrg && <> <button type="button" className="link" onClick={() => onOrg(m.organization)}>{m.more} more at {m.organization}</button></>}</small>}
  </div>{m.mark && m.opportunityId ? <div className="row-actions">
    {m.mark !== "applied" && <ApplyLink t={t} kind="plain" />}<MarkBox mark={m.mark} id={m.opportunityId} row={m.id} title={m.title} />
    {m.mark !== "applied" && <Button kind="quiet" icon={<Circle size={15} />} aria-label={`Mark ${m.title} as applied`} title="Mark as applied today" onClick={() => markApplied([t])}><span>I applied</span></Button>}
  </div> : <div className="row-actions">
    <ApplyLink t={t} kind="plain" /><Button kind="quiet" icon={<Circle size={15} />} aria-label={`Mark ${m.title} as applied`} title="Mark as applied today" onClick={() => markApplied([t])}><span>I applied</span></Button>
    {!lib && !compact && <Button kind="quiet" icon={<Bookmark size={15} />} aria-label={`Save ${m.title}`} title="Put it on your list" onClick={() => send("shortlist", "Saved to your list")}><span>Save</span></Button>}
    <IconButton label={lib ? `Delete ${m.title}` : `Not for me: ${m.title}`} title={lib ? "Delete" : "Not for me"} onClick={() => remove([t])}><Trash2 size={16} /></IconButton>
    <Popover label={`More for ${m.title}`} button={(p) => <IconButton label={`More for ${m.title}`} {...p} title="More"><Ellipsis size={16} /></IconButton>}>{(close) => <>
      {!lib && compact && <MenuItem icon={<Bookmark size={15} />} onClick={() => { close(); void send("shortlist", "Saved to your list"); }}>Save to your list</MenuItem>}
      <MenuItem icon={<Pencil size={15} />} onClick={() => { close(); void (lib ? act(api("/bulk", "POST", { ids: [m.id], action: "status", status: "applying" }), "Started") : send("start", "Started")); }}>I've started it</MenuItem>
      <MenuItem icon={<Clock size={15} />} onClick={() => { close(); void (lib ? snooze(m, week, today) : send("snooze", `Snoozed until ${formatDate(week, today)}`, { until: week })); }}>Snooze a week</MenuItem>
      {!lib && <MenuItem icon={<X size={15} />} onClick={() => { close(); void send("dismiss", "Removed"); }}>Remove just this one<small>Won't affect other listings</small></MenuItem>}
      {!lib && m.organization && <MenuItem icon={<EyeOff size={15} />} onClick={() => { close(); void send("hide_org", `Hid everything from ${m.organization}`); }}>Hide {m.organization}<small>You can bring it back from Removed</small></MenuItem>}</>}</Popover>
  </div>}</li>;
}

type View = "picks" | "all" | "early";
const VIEWS: [View, string][] = [["picks", "Best picks"], ["all", "Everything"], ["early", "Too early"]];
interface DiscoverData { items: Match[]; total: number; kept: number; counts: Record<string, number>; since: string | null; soon: number; fresh: number; early: number; mine?: { items: Mine[]; total: number }; view: View; year: string; today: string; runs: RunInfo }
export function Discover() {
  const [usual, setUsual] = useStored<View>("discover:view", "picks"), [later, setLater] = useState(false), [text, setText] = useState(""), q = useDebounced(text.trim()), visit = useLastVisit(), url = useUrl();
  const [cat, setCat] = useStored("discover:category", ""), [sort, setSort] = useStored("discover:sort", "match"), [state, setState] = useState("new"), [quick, setQuick] = useStored<Quick>("discover:quick", { audience: "", area: "" });
  const [soon, setSoon] = useState(false), [fresh, setFresh] = useState(false);
  // Best picks or Everything is remembered. Too early is a place to look in on, so Discover never opens there by itself.
  const chosen: View = later ? "early" : usual, setView = (v: View) => { setLater(v === "early"); if (v !== "early") setUsual(v); };
  // A notice about roles whose year has come links straight to them.
  useEffect(() => { if (new URLSearchParams(location.search).get("view") !== "early") return; setLater(true); setText(""); setState("new"); setParam("view", null, true); }, [url]);
  // A search looks past Best picks. Too early keeps to its own list, and only makes sense for listings you haven't put away.
  const view: View = state !== "new" ? "all" : chosen === "picks" && q ? "all" : chosen, early = view === "early", live = state === "new" && !early, on = { soon: soon && live, fresh: fresh && live };
  const query = { category: cat, sort: on.soon ? "deadline" : sort, state, view, q, ...quick, ...(early && { audience: "" }), ...(on.soon && { soon: "1" }), ...(on.fresh && { fresh: "1" }) }, narrowed = !!((quick.audience && !early) || quick.area || cat || q || on.soon || on.fresh);
  // How far you've opened this list. A different search or filter starts from the top, and nothing you do to a row changes it.
  const key = JSON.stringify(query), [open, setOpen] = useState({ key, n: 0 }), n = Math.max(q || early ? 50 : 20, open.key === key ? open.n : 0), held = useHeld();
  const { data, error, refetch, isPlaceholderData: loading } = useApi<DiscoverData>(`/discover?${new URLSearchParams({ ...query, limit: String(n), ...(visit && { since: visit }), ...(held.length && { keep: held.join(",") }) })}`);
  // The last list stays up while the next one loads, except across Too early, whose rows are a different kind.
  const d = data && (data.view === "early") === early ? data : undefined, running = !!data?.runs.running, since = data ? data.since : visit;
  useEffect(() => { if (!running) return; const t = setInterval(() => refetch(), 4000); return () => clearInterval(t); }, [running, refetch]);
  const items = d?.items ?? [], left = d ? d.total - d.kept : 0, clear = () => { setQuick({ audience: "", area: "" }); setCat(""); setText(""); setSoon(false); setFresh(false); }, show = (v: View) => { setView(v); setState("new"); scrollTo(0, 0); };
  const said = !d ? "" : state !== "new" ? plural(d.total, "listing") : on.soon ? `${left} closing within three weeks. Most listings don't give a date.` : on.fresh ? `${left} new since ${sinceWhen(since || d.today)}` : early ? `${plural(left, "good role")} to come back for` : narrowed ? plural(left, "match", "matches") : view === "picks" ? `${plural(left, "pick")} worth a look` : `${plural(left, "listing")}, best first`;
  // The line describes the list you can see, so it waits for the new one.
  const line = useRef(""); if (!loading) line.current = said;
  const also = d && !early && q && d.early > 0 && <p className="also">{plural(d.early, "more match", "more matches")} {d.early === 1 ? "is" : "are"} for students further along. <button type="button" className="link" onClick={() => show("early")}>See Too early</button></p>;
  return <><div className="toolbar">
    <div className="search"><Search size={16} aria-hidden="true" /><input type="search" placeholder="Search listings and your list" aria-label="Search listings and your list" value={text} onChange={(e) => setText(e.target.value)} />{text && <IconButton label="Clear search" onClick={() => setText("")}><X size={14} /></IconButton>}</div>
    <div className="segmented text" role="group" aria-label="Which listings">{VIEWS.map(([v, l]) => <button key={v} type="button" aria-pressed={view === v} onClick={() => { if (v === "picks") setText(""); show(v); }}>{l}</button>)}</div>
    <span className="spacer" />
    <select className="select-quiet" aria-label="Type" value={cat} onChange={(e) => { setCat(e.target.value); }}><option value="">All types</option>{Object.entries(CATEGORIES).filter(([k]) => d?.counts[k] || k === cat).map(([k, l]) => <option key={k} value={k}>{l} ({d?.counts[k] ?? 0})</option>)}</select>
    {!early && <select className="select-quiet" aria-label="Sort" value={query.sort} disabled={on.soon} onChange={(e) => setSort(e.target.value)}><option value="match">Best first</option><option value="new">Newest</option><option value="deadline">Deadline</option></select>}
    <select className="select-quiet" aria-label="Show" value={state} onChange={(e) => setState(e.target.value)}><option value="new">To review</option><option value="snoozed">Snoozed</option><option value="dismissed">Removed</option></select></div>
    <QuickFilters value={quick} onChange={setQuick} years={!early}>{live && <><Chip on={soon} label="Closing soon" n={d?.soon} onClick={() => setSoon(!soon)} />{since && <Chip on={fresh} label={`New since ${sinceWhen(since)}`} n={d?.fresh} onClick={() => setFresh(!fresh)} />}</>}</QuickFilters>
    <div className="filter-line"><span className="muted" aria-live="polite">{line.current}</span>{narrowed && <button type="button" className="link" onClick={clear}>Clear</button>}
      <span className="check-line"><span className="small run-note">{running ? "Checking sources…" : `Checked ${ago(d?.runs.last?.at)}`}</span><Button kind="quiet" className="run-now" aria-label="Check for new listings" icon={<RefreshCw size={15} className={running ? "spin" : ""} />} disabled={running} onClick={checkNow}><span>Check now</span></Button></span></div>
    {error && <Problem error={error} retry={refetch} stale={!!d} />}
    {d?.mine && <OnYourList mine={d.mine} today={d.today} q={q} />}
    {!!d?.mine?.total && items.length > 0 && !early && <h2 className="found">Listings</h2>}
    {!d ? !error && <Loading rows={10} />
      : items.length > 0 ? early ? <EarlyList items={items} />
        : <ul className="matches full">{items.map((m) => state === "new" ? <MatchRow key={m.id} m={m} today={d.today} onOrg={(o) => { setText(o); scrollTo(0, 0); }} /> : <li key={m.id} className="match plain-row"><OrgMark name={m.organization} /><div className="match-body"><a className="match-title" href={m.url} target="_blank" rel="noreferrer">{m.title}</a><small>{m.organization}</small></div><Button onClick={() => act(api(`/discover/${m.id}`, "POST", { action: "restore" }), "Back in Discover")}>Bring back</Button></li>)}</ul>
      : early && !d.year ? <Empty title="Add your class year"><p>Then good roles that want someone further along wait here until you fit.</p><p><Button onClick={() => go("/settings/profile")}>Open your profile</Button></p></Empty>
      : d.mine?.total ? <p className="also">No other listings match.</p>
      : narrowed ? <Empty title={on.soon && !q ? "No deadlines in the next three weeks" : on.fresh && !q && since ? `Nothing new since ${sinceWhen(since)}` : "Nothing matches"}><Button onClick={clear}>Clear search and filters</Button>{view === "picks" && <Button kind="quiet" onClick={() => show("all")}>Look through everything</Button>}</Empty>
      : <Empty title={state !== "new" || early ? "Nothing here" : running ? "Looking for listings" : "You're all caught up"}>{early ? "No good role is waiting on your class year right now." : state === "new" && <>{WEB ? "New listings come every morning." : d.runs.next ? `The next check is ${when(d.runs.next)}.` : "Daily checks are off. Turn them on in Settings."}{view === "picks" && <p><Button onClick={() => show("all")}>Look through everything</Button></p>}</>}</Empty>}
    {d && items.length < d.total && <div className="more center"><button type="button" disabled={loading} onClick={() => setOpen({ key, n: items.length + 20 })}>Show {Math.min(20, d.total - items.length)} more of {d.total - items.length}</button></div>}{also}</>;
}

/** Grouped by the season you'd fit, soonest first. */
function EarlyList({ items }: { items: Match[] }) {
  const seasons = [...new Set(items.map((m) => m.early!.season))];
  return <>{seasons.map((s) => { const l = items.filter((m) => m.early!.season === s), e = l[0]!.early!; return <section key={s} className="season" aria-label={`For ${s}`}><h2>For {s}<small>{e.now ? "This is your year, so look for the new posting" : `Reminders come back in ${formatDate(e.back, "", "month")}`}</small></h2><ul className="matches full">{l.map((m) => <EarlyRow key={m.id} m={m} />)}</ul></section>; })}</>;
}
/** A good role that wants someone further along. The year you'd fit is the heading above it, so the row says why and offers to bring it back. */
function EarlyRow({ m }: { m: Match }) {
  const e = m.early!, t = asTarget(m);
  return <li className={`match${m.mark ? " marked" : ""}`}><OrgMark name={m.organization || m.title} /><div className="match-body">
    <div className="match-top"><a className="match-title" href={m.url} target="_blank" rel="noreferrer">{m.title}</a>{m.isNew && <span className="new">New</span>}</div>
    <small>{[m.organization, place(m.location)].filter(Boolean).join(", ")}</small><p>{m.reason}</p>
    <small className="source">{m.closed ? `This posting has closed. ` : ""}From <a href={m.evidenceUrl} target="_blank" rel="noreferrer">{m.source}</a>, checked {ago(m.checkedAt)}.</small>
  </div><div className="row-actions">{m.mark && m.opportunityId ? <MarkBox mark={m.mark} id={m.opportunityId} row={m.id} title={m.title} /> : <>
    <Button kind="plain" icon={e.now ? <Bookmark size={15} /> : <Bell size={15} />} aria-label={`${e.now ? "Save" : "Remind me about"} ${m.title}`} title={e.now ? "Put it on your list" : `Put it on your list in ${formatDate(e.back, "", "month")}`} onClick={() => act(actOn(m.id, "later"), e.now ? "Saved to your list" : `It'll be back in ${formatDate(e.back, "", "month")}`)}><span>{e.now ? "Save" : "Remind me"}</span></Button>
    <IconButton label={`Not for me: ${m.title}`} title="Not for me" onClick={() => remove([t])}><Trash2 size={16} /></IconButton></>}</div></li>;
}
/** What a search found on your own list, so you know before you apply twice. */
function OnYourList({ mine, today, q }: { mine: { items: Mine[]; total: number }; today: string; q: string }) {
  if (!mine.total) return null;
  return <section className="mine" aria-label="On your list"><h2>On your list</h2><ul>{mine.items.map((i) => <li key={i.id}><OrgMark name={i.organization || i.title} /><div><button type="button" className="match-title" onClick={() => openItem(i.id)}>{i.title}</button><small>{[i.organization, i.season].filter(Boolean).join(", ")}</small></div>
    <MarkBox mark={i.mark} id={i.id} row={i.id} title={i.title} text={i.appliedOn && i.mark === "applied" ? `${i.label} ${formatDate(i.appliedOn, today)}` : i.label} /></li>)}</ul>
    {mine.total > mine.items.length && <button type="button" className="link" onClick={() => { try { localStorage.setItem("shortlist:all:filters", JSON.stringify({ q })); } catch { /* private mode */ } go("/opportunities"); }}>See all {mine.total} on your list</button>}</section>;
}

/** One application at a time. The line-up is set when you open the page, so nothing moves while you work through it. */
export function ApplyMode({ detail }: { detail: boolean }) {
  const [d, setD] = useState<{ today: string; items: Match[] } | null>(null), [error, setError] = useState<Error | null>(null), [at, setAt] = useState(0), [done, setDone] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false);
  const load = () => { setError(null); api<{ today: string; items: Match[] }>("/queue").then((r) => { setD(r); setAt(0); setDone({}); }, setError); };
  useEffect(load, []);
  // Undo from the message puts the last one back in front of you.
  const last = useRef<string | null>(null);
  useEffect(() => { const f = () => { const id = last.current; if (!id) return; last.current = null; setDone((o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== id))); setAt((x) => Math.max(0, d?.items.findIndex((i) => i.id === id) ?? x)); }; addEventListener("shortlist:undone", f); return () => removeEventListener("shortlist:undone", f); }, [d]);
  const m = d?.items[at], sent = Object.values(done).filter((x) => x === "Applied").length;
  const step = async (label: string, work: () => Promise<unknown>) => { if (!m || busy) return; setBusy(true); const ok = await work(); setBusy(false); if (ok) { last.current = m.id; setDone((o) => ({ ...o, [m.id]: label })); setAt((n) => n + 1); } };
  const applied = () => step("Applied", () => markApplied([asTarget(m!)])), drop = () => step("Deleted", () => remove([asTarget(m!)])), save = () => step("Saved", () => act(api(`/discover/${m!.id}`, "POST", { action: "shortlist" }), "Saved to your list"));
  const open = () => document.querySelector<HTMLAnchorElement>(".focus-card .btn.primary")?.click(), move = (n: number) => setAt((x) => Math.max(0, Math.min(d?.items.length ?? 0, x + n)));
  useEffect(() => { const k = (e: KeyboardEvent) => {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || detail || document.querySelector("dialog[open],.popover")) return;
    if (e.key === "ArrowLeft") move(-1); else if (e.key === "Escape") go("/"); else if (!m) return;
    else if (e.key === "o" || (e.key === "Enter" && !/^(BUTTON|A)$/.test((e.target as HTMLElement).tagName))) { e.preventDefault(); open(); } else if (e.key === "s" || e.key === "ArrowRight") move(1); else if (done[m.id]) return; else if (e.key === "a") void applied(); else if (["d", "Backspace", "Delete"].includes(e.key)) { e.preventDefault(); void drop(); }
  }; addEventListener("keydown", k); return () => removeEventListener("keydown", k); });
  if (error) return <Problem error={error} retry={load} />;
  if (!d) return <Loading rows={8} />;
  if (!m) return <div className="focus"><Empty title={d.items.length ? "That's everything worth applying to right now" : "Nothing strong is open right now"}><p>{sent ? `You applied to ${sent} just now. ` : ""}New listings are checked every day.</p><Button kind="primary" onClick={() => go("/")}>Back to Home</Button>{at > 0 && <Button kind="quiet" onClick={() => move(-1)}>Go back one</Button>}</Empty></div>;
  const lib = m.from === "library", was = done[m.id];
  return <div className="focus"><div className="focus-top"><IconButton label="Previous" disabled={at === 0} onClick={() => move(-1)}><ArrowLeft size={17} /></IconButton><span className="count">{at + 1} of {d.items.length}</span><span className="spacer" />{sent > 0 && <span className="count">{sent} applied</span>}<Button kind="quiet" onClick={() => go("/")}>Stop</Button></div>
    <article className="focus-card" key={m.id} aria-label={m.title}><h2>{m.title}</h2><p className="focus-org">{[m.organization, place(m.location)].filter(Boolean).join(", ")}</p>
      <dl className="focus-facts">{m.compensation && <div><dt>Pay</dt><dd>{m.compensation}</dd></div>}<div><dt>Deadline</dt><dd>{m.deadline ? `${relativeDate(m.deadline.date, d.today, m.deadline.precision)}${m.deadline.confirmed ? "" : ", not confirmed"}` : m.availability === "rolling" ? "Rolling" : "Not listed"}</dd></div><div><dt>Why</dt><dd>{m.reason}</dd></div>{m.checks.length > 0 && <div><dt>Check first</dt><dd>{m.checks.slice(0, 3).join(". ")}</dd></div>}</dl>
      {m.about && <p className="focus-about">{m.about}</p>}
      {lib && <button type="button" className="link small" onClick={() => openItem(m.id)}>Notes and details</button>}
      {was ? <p className="confirmed"><Check size={14} />{was}</p> : null}
      <div className="focus-actions"><ApplyLink t={asTarget(m)} kind="primary" label="Open application" />{!was && <><Button icon={<Check size={15} />} disabled={busy} onClick={applied}>I applied</Button>{!lib && <Button kind="quiet" icon={<Bookmark size={15} />} disabled={busy} onClick={save}>Save</Button>}</>}<Button kind="quiet" onClick={() => move(1)}>{was ? "Next" : "Skip for now"}</Button>{!was && <Button kind="quiet" icon={<Trash2 size={15} />} disabled={busy} onClick={drop}>{lib ? "Delete" : "Not for me"}</Button>}</div>
    </article><p className="small muted wide-only">Press O to open it, A when you've applied, S to skip, D to delete.</p></div>;
}

export function CalendarPage() {
  const phone = useMedia("(max-width: 720px)"), [mode, setMode] = useStored<"month" | "agenda" | "">("calendar", ""), view = mode || (phone ? "agenda" : "month");
  const now = new Date(), [month, setMonth] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`);
  const shift = (n: number) => { const [y, m] = month.split("-").map(Number) as [number, number], t = y * 12 + m - 1 + n; setMonth(`${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}-01`); };
  const start = addDays(month, -weekday(month)), days = Array.from({ length: 42 }, (_, i) => addDays(start, i)), weeks = days[35]!.slice(0, 7) === month.slice(0, 7) ? 6 : 5;
  const from = view === "month" ? start : month, to = view === "month" ? days[41]! : addDays(month, 92);
  const { data: d, error, refetch } = useApi<{ today: string; items: CalendarEntry[] }>(`/calendar?from=${from}&to=${to}`), items = d?.items ?? [], loose = items.filter((e) => e.precision === "month"), dated = items.filter((e) => e.precision !== "month");
  const label = new Date(`${month}T12:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" }), groups = Object.entries(Object.groupBy(dated, (e) => e.date)) as [string, CalendarEntry[]][];
  return <><div className="toolbar"><h2 className="month-name" aria-live="polite">{label}</h2><IconButton label="Previous month" onClick={() => shift(-1)}><ChevronLeft size={17} /></IconButton><IconButton label="Next month" onClick={() => shift(1)}><ChevronRight size={17} /></IconButton><Button kind="quiet" onClick={() => setMonth((d?.today ?? month).slice(0, 7) + "-01")}>Today</Button><span className="spacer" /><AddAll />
    <div className="segmented text" role="group" aria-label="View"><button type="button" aria-pressed={view === "month"} onClick={() => setMode("month")}>Month</button><button type="button" aria-pressed={view === "agenda"} onClick={() => setMode("agenda")}>Agenda</button></div></div>
    {error && <Problem error={error} retry={refetch} stale={!!d} />}
    {!d ? !error && <Loading rows={8} /> : view === "month" ? <div className="month" role="grid" aria-label={label}><div className="week-names" role="row">{["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((x) => <span role="columnheader" key={x}>{x}</span>)}</div>
      {Array.from({ length: weeks }, (_, w) => <div role="row" className="week" key={w}>{days.slice(w * 7, w * 7 + 7).map((day) => { const list = dated.filter((e) => e.date === day), max = 3; return <div role="gridcell" key={day} className={`day${day.slice(0, 7) !== month.slice(0, 7) ? " other" : ""}${day === d.today ? " today" : ""}`}><time dateTime={day}>{+day.slice(8)}</time>
        {list.slice(0, list.length > max ? max - 1 : max).map((e) => <CalEvent key={e.type + e.id} e={e} />)}
        {list.length > max && <Popover label={formatDate(day, d.today)} align="start" button={(p) => <button type="button" className="cal-more" {...p}>{list.length - max + 1} more</button>}>{() => <div className="cal-pop"><h3>{formatDate(day, d.today)}</h3>{list.map((e) => <CalEvent key={e.type + e.id} e={e} />)}</div>}</Popover>}</div>; })}</div>)}</div>
      : groups.length ? <div className="agenda-days">{groups.map(([day, list]) => <section key={day}><h3 className={day === d.today ? "is-today" : ""}>{relativeDate(day, d.today)}<small>{new Date(`${day}T12:00`).toLocaleDateString("en-US", { weekday: "long" })}</small></h3><ul className="agenda">{list.map((e) => <AgendaRow key={e.type + e.id} e={e} today={d.today} headed />)}</ul></section>)}</div> : <Empty title="No dates in this stretch">Deadlines, tasks, and interviews from your opportunities appear here.</Empty>}
    {loose.length > 0 && <section className="loose"><h3>Exact day not known</h3>{loose.map((e) => <CalEvent key={e.id} e={e} month={formatDate(e.date, "", "month")} />)}</section>}
    <ul className="legend">{(["deadline", "opening", "target", "recommendation", "assessment", "interview", "follow_up", "decision", "task"] as const).map((t) => <li key={t}><i className={`dot ev-${t}`} />{t === "task" ? "Task" : EVENT_TYPES[t]}</li>)}</ul></>;
}
const CalEvent = ({ e, month }: { e: CalendarEntry; month?: string }) => { const kind = e.type === "task" ? e.label : EVENT_TYPES[e.type as "deadline"]; return <button type="button" className={`cal-event${e.settled ? " settled" : ""}`} title={`${kind}: ${e.title}`} onClick={() => openItem(e.opportunityId)}><i className={`dot ev-${e.type}`} /><span>{month && `${month}, `}{e.time && `${formatTime(e.time)} `}<span className="sr">{kind}: </span>{e.type === "task" ? e.label : e.title}</span></button>; };

const KINDS: Record<Suggestion["kind"], string> = { confirmation: "Application received", assessment: "Assessment", interview: "Interview", documents: "Something's missing", rejection: "Decision", offer: "Good news" };
export function Updates() {
  const { data, error, refetch } = useApi<Suggestion[]>("/suggestions"), { data: s } = useApi<any>("/settings"), gmail = s?.connections.find((c: any) => c.provider === "gmail");
  return <div className="narrow"><p className="quiet">Updates found in your email. Nothing changes until you confirm it.</p>{error && <Problem error={error} retry={refetch} stale={!!data} />}
    {!data ? !error && <Loading /> : data.length ? <ul className="updates">{data.map((x) => <Update key={x.id} s={x} />)}</ul>
      : <Empty title="Nothing to review">{gmail ? `Gmail was checked ${ago(gmail.lastSuccessAt)}.` : <>Connect Gmail to catch confirmations and interview requests you forgot to log. <A to="/settings/gmail">Set it up</A></>}</Empty>}</div>;
}
function Update({ s }: { s: Suggestion }) {
  const [edit, setEdit] = useState(false), [f, setF] = useState({ title: s.title, organization: s.organization, status: s.status ?? "", target: s.match?.id ?? "" }), [picked, setPicked] = useState("");
  const send = (b: object, text: string) => act(api(`/suggestions/${s.id}`, "POST", b), text), confirm = () => {
    const target = edit ? f.target : s.match?.id ?? picked;
    return send({ action: "confirm", ...(target === "new" || (edit && !target) ? { createNew: true } : target ? { opportunityId: target } : {}), ...(edit && { title: f.title, organization: f.organization, ...(f.status && { status: f.status }) }) }, "Updated");
  };
  const choices = [...(s.match ? [s.match] : []), ...s.options];
  return <li className="update"><div className="update-head"><StageMark group={s.status ? STATUSES[s.status].group : "preparing"} /><b>{KINDS[s.kind]}</b><span className="muted small">{ago(s.receivedAt)}</span></div>
    <h3>{s.match?.title ?? (s.title || "Application")}{(s.match?.organization ?? s.organization) && <span>, {s.match?.organization ?? s.organization}</span>}</h3>
    <blockquote>{s.excerpt}</blockquote><p className="small muted">{s.sender.replace(/<.*>/, "").replace(/"/g, "").trim()}, “{s.subject}” <a href={s.link} target="_blank" rel="noreferrer">Open email</a></p>
    {!s.match && s.options.length > 0 && !edit && <Pick value={picked} onChange={setPicked} choices={s.options} />}
    {edit && <div className="inline-form"><input className="input" aria-label="Name" placeholder="Name" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /><input className="input" aria-label="Organization" placeholder="Organization" value={f.organization} onChange={(e) => setF({ ...f, organization: e.target.value })} /><select className="input" aria-label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as Status })}>{!s.status && <option value="">Keep the current status</option>}{STATUS_KEYS.map((k) => <option key={k} value={k}>{STATUSES[k].label}</option>)}</select><select className="input" aria-label="Apply to" value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })}><option value="">Add as a new item</option>{choices.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></div>}
    <p className="change">{edit ? "Your edits will be applied" : picked === "new" && s.status ? `Add as ${STATUSES[s.status].label.toLowerCase()}` : picked && s.status ? `Move to ${STATUSES[s.status].label}` : s.change}</p>
    <div className="match-actions"><Button kind="primary" disabled={!edit && !s.match && s.options.length > 0 && !picked} onClick={confirm}>{!s.match && !picked && s.kind === "confirmation" ? "Add as applied" : "Confirm"}</Button><Button kind="quiet" onClick={() => setEdit(!edit)}>{edit ? "Cancel edits" : "Edit"}</Button><Button kind="quiet" onClick={() => send({ action: "dismiss" }, "Dismissed")}>Dismiss</Button></div></li>;
}
const Pick = ({ value, onChange, choices }: { value: string; onChange: (v: string) => void; choices: { id: string; title: string; status: Status }[] }) => <label className="field"><span>Which one is this about?</span><select className="input" value={value} onChange={(e) => onChange(e.target.value)}><option value="">Choose one</option>{choices.map((c) => <option key={c.id} value={c.id}>{c.title} ({STATUSES[c.status].label})</option>)}<option value="new">None of these, add a new item</option></select></label>;

interface Note { id: string; kind: string; title: string; body: string; link: string; opportunityId: string | null; createdAt: string; readAt: string | null }
export function Inbox({ data, today, close }: { data: { items: Note[]; unread: number } | undefined; today: string; close: () => void }) {
  const send = (action: string, ids: string[], extra = {}) => act(api("/notifications", "POST", { action, ids, ...extra }), null);
  const NAMES: Record<string, string> = { reminder: "Reminders", suggestion: "Email updates", matches: "New matches", change: "Listing changes", sync: "Connections" };
  const groups = Object.entries(NAMES).map(([k, l]) => [l, (data?.items ?? []).filter((n) => n.kind === k)] as const).filter(([, l]) => l.length);
  return <div className="inbox"><header><h2>Notifications</h2>{!!data?.unread && <button type="button" className="link" onClick={() => send("read", data.items.map((n) => n.id))}>Mark all read</button>}</header>
    {!groups.length && <p className="quiet">You're up to date.</p>}
    {groups.map(([l, list]) => <section key={l}><h3>{l}{list.length > 1 && <button type="button" className="link" onClick={() => send("dismiss", list.map((n) => n.id))}>Dismiss all</button>}</h3><ul>{list.map((n) => <li key={n.id} className={n.readAt ? "" : "unread"}><button type="button" className="note" onClick={() => { void send("read", [n.id]); close(); if (n.opportunityId) openItem(n.opportunityId); else if (n.link) go(n.link); }}><b>{n.title}</b><span>{n.body}</span><small>{ago(n.createdAt)}</small></button><IconButton label="Snooze until tomorrow" onClick={() => send("snooze", [n.id], { until: addDays(today, 1) })}><Clock size={14} /></IconButton><IconButton label="Dismiss" onClick={() => send("dismiss", [n.id])}><Check size={14} /></IconButton></li>)}</ul></section>)}</div>;
}
