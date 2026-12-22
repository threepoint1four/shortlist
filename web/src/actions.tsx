import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowRight, Bell, BellOff, Bookmark, CalendarCheck, Check, ChevronDown, Circle, Clock, Ellipsis, ExternalLink, Pencil, Star, Trash2 } from "lucide-react";
import { GROUPS, STATUSES, moveChoices, statusesIn, type Group, type Mark, type OppItem, type OppType, type Status } from "../../shared/model.ts";
import { addDays, formatDate, weekday } from "../../shared/dates.ts";
import { WEB, act, ago, api, closeItem, openItem, plural, toast, here } from "./lib.tsx";
import { Button, Dialog, IconButton, MenuItem, Popover, StageMark, When } from "./ui.tsx";

export type Movable = Pick<OppItem, "id" | "title" | "type" | "status">;
/** Anything you can apply to or delete: something on your list, or a listing in Discover. */
export interface Target { id: string; title: string; organization?: string; type?: OppType; status?: Status; url?: string | null; applyUrl?: string | null; from?: "library" | "discovery" }
export const UNSENT: Group[] = ["saved", "shortlisted", "preparing"];
const short = (t: string) => (t.length > 46 ? `${t.slice(0, 44).trim()}…` : t), named = (l: Target[]) => (l.length === 1 ? short(l[0]!.title) : plural(l.length, "item"));
let today = "";

/** On your computer this reads every source again. The website can only ask for GitHub's newest file, so it says how old that is. */
export async function checkNow() {
  const r = await act(api<{ newer?: boolean; at?: string }>("/run/discovery", "POST", {}), WEB ? null : "Checking sources. This can take a minute");
  if (WEB && r) toast({ text: r.newer ? "New listings are in" : `You have the latest, from ${ago(r.at)}. New ones come every morning` });
}

// ---------- Discover rows you've acted on ----------
// They keep their place, marked, until you leave the page. The server is told which ones before anything changes, so a row never blinks out.
let held: string[] = [];
const watching = new Set<() => void>(), setHeld = (l: string[]) => { held = l; watching.forEach((f) => f()); };
let last = "";
const hold = (id: string) => { if (here() !== "/discover") return; last = id; if (!held.includes(id)) setHeld([...held, id].slice(-200)); };
export const useHeld = () => { useEffect(() => () => { held = []; }, []); return useSyncExternalStore((f) => { watching.add(f); return () => watching.delete(f); }, () => held); };
/** Save, start, apply to, or put away a listing from Discover. */
export const actOn = <T extends object>(id: string, action: string, extra: object = {}): Promise<T> => { if (["shortlist", "start", "applied", "later"].includes(action)) hold(id); return api<T>(`/discover/${id}`, "POST", { action, ...extra }); };
const MARKS = { applied: ["Applied", Check], started: ["Started", Pencil], saved: ["Saved", Bookmark], later: ["Reminder set", Bell], done: ["Finished", Check] } as const;
/** Green once you've applied, yellow while it's on your list, plain once it's over. Opens the item. */
export function MarkBox({ mark, id, row, title, text }: { mark: Mark; id: string; row: string; title: string; text?: string }) {
  const [name, Icon] = MARKS[mark], label = text ?? name, el = useRef<HTMLButtonElement>(null);
  // The button you pressed is gone, so the keyboard picks up from the box that replaced it.
  useEffect(() => { if (last === row && document.activeElement === document.body) el.current?.focus({ preventScroll: true }); }, [mark, row]);
  return <button ref={el} type="button" className={`btn mark ${mark}`} aria-label={`${label}: ${title}. Open it`} title="Open it on your list" onClick={() => openItem(id)}><Icon size={15} fill={mark === "saved" ? "currentColor" : "none"} /><span>{label}</span></button>;
}

