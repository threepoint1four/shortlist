import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, Eye, Plus, RefreshCw, Star, Trash2, X } from "lucide-react";
import { AUDIENCES, AVAILABILITY, CATEGORIES, EVENT_TYPES, eventMatters, STATUSES, TYPES, type EventType, type OppDetail, type OppEvent, type Task } from "../../shared/model.ts";
import { addDays, formatDate, formatTime, relativeDate } from "../../shared/dates.ts";
import { act, ago, api, closeItem, toast, typing, useApi, useMedia } from "./lib.tsx";
import { Button, IconButton, Loading, OrgMark, Popover, Problem, StageMark, When } from "./ui.tsx";
import { AddDate } from "./calendar.tsx";
import { ApplyLink, Outcome, SnoozeMenu, UNSENT, followUp, markApplied, remove, removeForever, requestMove, restore, snooze, star } from "./actions.tsx";

export function Detail({ id, today }: { id: string; today: string }) {
  const { data: d, error, refetch } = useApi<OppDetail>(`/opportunities/${id}`, { keep: false }), ref = useRef<HTMLElement>(null), phone = useMedia("(max-width: 860px)");
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, [id]);
  useEffect(() => { if (d?.extraction !== "pending") return; const t = setInterval(() => refetch(), 1500); return () => clearInterval(t); }, [d?.extraction, refetch]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("dialog[open],.popover") && !typing(e)) closeItem(); }; addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, []);
  return <aside ref={ref} className="detail" tabIndex={-1} role="dialog" aria-modal={phone} aria-label={d?.title ?? "Opportunity"}>
    {error && !d ? <><div className="detail-bar"><span className="spacer" /><IconButton label="Close" onClick={closeItem}><X size={18} /></IconButton></div><Problem error={error} retry={refetch} /></> : !d ? <><div className="detail-bar"><span className="spacer" /><IconButton label="Close" onClick={closeItem}><X size={18} /></IconButton></div><Loading rows={8} /></> : <Body key={d.id} d={d} today={today} />}
  </aside>;
}

function Body({ d, today }: { d: OppDetail; today: string }) {
  const p = `/opportunities/${d.id}`, save = (b: object, text?: string) => act(api(p, "PATCH", b), text ?? null), meta = new Map(d.fields.map((f) => [f.field, f]));
  const review = d.fields.filter((f) => !f.confirmed && ["title", "organization", "season", "location", "compensation", "eligibility", "requirements", "availability", "eligibilityState"].includes(f.field) && (f.field !== "eligibilityState" || d.eligibilityState !== "uncertain"));
  const confirm = (field: string) => act(api(`${p}/confirm-field`, "POST", { field }), null);
  const open = d.applyUrl ?? d.url;
  return <>
    <div className="detail-bar">
      <button type="button" className="status-btn" onClick={() => requestMove([d])}><StageMark group={d.group} />{STATUSES[d.status].label}</button><span className="spacer" />
      <IconButton label={d.priority === "starred" ? "Remove star" : "Star"} aria-pressed={d.priority === "starred"} onClick={() => star(d)}><Star size={17} fill={d.priority === "starred" ? "currentColor" : "none"} /></IconButton>
      <SnoozeMenu today={today} onPick={(u) => snooze(d, u, today)} />
      <IconButton label={d.archivedAt ? "Delete forever" : "Delete"} onClick={() => (d.archivedAt ? removeForever([d]) : remove([d]))}><Trash2 size={17} /></IconButton>
      <IconButton label="Close" onClick={closeItem}><X size={19} /></IconButton>
    </div>
    <div className="detail-scroll">
      <header className="detail-head"><OrgMark name={d.organization || d.title} /><div><Edit className="title" value={d.title} label="Name" onSave={(title) => save({ title })} required /><Edit className="org" value={d.organization} label="Organization" placeholder="Add organization" onSave={(organization) => save({ organization })} /></div></header>
      {d.archivedAt && <p className="notice">You deleted this. <button type="button" className="link" onClick={() => restore([d.id])}>Put it back on your list</button></p>}
      {d.snoozedUntil && d.snoozedUntil > today && <p className="notice">{d.held ? <>Set aside until {formatDate(d.snoozedUntil, today)}, when {d.season} postings start to appear.</> : <>Snoozed until {formatDate(d.snoozedUntil, today)}.</>} <button type="button" className="link" onClick={() => save({ snoozedUntil: null }, "Back in your list")}>Bring it back</button></p>}
      {d.extraction === "pending" && <p className="notice"><RefreshCw size={14} className="spin" />Reading the page for details…</p>}
      {d.extraction === "failed" && <p className="notice warn">{d.extractionError} Your link is saved. <button type="button" className="link" onClick={() => act(api(`${p}/extract`, "POST", {}), null)}>Try again</button></p>}
      {d.extraction === "done" && d.extractionError && <p className="notice">{d.extractionError} Add it below if it's right.</p>}

      <div className="next-box"><div><small>Next</small><b>{d.next.text}</b>{d.next.nudge ? <span className="muted">{d.next.nudge.why}</span> : d.nextDate && <span className={d.nextDate.overdue ? "overdue" : "muted"}>{d.nextDate.type === "task" ? "Due" : EVENT_TYPES[d.nextDate.type]} {relativeDate(d.nextDate.date, today, d.nextDate.precision).replace(/^(Today|Tomorrow|Yesterday)/, (w) => w.toLowerCase())}</span>}</div>
        <div className="next-actions">{d.next.nudge && <Button icon={<Check size={15} />} onClick={() => followUp(d, "done")}>I followed up</Button>}{(d.next.taskId || d.next.eventId) && <Button icon={<Check size={15} />} onClick={() => act(api(`${p}/${d.next.taskId ? "tasks" : "events"}`, "POST", { id: d.next.taskId ?? d.next.eventId, done: true }), "Done")}>Done</Button>}
          {open && <ApplyLink t={d} kind="plain" label={UNSENT.includes(d.group) && d.availability !== "upcoming" && d.type !== "outreach" ? "Apply" : "Open site"} />}
          {!d.archivedAt && (UNSENT.includes(d.group) ? <Button kind="primary" icon={<Check size={15} />} onClick={() => markApplied([d])}>{d.type === "outreach" ? "Mark as sent" : "Mark as applied"}</Button> : d.group !== "closed" && <Outcome item={d} kind="plain" />)}</div>
        {d.next.nudge && <p className="small links"><button type="button" className="link" onClick={() => followUp(d, "later")}>Remind me in a week</button><button type="button" className="link" onClick={() => followUp(d, "never")}>No follow-up needed</button></p>}
        {d.weak && d.lane === "skip" && <p className="small muted">Probably skip: {d.weak[0]!.toLowerCase() + d.weak.slice(1)}. <button type="button" className="link" onClick={() => star(d)}>Keep it anyway</button></p>}</div>

      <Tasks d={d} today={today} />
      <Dates d={d} today={today} meta={meta} />
      {d.type === "outreach" && <Research d={d} save={save} />}

      <section className="block"><h3>Details</h3><dl className="facts">
        {(d.appliedOn || d.appliedUnknown) && <Fact label="Applied"><When type="date" label="Date applied" hint="Set date" className="" max={today} defaultValue={d.appliedOn ?? ""} key={d.appliedOn} onBlur={(e) => { if (e.target.value && e.target.value !== d.appliedOn) void save({ appliedOn: e.target.value }); }} />{d.appliedUnknown && <small className="muted">Date not known</small>}</Fact>}
        <Fact label="Type"><Select value={d.type} options={TYPES} label="Type" onChange={(type) => save({ type })} /></Fact>
        <Fact label="Category"><Select value={d.category} options={CATEGORIES} label="Category" onChange={(category) => save({ category })} /></Fact>
        <Fact label="Availability"><Select value={d.availability} options={AVAILABILITY} label="Availability" onChange={(availability) => save({ availability })} /></Fact>
        <Fact label="Priority"><Select value={d.priority} options={{ starred: "Starred", normal: "Normal", low: "Low" }} label="Priority" onChange={(priority) => save({ priority })} /></Fact>
        <Fact label="Eligibility"><Select value={d.eligibilityState} options={{ eligible: "Looks eligible", uncertain: "Not confirmed", ineligible: "Not eligible" }} label="Eligibility" onChange={(eligibilityState) => save({ eligibilityState })} /></Fact>
        <Fact label="Class year"><Select value={d.audience} options={{ "": "Not stated", ...AUDIENCES }} label="Class year" onChange={(audience) => save({ audience })} /></Fact>
        {([["season", "Season"], ["location", "Location"], ["compensation", "Pay"]] as const).map(([k, l]) => <Fact key={k} label={l}><Edit value={d[k]} label={l} placeholder="Add" onSave={(v) => save({ [k]: v })} /></Fact>)}
        <Fact label="Tags"><Edit value={d.tags.join(", ")} label="Tags, separated by commas" placeholder="Add" onSave={(v) => save({ tags: v.split(",") })} /></Fact>
        <Fact label="Link"><Edit value={d.url ?? ""} label="Link" placeholder="Add" onSave={(url) => save({ url: url || null })} /></Fact>
        <Fact label="Who can apply" wide><Edit value={d.eligibility} label="Who can apply" placeholder="Add" area onSave={(eligibility) => save({ eligibility })} /></Fact>
        <Fact label="Requirements" wide><Edit value={d.requirements} label="Requirements" placeholder="Add" area onSave={(requirements) => save({ requirements })} /></Fact>
        {d.summary && <Fact label="About" wide><Edit value={d.summary} label="About" area onSave={(summary) => save({ summary })} /></Fact>}
      </dl>
        {review.length > 0 && <details className="review"><summary>{review.length} {review.length === 1 ? "detail" : "details"} filled in automatically</summary><ul>{review.map((f) => <li key={f.field}><span><b>{({ eligibilityState: "Eligibility", compensation: "Pay" } as Record<string, string>)[f.field] ?? f.field[0]!.toUpperCase() + f.field.slice(1)}</b> from {({ extracted: "the linked page", official: "the employer's job board", discovery: "Discover", email: "an email" } as Record<string, string>)[f.source] ?? f.source}, {ago(f.checkedAt)}{f.evidence && <q>{f.evidence}</q>}</span><Button kind="quiet" onClick={() => confirm(f.field)}>Looks right</Button></li>)}</ul></details>}
      </section>

      <Links d={d} />
      <Contacts d={d} />
      <Notes d={d} save={save} />
      {d.url && <section className="block"><label className="check-line"><input type="checkbox" checked={d.watch} onChange={(e) => save({ watch: e.target.checked }, e.target.checked ? "Watching for changes" : "Stopped watching")} /><Eye size={15} />Check this page daily for changes</label>{d.watch && <p className={`small ${d.watchError ? "warn" : "muted"}`}>{d.watchError ?? (d.watchCheckedAt ? `Last checked ${ago(d.watchCheckedAt)}` : "First check runs with the next daily update")}</p>}</section>}
      <section className="block"><h3>History</h3><ol className="timeline">{d.history.map((h) => <li key={h.id}><span>{h.text}</span><time dateTime={h.at}>{ago(h.at)}</time></li>)}</ol></section>
    </div>
  </>;
}
const Fact = ({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) => <div className={wide ? "wide" : ""}><dt>{label}</dt><dd>{children}</dd></div>;
const Select = ({ value, options, label, onChange }: { value: string; options: Record<string, string>; label: string; onChange: (v: string) => void }) => <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>{Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>;

function Edit({ value, label, onSave, placeholder, area, className, required }: { value: string; label: string; onSave: (v: string) => void; placeholder?: string; area?: boolean; className?: string; required?: boolean }) {
  const [v, set] = useState(value), [on, setOn] = useState(false), box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (!on) set(value); }, [value, on]);
  const done = () => { setOn(false); const t = v.trim(); if (required && !t) return set(value); if (t !== value) onSave(t); };
  // One element for reading and editing, so nothing shifts when you click.
  useEffect(() => { const e = box.current; if (e) { e.style.height = "0"; e.style.height = `${e.scrollHeight}px`; } }, [v]);
  return <textarea ref={box} rows={1} className={`edit ${className ?? ""}`} aria-label={label} placeholder={placeholder} value={v} onFocus={() => setOn(true)} onChange={(e) => set(area ? e.target.value : e.target.value.replace(/\n/g, " "))} onBlur={done} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); set(value); requestAnimationFrame(() => box.current?.blur()); } if (e.key === "Enter" && (!area || e.metaKey)) { e.preventDefault(); e.currentTarget.blur(); } }} />;
}