/** Applied today, in one click. The date can be changed from the message that follows. */
export async function markApplied(items: Target[]): Promise<boolean> {
  const one = items[0]!, sent: Status = items.every((i) => i.type === "outreach") ? "contacted" : "applied";
  forget(items);
  const r = await act<{ undoId?: string; opportunityId?: string }>(one.from === "discovery" ? actOn(one.id, "applied") : api("/bulk", "POST", { ids: items.map((i) => i.id), action: "status", status: sent, appliedOn: today }));
  if (r) toast({ text: `Marked ${named(items)} as ${sent}`, undoId: r.undoId, action: { label: "Change date", run: () => requestApplied(items.map((i) => ({ id: r.opportunityId ?? i.id, title: i.title, type: i.type ?? "role", status: sent }))) } });
  return !!r;
}
/** Off your list, or out of Discover for good. Deleted items wait on the Deleted page in case you want them back. */
export async function remove(items: Target[]): Promise<boolean> {
  const one = items[0]!;
  forget(items);
  const r = one.from === "discovery" ? await act(actOn(one.id, "not_relevant"), "Removed. Similar ones will rank lower") : await act(api("/bulk", "POST", { ids: items.map((i) => i.id), action: "archive" }), `Deleted ${named(items)}`);
  if (r && items.some((i) => i.id === new URLSearchParams(location.search).get("open"))) closeItem();
  return !!r;
}
export const restore = (ids: string[]) => act(api("/bulk", "POST", { ids, action: "restore" }), ids.length === 1 ? "Back on your list" : `${plural(ids.length, "item")} back on your list`);
export async function removeForever(items: Target[]) {
  if (!window.confirm(`Delete ${items.length === 1 ? `“${items[0]!.title}”` : plural(items.length, "item")} forever? The history goes too, and this can't be undone.`)) return;
  if (items.some((i) => i.id === new URLSearchParams(location.search).get("open"))) closeItem();
  await act(api("/bulk", "POST", { ids: items.map((i) => i.id), action: "purge" }), "Deleted forever");
}

// ---------- applying, and coming back ----------
let left: { t: Target; at: number } | null = null, ask: ((t: Target | null) => void) | null = null;
const forget = (items: Target[]) => { if (left && items.some((i) => i.id === left!.t.id)) left = null; ask?.(null); };
/** Opens the application in a new tab and remembers which one, so coming back can ask how it went. */
export function ApplyLink({ t, label = "Apply", kind = "quiet", onOpen }: { t: Target; label?: string; kind?: string; onOpen?: () => void }) {
  const url = t.applyUrl ?? t.url;
  return url ? <a className={`btn ${kind}`} href={url} target="_blank" rel="noreferrer" title={`${label}: opens the site in a new tab`} aria-label={`${label}: ${t.title}`} onClick={(e) => { e.stopPropagation(); left = { t, at: Date.now() }; onOpen?.(); }}><ExternalLink size={15} /><span>{label}</span></a> : null;
}
export function AskHost() {
  const [t, set] = useState<Target | null>(null);
  ask = set;
  useEffect(() => {
    const back = () => { if (document.visibilityState !== "visible" || !left || Date.now() - left.at < 3000) return; if (here() !== "/apply") set(left.t); left = null; };
    document.addEventListener("visibilitychange", back); addEventListener("focus", back);
    return () => { document.removeEventListener("visibilitychange", back); removeEventListener("focus", back); };
  }, []);
  return t && <div className="bulk asked" role="region" aria-label="Did you apply?"><span>Did you apply to <b>{short(t.title)}</b>?</span><span className="spacer" />
    <Button kind="primary" onClick={() => void markApplied([t])}>Yes, applied</Button><Button kind="quiet" onClick={() => set(null)}>Not yet</Button><IconButton label="Delete it" onClick={() => void remove([t])}><Trash2 size={16} /></IconButton></div>;
}

let openMove: ((r: { items: Movable[]; group?: Group; status?: Status; done?: () => void } | null) => void) | null = null;

export async function move(items: Movable[], status: Status, extra: { appliedOn?: string | null; appliedUnknown?: boolean } = {}) {
  return act(api("/bulk", "POST", { ids: items.map((i) => i.id), action: "status", status, ...extra }), `Moved ${items.length === 1 ? items[0]!.title : plural(items.length, "item")} to ${STATUSES[status].label}`);
}
/** Dropping on a stage only asks a question when the stage could mean more than one thing. */
export function requestMove(items: Movable[], group?: Group, done?: () => void) {
  const types = new Set(items.map((i) => i.type)), choices = group ? moveChoices(group, types.size === 1 ? items[0]!.type : "role") : null;
  if (group === "waiting" && items.every((i) => i.type !== "outreach")) void markApplied(items).then(done);
  else if (choices?.length === 1) void move(items, choices[0]!).then(done);
  else openMove?.({ items, group, done });
}
export const requestApplied = (items: Movable[]) => openMove?.({ items, status: "applied" });

export function MoveHost({ today: now }: { today: string }) {
  today = now;
  const [req, set] = useState<{ items: Movable[]; group?: Group; status?: Status; done?: () => void } | null>(null), [date, setDate] = useState(today), [asking, setAsking] = useState(false);
  openMove = (r) => { set(r); setDate(today); setAsking(r?.status === "applied"); };
  if (!req) return null;
  const close = () => set(null), one = req.items.length === 1 ? req.items[0]! : null, type: OppType = one?.type ?? "role";
  const pick = (s: Status) => { if (s === "applied") return setAsking(true); close(); void move(req.items, s).then(req.done); };
  const applied = (x: object) => { close(); void move(req.items, "applied", x).then(req.done); };
  const row = (s: Status) => <MenuItem key={s} icon={<StageMark group={STATUSES[s].group} />} checked={one?.status === s} onClick={() => pick(s)}>{STATUSES[s].label}</MenuItem>;
  return <Dialog title={asking ? "When did you apply?" : req.group ? `Move to ${GROUPS.find((g) => g.key === req.group)!.label}` : `Move ${one ? one.title : plural(req.items.length, "item")}`} onClose={close}>
    {asking ? <form onSubmit={(e) => { e.preventDefault(); applied({ appliedOn: date }); }}><input type="date" className="input" value={date} max={today} required autoFocus onChange={(e) => setDate(e.target.value)} aria-label="Date applied" />
      <div className="dialog-actions"><Button kind="quiet" onClick={() => applied({ appliedUnknown: true })}>I don't remember</Button><Button kind="primary" type="submit">Mark as applied</Button></div></form>
      : req.group ? <><p className="muted">Which fits best?</p><div className="menu-list">{moveChoices(req.group, type).map(row)}</div></>
        : <div className="menu-list columns">{GROUPS.map((g) => <div key={g.key}><h3>{g.label}</h3>{statusesIn(g.key).map(row)}</div>)}</div>}
  </Dialog>;
}

export function SnoozeMenu({ today, onPick, button }: { today: string; onPick: (d: string) => void; button?: Parameters<typeof Popover>[0]["button"] }) {
  const monday = addDays(today, ((8 - weekday(today)) % 7) || 7);
  return <Popover label="Snooze until" button={button ?? ((p) => <IconButton label="Snooze" {...p}><Clock size={16} /></IconButton>)}>{(close) => <>
    {([["Tomorrow", addDays(today, 1)], ["Next Monday", monday], ["In two weeks", addDays(today, 14)], ["In a month", addDays(today, 30)]] as const).map(([l, d]) => <MenuItem key={l} onClick={() => { close(); onPick(d); }}>{l}<small>{formatDate(d, today)}</small></MenuItem>)}
    <label className="menu-date">Pick a date<When type="date" label="Pick a date" hint="Date" min={addDays(today, 1)} onChange={(e) => { if (e.target.value > today) { close(); onPick(e.target.value); } }} /></label></>}</Popover>;
}
export const snooze = (i: { id: string; title: string }, until: string, today: string) => act(api("/bulk", "POST", { ids: [i.id], action: "snooze", until }), `Snoozed until ${formatDate(until, today)}`);
export const star = (i: { id: string; priority: string }) => act(api("/bulk", "POST", { ids: [i.id], action: "priority", priority: i.priority === "starred" ? "normal" : "starred" }), i.priority === "starred" ? "Star removed" : "Starred");

/** Answers a nudge to follow up. */
export const followUp = (i: { id: string }, action: "done" | "later" | "never") => act(api(`/opportunities/${i.id}/nudge`, "POST", { action }), { done: "Followed up", later: `Reminder set for ${formatDate(addDays(today, 7), today)}`, never: "No follow-up needed" }[action]);