function Tasks({ d, today }: { d: OppDetail; today: string }) {
  const p = `/opportunities/${d.id}/tasks`, [adding, setAdding] = useState(false);
  const form = async (e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); const el = e.currentTarget, f = new FormData(el); if (!String(f.get("title")).trim()) return; if (await act(api(p, "POST", { title: f.get("title"), due: f.get("due") || null, ...(f.get("other") && { dependsOnOther: true }) }), null)) { el.reset(); el.querySelector("input")?.focus(); } };
  return <section className="block"><h3>Tasks{d.progress.total > 0 && <span className="muted"> {d.progress.done} of {d.progress.total} done</span>}<IconButton label="Add a task" onClick={() => setAdding(!adding)}><Plus size={16} /></IconButton></h3>
    <ul className="tasks">{d.tasks.map((t) => <TaskRow key={t.id} t={t} today={today} p={p} />)}</ul>
    {(adding || !d.tasks.length) && <form className="inline-form" onSubmit={form}><input name="title" className="input" placeholder="Add a task, such as Ask for a reference" aria-label="Task" autoFocus={adding} /><When name="due" type="date" label="Due, optional" /><Button type="submit">Add</Button><label className="check-line full"><input type="checkbox" name="other" />Someone else has to do this</label></form>}
  </section>;
}
function TaskRow({ t, today, p }: { t: Task; today: string; p: string }) {
  return <li className={t.doneAt ? "done" : ""}><input type="checkbox" checked={!!t.doneAt} aria-label={`Done: ${t.title}`} onChange={(e) => act(api(p, "POST", { id: t.id, done: e.target.checked }), e.target.checked ? "Done" : "Reopened")} /><span>{t.title}{t.dependsOnOther && !t.doneAt && <small className="muted">Depends on someone else</small>}</span>
    <Popover label={`Due date for ${t.title}`} button={(b) => <button type="button" className={`date-btn${t.due && t.due < today && !t.doneAt ? " overdue" : ""}`} {...b}>{t.due ? relativeDate(t.due, today) : "Set date"}</button>}>{(close) => <div className="pop-form"><When type="date" label="Due date" defaultValue={t.due ?? ""} onChange={(e) => { if (e.target.value.length === 10 && e.target.value > "2000") void act(api(p, "POST", { id: t.id, due: e.target.value }), null); }} />{t.due && <Button kind="quiet" onClick={() => { close(); void act(api(p, "POST", { id: t.id, due: null }), null); }}>Clear</Button>}</div>}</Popover>
    <IconButton label={`Remove ${t.title}`} onClick={() => act(api(`${p}/${t.id}`, "DELETE"), "Removed task")}><X size={14} /></IconButton></li>;
}

function Dates({ d, today, meta }: { d: OppDetail; today: string; meta: Map<string, { evidence: string; sourceUrl: string }> }) {
  const p = `/opportunities/${d.id}/events`, [adding, setAdding] = useState(false);
  const form = async (e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget); if (await act(api(p, "POST", { type: f.get("type"), date: f.get("date"), time: f.get("time") || null, note: f.get("note") }), "Added date")) setAdding(false); };
  return <section className="block"><h3>Dates<IconButton label="Add a date" onClick={() => setAdding(!adding)}><Plus size={16} /></IconButton></h3>
    {!d.events.length && !adding && <p className="muted small">No dates yet. <button type="button" className="link" onClick={() => setAdding(true)}>Add a deadline</button></p>}
    <ul className="tasks dates">{d.events.map((e) => <EventRow key={e.id} e={e} d={d} today={today} p={p} evidence={meta.get(`event:${e.type}:${e.date}`)?.evidence} />)}</ul>
    {adding && <form className="inline-form" onSubmit={form}><select name="type" className="input" aria-label="Type of date" defaultValue={d.group === "waiting" ? "follow_up" : "deadline"}>{Object.entries(EVENT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select><When name="date" type="date" required label="Date" /><When name="time" type="time" label="Time, optional" /><input name="note" className="input full" placeholder="Note, optional" aria-label="Note" /><Button type="submit">Add</Button></form>}
    {d.group === "waiting" && !d.next.nudge && !d.events.some((e) => e.type === "follow_up" && !e.doneAt) && <p className="small"><span className="muted">Remind me to follow up in </span>{[7, 14].map((n) => <button key={n} type="button" className="link" onClick={() => act(api(p, "POST", { type: "follow_up", date: addDays(today, n) }), "Follow-up added")}>{n === 7 ? "a week" : "two weeks"}</button>).flatMap((x, i) => (i ? [" or ", x] : [x]))}</p>}
  </section>;
}
function EventRow({ e, d, today, p, evidence }: { e: OppEvent; d: OppDetail; today: string; p: string; evidence?: string }) {
  const ahead = !e.doneAt && e.date >= today && e.precision !== "month" && !d.archivedAt && eventMatters(e.type, d.status);
  return <li className={e.doneAt ? "done" : ""}><input type="checkbox" checked={!!e.doneAt} aria-label={`Done: ${EVENT_TYPES[e.type]}`} onChange={(x) => act(api(p, "POST", { id: e.id, done: x.target.checked }), x.target.checked ? "Done" : "Reopened")} />
    <span>{EVENT_TYPES[e.type as EventType]}{e.note && <small className="muted">{e.note}</small>}{!e.confirmed && !e.doneAt && <small className="warn">Not confirmed{evidence && `: “${evidence}”`} <button type="button" className="link" onClick={() => act(api(p, "POST", { id: e.id, confirmed: true }), "Date confirmed")}>Confirm</button></small>}</span>
    <Popover label="Change date" button={(b) => <button type="button" className={`date-btn${e.date < today && !e.doneAt && e.precision !== "month" ? " overdue" : ""}`} {...b}>{relativeDate(e.date, today, e.precision)}{e.time && `, ${formatTime(e.time)}`}{e.time && e.timezone && <small className="muted"> {e.timezone.split("/").at(-1)!.replace(/_/g, " ")}</small>}</button>}>{(close) => <form className="pop-form" onSubmit={(x) => { x.preventDefault(); const f = new FormData(x.currentTarget); close(); void act(api(p, "POST", { id: e.id, date: f.get("date"), time: f.get("time") || null, precision: "day", confirmed: true }), "Date changed"); }}><When name="date" type="date" required label="Date" defaultValue={e.date} /><When name="time" type="time" label="Time, optional" defaultValue={e.time ?? ""} /><Button type="submit" kind="primary">Save</Button></form>}</Popover>
    {ahead && <AddDate d={{ ...e, label: e.note, title: d.title, organization: d.organization, url: d.applyUrl ?? d.url }} />}
    <IconButton label={`Remove ${EVENT_TYPES[e.type]}`} onClick={() => act(api(`${p}/${e.id}`, "DELETE"), "Removed date")}><X size={14} /></IconButton></li>;
}

function Links({ d }: { d: OppDetail }) {
  const p = `/opportunities/${d.id}/links`, [adding, setAdding] = useState(false), KIND = { draft: "Draft", resume: "Resume", transcript: "Transcript", source: "Source", other: "Other" };
  return <section className="block"><h3>Materials<IconButton label="Add a link" onClick={() => setAdding(!adding)}><Plus size={16} /></IconButton></h3>
    {!d.links.length && !adding && <p className="muted small">Link the Google Docs, resume, or transcript you're using.</p>}
    <ul className="tasks">{d.links.map((l) => <li key={l.id}><ExternalLink size={14} className="muted" /><a href={l.url} target="_blank" rel="noreferrer">{l.label}</a><small className="muted">{KIND[l.kind]}</small><IconButton label={`Remove ${l.label}`} onClick={() => act(api(`${p}/${l.id}`, "DELETE"), "Removed link")}><X size={14} /></IconButton></li>)}</ul>
    {adding && <form className="inline-form" onSubmit={async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.currentTarget)); if (await act(api(p, "POST", f), "Added link")) setAdding(false); }}><input name="url" className="input full" placeholder="Paste a link" aria-label="Link" required autoFocus /><input name="label" className="input" placeholder="Label, such as Essay draft" aria-label="Label" /><select name="kind" className="input" aria-label="Kind">{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select><Button type="submit">Add</Button></form>}
  </section>;
}
function Contacts({ d }: { d: OppDetail }) {
  const p = `/opportunities/${d.id}`, [adding, setAdding] = useState(false);
  return <section className="block"><h3>People<IconButton label="Add a person" onClick={() => setAdding(!adding)}><Plus size={16} /></IconButton></h3>
    <ul className="tasks">{d.contacts.map((c) => <li key={c.id}><span>{c.name}{(c.role || c.email) && <small className="muted">{[c.role, c.email].filter(Boolean).join(", ")}</small>}</span><IconButton label={`Remove ${c.name}`} onClick={() => act(api(`${p}/contacts/${c.id}`, "DELETE"), "Removed contact")}><X size={14} /></IconButton></li>)}</ul>
    {adding && <form className="inline-form" onSubmit={async (e) => { e.preventDefault(); if (await act(api(`${p}/contacts`, "POST", Object.fromEntries(new FormData(e.currentTarget))), "Added contact")) setAdding(false); }}><input name="name" className="input" placeholder="Name" aria-label="Name" required autoFocus /><input name="role" className="input" placeholder="Role" aria-label="Role" /><input name="email" type="email" className="input" placeholder="Email" aria-label="Email" /><Button type="submit">Add</Button></form>}
    <form className="inline-form" onSubmit={async (e) => { e.preventDefault(); const el = e.currentTarget, text = new FormData(el).get("text"); if (text && (await act(api(`${p}/log`, "POST", { text }), "Added to history"))) el.reset(); }}><input name="text" className="input" placeholder="Log a conversation or email" aria-label="Log a conversation or email" /><Button type="submit">Log</Button></form>
  </section>;
}
function Research({ d, save }: { d: OppDetail; save: (b: object) => void }) {
  return <section className="block"><h3>Research</h3><dl className="facts">{([["professor", "Professor"], ["lab", "Lab"], ["funding", "Funding"], ["interests", "Interests"], ["papers", "Papers to read"], ["outcome", "Outcome"]] as const).map(([k, l], i) => <Fact key={k} label={l} wide={i > 2}><Edit value={d.research[k]} label={l} placeholder="Add" area={i > 2} onSave={(v) => save({ [k]: v })} /></Fact>)}</dl></section>;
}
/** Notes save as you pause, and a failed save keeps your text on screen with a clear message. */
function Notes({ d, save }: { d: OppDetail; save: (b: object) => Promise<unknown> }) {
  const [v, set] = useState(d.notes), [state, setState] = useState<"saved" | "typing" | "failed">("saved"), latest = useRef(v), stored = useRef(d.notes);
  latest.current = v;
  const push = async () => { if (latest.current === stored.current) return; const sent = latest.current, ok = await save({ notes: sent }); if (ok) { stored.current = sent; if (latest.current === sent) setState("saved"); } else setState("failed"); };
  const pushRef = useRef(push); pushRef.current = push;
  useEffect(() => { if (v === stored.current) return; setState("typing"); const t = setTimeout(() => pushRef.current(), 700); return () => clearTimeout(t); }, [v]);
  useEffect(() => () => { void pushRef.current(); }, []);
  return <section className="block"><h3>Notes<span className={`small ${state === "failed" ? "warn" : "muted"}`} aria-live="polite">{state === "typing" ? "Saving…" : state === "failed" ? "Not saved" : ""}</span></h3><textarea className="input notes" rows={5} aria-label="Notes" placeholder="Anything worth remembering" value={v} onChange={(e) => set(e.target.value)} />{state === "failed" && <Button onClick={() => { void push(); toast({ text: "Trying again" }); }}>Save again</Button>}</section>;
}