/** What came of an application you already sent. */
export function Outcome({ item, kind = "quiet" }: { item: Movable; kind?: "quiet" | "plain" }) {
  const next = moveChoices("next", item.type), end = (item.type === "outreach" ? ["confirmed", "declined"] : ["rejected", "withdrawn"]) as Status[];
  return <Popover label={`Update ${item.title}`} button={(p) => <Button {...p} kind={kind} icon={<ChevronDown size={15} />}><span>Update</span></Button>}>{(close) => [...next, ...end].filter((s) => s !== item.status).map((s) => <MenuItem key={s} icon={<StageMark group={STATUSES[s].group} size={15} />} onClick={() => { close(); void move([item], s); }}>{s === "offer" ? "Offer" : STATUSES[s].label}</MenuItem>)}</Popover>;
}
/** The same three things on every row: apply, mark it applied, delete it. The rest is one tap further in. */
export function RowActions({ item, today, weak }: { item: OppItem; today: string; weak?: boolean }) {
  if (item.archivedAt) return <div className="row-actions"><Button kind="quiet" onClick={() => restore([item.id])}>Restore</Button><IconButton label={`Delete ${item.title} forever`} onClick={() => removeForever([item])}><Trash2 size={16} /></IconButton></div>;
  const unsent = UNSENT.includes(item.group), stage = (s: Status) => act(api("/bulk", "POST", { ids: [item.id], action: "status", status: s }), "Started");
  return <div className="row-actions" onClick={(e) => e.stopPropagation()}>
    {unsent && <ApplyLink t={item} label={item.availability === "upcoming" || item.type === "outreach" ? "Open" : "Apply"} />}
    {unsent && (weak ? <Button kind="quiet" icon={<Star size={15} />} aria-label={`Keep ${item.title}`} title="Star it and keep it on your list" onClick={() => star(item)}><span>Keep</span></Button>
      : <Button kind="quiet" icon={<Circle size={15} />} aria-label={`Mark ${item.title} as applied`} title={item.type === "outreach" ? "Mark as sent today" : "Mark as applied today"} onClick={() => markApplied([item])}><span>{item.type === "outreach" ? "I sent it" : "I applied"}</span></Button>)}
    {!unsent && item.group !== "closed" && <Outcome item={item} />}
    <IconButton label={`Delete ${item.title}`} title="Delete" onClick={() => remove([item])}><Trash2 size={16} /></IconButton>
    <Popover label={`More for ${item.title}`} button={(p) => <IconButton label={`More for ${item.title}`} {...p} title="More"><Ellipsis size={16} /></IconButton>}>{(close) => <>
      {item.next.nudge && ([["done", "I followed up", Check], ["later", "Remind me in a week", Clock], ["never", "No follow-up needed", BellOff]] as const).map(([k, l, Icon]) => <MenuItem key={k} icon={<Icon size={15} />} onClick={() => { close(); void followUp(item, k); }}>{l}</MenuItem>)}
      <MenuItem icon={<Star size={15} fill={item.priority === "starred" ? "currentColor" : "none"} />} onClick={() => { close(); void star(item); }}>{item.priority === "starred" ? "Remove star" : "Star"}</MenuItem>
      {["saved", "shortlisted"].includes(item.group) && <MenuItem icon={<Pencil size={15} />} onClick={() => { close(); void stage(item.type === "outreach" ? "drafting" : "applying"); }}>I've started it</MenuItem>}
      {unsent && <MenuItem icon={<CalendarCheck size={15} />} onClick={() => { close(); requestApplied([item]); }}>Applied on another day…</MenuItem>}
      <MenuItem icon={<ArrowRight size={15} />} onClick={() => { close(); requestMove([item]); }}>Move to…</MenuItem>
      {!item.next.nudge && <MenuItem icon={<Clock size={15} />} onClick={() => { close(); void snooze(item, addDays(today, 7), today); }}>Snooze a week</MenuItem>}</>}</Popover>
  </div>;
}
