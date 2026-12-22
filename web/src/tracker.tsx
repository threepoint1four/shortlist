import { useEffect, useMemo, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Circle, Columns3, List as ListIcon, ListFilter, Search, Tag, Trash2, X } from "lucide-react";
import { ACTIVE_GROUPS, AREAS, AUDIENCES, AUDIENCE_FILTERS, CATEGORIES, GROUPS, STATUSES, type Group, type GroupPage, type OppItem } from "../../shared/model.ts";
import { A, act, api, openItem, plural, toast, typing, useApi, useDebounced, useMedia, useStored } from "./lib.tsx";
import { Button, DateLabel, Empty, IconButton, Loading, OrgMark, Popover, Problem, QuickFilters, StageMark } from "./ui.tsx";
import { RowActions, UNSENT, markApplied, remove, removeForever, requestMove, restore, star } from "./actions.tsx";
import { openAdd } from "./add.tsx";

interface Filters { q: string; season: string; category: string; priority: string; status: string; deadline: string; eligibility: string; audience: string; area: string; tag: string }
const NONE: Filters = { q: "", season: "", category: "", priority: "", status: "", deadline: "", eligibility: "", audience: "", area: "", tag: "" };
const WINDOWS = { overdue: "Overdue", week: "Next 7 days", month: "Next 30 days", later: "Later", none: "No date" };
const ELIG = { eligible: "Looks eligible", uncertain: "Not confirmed", ineligible: "Not eligible" };
const PRIOS = { starred: "Starred", normal: "Normal", low: "Low" };
const BATCH = 50;
const params = (o: Record<string, string | number>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== "" && v !== 0).map(([k, v]) => [k, String(v)])).toString();
type Data = { total: number; groups: GroupPage[]; today: string };

export function Tracker({ view, archived }: { view: "all" | "applications"; archived?: boolean }) {
  const scope = archived ? "deleted" : view;
  const [stored, setF] = useStored<Filters>(`${scope}:filters`, NONE), f = { ...NONE, ...stored }, [mode, setMode] = useStored<"list" | "board">("view", "list");
  const [by, setBy] = useStored(`${scope}:by`, archived ? "category" : "lane"), [sort, setSort] = useStored(`${scope}:sort`, "action"), [closed, setClosed] = useStored(`${scope}:closed`, false);
  const [folded, setFolded] = useStored<Record<string, boolean>>(`${scope}:folded`, { saved: true, closed: true, "lane:skip": true, "lane:closed": true }), [shown, setShown] = useStored<Record<string, number>>(`${scope}:shown`, {});
  const [picked, setPicked] = useState<Map<string, OppItem>>(new Map()), [solo, setSolo] = useState<Group | null>(null);
  const q = useDebounced(f.q), base = { ...f, q, view, sort, ...(archived && { archived: 1 }), ...(view === "applications" && closed && { closed: 1 }) };
  const board = mode === "board" && !archived, groupBy = board || solo ? "stage" : by;
  const { data, error, refetch, isPlaceholderData } = useApi<Data>(`/opportunities?${params({ ...base, groupBy })}`), { data: facets } = useApi<{ seasons: string[]; tags: string[] }>("/facets");
  const quick = view === "all" && !archived, active = (Object.keys(NONE) as (keyof Filters)[]).filter((k) => f[k] && k !== "q" && !(quick && (k === "audience" || k === "area"))), filtering = !!f.q || active.length > 0 || (quick && !!(f.audience || f.area));
  const set = (p: Partial<Filters>) => setF((o) => ({ ...NONE, ...o, ...p })), clear = () => setF(NONE);
  const label = (k: keyof Filters) => (({ season: f.season, category: CATEGORIES[f.category as "math"], priority: PRIOS[f.priority as "low"], status: STATUSES[f.status as "saved"]?.label, deadline: WINDOWS[f.deadline as "week"], eligibility: ELIG[f.eligibility as "eligible"], audience: AUDIENCE_FILTERS[f.audience as "under"]?.label, area: AREAS[f.area as "sf"], tag: `#${f.tag}`, q: "" })[k]);
  const items = [...picked.values()], toggle = (i: OppItem) => setPicked((m) => { const n = new Map(m); n.has(i.id) ? n.delete(i.id) : n.set(i.id, i); return n; });
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "/" && !typing(e) && !document.querySelector("dialog[open]")) { e.preventDefault(); search.current?.focus(); } }; addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, []);
  const total = data?.total ?? 0, groups = (data?.groups ?? []).filter((g) => (!solo || g.key === solo) && (g.total > 0 || (!filtering && view === "all" && groupBy === "stage" && !archived)));
  const boardGroups = data?.groups ?? [];

  return <>
    <div className="toolbar">
      <div className="search"><Search size={16} aria-hidden="true" /><input ref={search} type="search" placeholder="Search" aria-label="Search opportunities" value={f.q} onChange={(e) => set({ q: e.target.value })} onKeyDown={(e) => { if (e.key === "Escape") { set({ q: "" }); e.currentTarget.blur(); } }} />{f.q && <IconButton label="Clear search" onClick={() => set({ q: "" })}><X size={14} /></IconButton>}</div>
      <Popover label="Filters" className="filters" button={(p) => <Button {...p} kind="quiet" icon={<ListFilter size={16} />}>Filter{active.length ? ` (${active.length})` : ""}</Button>}>{() => <>
        {([["season", "Season", (facets?.seasons ?? []).map((s) => [s, s])], ["category", "Type", Object.entries(CATEGORIES)], ["priority", "Priority", Object.entries(PRIOS)], ["status", "Status", Object.entries(STATUSES).map(([k, s]) => [k, s.label])], ["deadline", "Next date", Object.entries(WINDOWS)], ...(quick ? [] : [["audience", "Class year", Object.entries(AUDIENCE_FILTERS).map(([k, x]) => [k, x.label])], ["area", "Looking for", Object.entries(AREAS)]]), ["eligibility", "Eligibility", Object.entries(ELIG)], ["tag", "Tag", (facets?.tags ?? []).map((t) => [t, t])]] as [keyof Filters, string, [string, string][]][]).map(([k, l, o]) =>
          <label key={k}><span>{l}</span><select value={f[k]} onChange={(e) => set({ [k]: e.target.value })}><option value="">Any</option>{o.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>)}
        {active.length > 0 && <Button kind="quiet" onClick={clear}>Clear all</Button>}</>}</Popover>
      <span className="spacer" />
      {!board && !solo && <label className="select-quiet"><span className="sr">Group by</span><select value={by} onChange={(e) => setBy(e.target.value)}>{!archived && <option value="lane">By what to do</option>}<option value="stage">By stage</option><option value="deadline">By next date</option><option value="category">By type</option></select></label>}
      <label className="select-quiet"><span className="sr">Sort by</span><select value={sort} onChange={(e) => setSort(e.target.value)}><option value="action">Best first</option><option value="urgent">Most urgent</option><option value="date">Next date</option><option value="title">Name</option><option value="organization">Organization</option><option value="recent">Recently changed</option></select></label>
      {!archived && <div className="segmented" role="group" aria-label="View"><IconButton label="List" aria-pressed={!board} onClick={() => { setMode("list"); }}><ListIcon size={16} /></IconButton><IconButton label="Board" aria-pressed={board && !solo} onClick={() => { setMode("board"); setSolo(null); }}><Columns3 size={16} /></IconButton></div>}
    </div>
    {quick && <QuickFilters value={f} onChange={({ audience, area }) => set({ audience, area })} />}
    {(filtering || view === "applications") && <div className="filter-line">
      {active.map((k) => <button type="button" key={k} onClick={() => set({ [k]: "" })} aria-label={`Remove filter ${label(k)}`}>{label(k)}<X size={13} /></button>)}
      {filtering && <span className="muted" aria-live="polite">{plural(total, "match", "matches")}</span>}{filtering && <button type="button" className="link" onClick={clear}>Clear</button>}
      {view === "applications" && <label className="check-line"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />Show finished applications</label>}
    </div>}
    {archived && total > 0 && !filtering && <p className="lane-note"><span>These are off your list, and importing or checking for listings won't bring them back.</span><Button kind="quiet" icon={<Trash2 size={15} />} onClick={async () => removeForever((await api<string[]>(`/opportunities/ids?${params(base)}`)).map((id) => ({ id, title: "" })))}>Delete all forever</Button></p>}
    {error && <Problem error={error} retry={refetch} stale={!!data} />}
    {!data ? !error && <Loading rows={9} /> : <div className={isPlaceholderData ? "settling" : ""}>
      {solo && <button type="button" className="back" onClick={() => { setSolo(null); setMode("board"); }}><ArrowLeft size={16} />Back to board</button>}
      {total === 0 && (filtering || archived || view === "applications") ? <Empty title={filtering ? "No matches" : archived ? "Nothing deleted" : "No applications under way"}>{filtering ? <Button onClick={clear}>Clear search and filters</Button> : archived ? "Things you delete wait here, in case you want them back." : <>Start one from Opportunities, or log one you already sent. <Button onClick={() => openAdd({ applied: true })}>Log an application</Button></>}</Empty>
        : total === 0 && !filtering ? <Empty title="Nothing saved yet"><p>Paste a link or type a name. Shortlist fills in what it can.</p><Button kind="primary" onClick={() => openAdd()}>Add an opportunity</Button></Empty>
          : board && !solo ? <Board groups={boardGroups} view={view} today={data.today} picked={picked} toggle={toggle} openAll={(g) => { setSolo(g); }} />
            : <ListView groups={groups} today={data.today} base={{ ...base, groupBy }} picked={picked} toggle={toggle} shown={solo ? { [solo]: 1e6 } : shown} setShown={setShown}
              folded={(k) => !solo && !filtering && groupBy === "stage" && !archived ? !!folded[k] : solo || filtering ? false : !!folded[`${groupBy}:${k}`]} fold={(k, v) => setFolded((o) => ({ ...o, [groupBy === "stage" && !archived ? k : `${groupBy}:${k}`]: v }))} setPicked={setPicked} />}
    </div>}
    {view === "all" && !archived && total > 0 && <A to="/deleted" className="phone-only to-deleted">See what you deleted</A>}
    {picked.size > 0 && <div className="bulk" role="toolbar" aria-label="Selected items"><b>{picked.size} selected</b>
      {picked.size < total && <button type="button" className="link" onClick={async () => { try { const ids = await api<string[]>(`/opportunities/ids?${params(base)}`); setPicked(new Map(ids.map((id) => [id, picked.get(id) ?? ({ id, title: "", type: "role", status: "saved" } as OppItem)]))); } catch (e) { toast({ text: (e as Error).message, error: true }); } }}>Select all {total}</button>}
      <span className="spacer" />{!archived && <Button kind="quiet" icon={<Circle size={15} />} onClick={() => { void markApplied(items); setPicked(new Map()); }}>I applied</Button>}
      {!archived && <Button kind="quiet" onClick={() => requestMove(items, undefined, () => setPicked(new Map()))}>Move</Button>}
      <Popover label="Add a tag" button={(p) => <Button {...p} kind="quiet" icon={<Tag size={15} />}>Tag</Button>}>{(close) => <form className="pop-form" onSubmit={(e) => { e.preventDefault(); const tag = new FormData(e.currentTarget).get("tag"); if (tag) void act(api("/bulk", "POST", { ids: items.map((i) => i.id), action: "tag", tag }), `Tagged ${plural(items.length, "item")}`); close(); setPicked(new Map()); }}><input name="tag" className="input" placeholder="Tag name" list="tags" aria-label="Tag name" /><datalist id="tags">{facets?.tags.map((t) => <option key={t} value={t} />)}</datalist><Button kind="primary" type="submit">Add tag</Button></form>}</Popover>
      {archived && <Button kind="quiet" onClick={() => { void restore(items.map((i) => i.id)); setPicked(new Map()); }}>Restore</Button>}
      <Button kind="quiet" icon={<Trash2 size={15} />} onClick={() => { void (archived ? removeForever(items) : remove(items)); setPicked(new Map()); }}>{archived ? "Delete forever" : "Delete"}</Button>
      <IconButton label="Clear selection" onClick={() => setPicked(new Map())}><X size={16} /></IconButton></div>}
  </>;
}

interface ViewProps { today: string; base: Record<string, string | number>; picked: Map<string, OppItem>; toggle: (i: OppItem) => void }
function ListView({ groups, today, base, picked, toggle, folded, fold, shown, setShown, setPicked }: ViewProps & { groups: GroupPage[]; folded: (k: string) => boolean; fold: (k: string, v: boolean) => void; shown: Record<string, number>; setShown: (f: (o: Record<string, number>) => Record<string, number>) => void; setPicked: (m: Map<string, OppItem>) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const keys = (e: React.KeyboardEvent) => {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    const rows = [...box.current!.querySelectorAll<HTMLElement>(".row-main,.section-head")], i = rows.indexOf((e.target as HTMLElement).closest<HTMLElement>(".row,.section-head")?.querySelector<HTMLElement>(".row-main") ?? (e.target as HTMLElement));
    if (["ArrowDown", "j"].includes(e.key)) { e.preventDefault(); rows[Math.min(i + 1, rows.length - 1)]?.focus(); }
    if (["ArrowUp", "k"].includes(e.key)) { e.preventDefault(); rows[Math.max(i - 1, 0)]?.focus(); }
    if (e.key === "Escape" && picked.size) setPicked(new Map());
  };
  return <div className="sections" ref={box} onKeyDown={keys}>{groups.map((g) => {
    const shut = folded(g.key), stage = base.groupBy === "stage";
    return <section key={g.key} className="section" aria-label={`${g.label}, ${g.total}`}>
      <button type="button" className="section-head" aria-expanded={!shut} onClick={() => fold(g.key, !shut)}><ChevronRight size={15} className="twist" aria-hidden="true" />{stage && <StageMark group={g.key as Group} />}<h2>{g.label}</h2><span className="count">{g.total}</span></button>
      {!shut && base.groupBy === "lane" && g.key === "skip" && <p className="lane-note"><span>These look weak for you, and each one says why. Keep any you like.</span><Button icon={<Trash2 size={15} />} onClick={async () => { const l = (await api<Data>(`/opportunities?${params({ ...base, group: "skip", limit: 200 })}`)).groups[0]?.items ?? []; if (l.length) void remove(l); }}>Delete all {g.total}</Button></p>}
      {!shut && (g.total === 0 ? <p className="section-empty">{EMPTY[g.key as Group] ?? "Nothing here."}</p> : <GroupRows g={g} base={base} today={today} picked={picked} toggle={toggle} shown={shown[g.key] ?? g.items.length} show={(n) => setShown((o) => ({ ...o, [g.key]: n }))} />)}
    </section>;
  })}</div>;
}
const EMPTY: Record<Group, string> = { shortlisted: "Move something here when you're ready to consider it seriously.", preparing: "Applications you start show up here.", waiting: "Submitted applications and emails wait here.", next: "Assessments, interviews, and offers land here.", saved: "Save links here to look at later.", closed: "Finished applications are kept here." };

function GroupRows({ g, base, today, picked, toggle, shown, show }: ViewProps & { g: GroupPage; shown: number; show: (n: number) => void }) {
  const want = Math.min(shown, g.total), first = g.items.length, pages = want > first ? Math.ceil(want / BATCH) : 0;
  const more = useQueries({ queries: Array.from({ length: Math.min(pages, 40) }, (_, i) => { const path = `/opportunities?${params({ ...base, group: g.key, offset: i * BATCH, limit: BATCH })}`; return { queryKey: ["api", path], queryFn: () => api<Data>(path), placeholderData: (p: Data | undefined) => p }; }) });
  const loaded = more.flatMap((m) => m.data?.groups[0]?.items ?? []);
  const rows = useMemo(() => { const seen = new Set<string>(); return (pages && loaded.length ? loaded : g.items).filter((i) => !seen.has(i.id) && seen.add(i.id)).slice(0, Math.max(want, first)); }, [loaded, g.items, pages, want, first]);
  const left = g.total - rows.length, error = more.find((m) => m.error)?.error;
  return <><ul className="rows">{rows.map((i) => <Row key={i.id} i={i} today={today} picked={picked.has(i.id)} toggle={toggle} byStage={base.groupBy === "stage" || base.groupBy === "lane"} weak={base.groupBy === "lane" && g.key === "skip"} />)}</ul>
    {error && <Problem error={error} retry={() => more.forEach((m) => m.refetch())} />}
    {(left > 0 || rows.length > 5) && <div className="more">{left > 0 && <button type="button" onClick={() => show(left <= BATCH ? g.total : Math.max(BATCH, rows.length + BATCH))}>{more.some((m) => m.isFetching && !m.data) ? "Loading…" : left <= BATCH ? `Show ${left} more` : `Show ${rows.length < BATCH ? BATCH - rows.length : BATCH} more of ${left}`}</button>}{rows.length > 5 && shown < 1e6 && <button type="button" onClick={() => show(5)}>Show fewer</button>}</div>}</>;
}

/** What helps you decide: a real step when there is one, otherwise what it pays and who it's for. */
export const gist = (i: OppItem, weak?: boolean) => (i.extraction === "pending" ? "Reading the page…" : weak ? i.weak : i.next.taskId || i.next.eventId || !UNSENT.includes(i.group) ? i.next.text
  : i.held ? `You'd fit for ${i.season}`
  : [i.compensation, i.audience && i.audience !== "open" ? AUDIENCES[i.audience] : ""].filter(Boolean).join(". ") || (i.next.text === "Apply" ? "" : i.next.text));
export function Row({ i, today, picked, toggle, byStage = true, weak }: { i: OppItem; today: string; picked?: boolean; toggle?: (i: OppItem) => void; byStage?: boolean; weak?: boolean }) {
  return <li className={`row${picked ? " picked" : ""}`} onKeyDown={(e) => {
    if (typing(e) || e.metaKey || e.ctrlKey || !(e.target as HTMLElement).classList.contains("row-main")) return;
    if (e.key === "x" && toggle) { e.preventDefault(); toggle(i); } if (e.key === "s") { e.preventDefault(); void star(i); } if (e.key === "m") { e.preventDefault(); requestMove([i]); } if (e.key === "a" && UNSENT.includes(i.group) && !i.archivedAt) { e.preventDefault(); void markApplied([i]); } if (["d", "e", "Delete", "Backspace"].includes(e.key) && !i.archivedAt) { e.preventDefault(); const li = e.currentTarget; ((li.nextElementSibling ?? li.previousElementSibling)?.querySelector(".row-main") as HTMLElement | null)?.focus(); void remove([i]); }
  }}>
    {toggle ? <label className="pick"><input type="checkbox" checked={!!picked} onChange={() => toggle(i)} aria-label={`Select ${i.title}`} /><OrgMark name={i.organization || i.title} /></label> : <OrgMark name={i.organization || i.title} />}
    <button type="button" className="row-main" onClick={() => openItem(i.id)}>
      <span className="row-title"><b>{i.title}</b>{i.priority === "starred" && <span className="starred" aria-label="Starred">★</span>}<small>{[i.organization, CATEGORIES[i.category], i.season].filter(Boolean).join(", ")}</small></span>
      <span className="row-next">{!byStage && <StageMark group={i.group} size={14} />}{gist(i, weak)}</span>
      <DateLabel d={i.nextDate} today={today} />
    </button>
    <RowActions item={i} today={today} weak={weak} />
  </li>;
}

function Board({ groups, view, today, picked, toggle, openAll }: Omit<ViewProps, "base"> & { groups: GroupPage[]; view: string; openAll: (g: Group) => void }) {
  const narrow = useMedia("(max-width: 860px)"), cols = ACTIVE_GROUPS.filter((k) => view === "all" || k !== "shortlisted"), [lane, setLane] = useStored<Group>("lane", "preparing"), [over, setOver] = useState<string | null>(null), [drag, setDrag] = useState<OppItem | null>(null), [open, setOpen] = useState<Record<string, boolean>>({});
  const by = new Map(groups.map((g) => [g.key, g])), here = cols.includes(lane) ? lane : cols[0]!;
  const drop = (g: Group) => ({ onDragOver: (e: React.DragEvent) => { if (drag) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setOver(g); } }, onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }, onDrop: (e: React.DragEvent) => { e.preventDefault(); setOver(null); if (drag && drag.group !== g) requestMove(picked.has(drag.id) ? [...picked.values()] : [drag], g); setDrag(null); } });
  const parked = GROUPS.filter((g) => g.key === "saved" || g.key === "closed").map((g) => by.get(g.key)!).filter((g) => g && (view === "all" || g.total > 0));
  return <>
    {narrow && <div className="lane-pick" role="group" aria-label="Stage">{cols.map((k) => <button type="button" key={k} aria-pressed={here === k} onClick={() => setLane(k)}><StageMark group={k} size={14} />{GROUPS.find((g) => g.key === k)!.label}<span className="count">{by.get(k)?.total ?? 0}</span></button>)}</div>}
    <div className={`board cols-${cols.length}`}>{(narrow ? [here] : cols).map((k) => { const g = by.get(k); if (!g) return null; return <section key={k} className={`lane${over === k ? " over" : ""}`} aria-label={`${g.label}, ${g.total}`} {...drop(k)}>
      <header><StageMark group={k} /><h2>{g.label}</h2><span className="count">{g.total}</span></header>
      <ul>{g.items.map((i) => <li key={i.id} className={`card${picked.has(i.id) ? " picked" : ""}${drag?.id === i.id ? " dragging" : ""}`} draggable onDragStart={(e) => { e.dataTransfer.setData("text/plain", i.title); e.dataTransfer.effectAllowed = "move"; setDrag(i); }} onDragEnd={() => { setDrag(null); setOver(null); }}>
        <button type="button" className="card-main" onClick={() => openItem(i.id)}><b>{i.title}{i.priority === "starred" && <span className="starred" aria-label="Starred"> ★</span>}</b><small>{i.organization || CATEGORIES[i.category]}</small><span className="card-next">{gist(i)}</span><DateLabel d={i.nextDate} today={today} /></button>
        <div className="card-tools"><input type="checkbox" checked={picked.has(i.id)} onChange={() => toggle(i)} aria-label={`Select ${i.title}`} /><span className="spacer" />{UNSENT.includes(i.group) && <Button kind="quiet" icon={<Circle size={15} />} onClick={() => markApplied([i])} aria-label={`Mark ${i.title} as applied`}>{i.type === "outreach" ? "I sent it" : "I applied"}</Button>}<Button kind="quiet" onClick={() => requestMove([i])} aria-label={`Move ${i.title}`}>Move</Button><IconButton label={`Delete ${i.title}`} title="Delete" onClick={() => remove([i])}><Trash2 size={15} /></IconButton></div></li>)}</ul>
      {g.total === 0 && <p className="section-empty">{EMPTY[k]}</p>}
      {g.total > g.items.length && <button type="button" className="lane-all" onClick={() => openAll(k)}>View all {g.total}</button>}
    </section>; })}</div>
    <div className="sections parked">{parked.map((g) => <section key={g.key} className={`section${over === g.key ? " over" : ""}`} {...drop(g.key as Group)}><button type="button" className="section-head" aria-expanded={!!open[g.key]} onClick={() => setOpen((o) => ({ ...o, [g.key]: !o[g.key] }))}><ChevronRight size={15} className="twist" aria-hidden="true" /><StageMark group={g.key as Group} /><h2>{g.label}</h2><span className="count">{g.total}</span></button>
      {open[g.key] && <><ul className="rows">{g.items.map((i) => <Row key={i.id} i={i} today={today} picked={picked.has(i.id)} toggle={toggle} />)}</ul>{g.total > g.items.length && <div className="more"><button type="button" onClick={() => openAll(g.key as Group)}>View all {g.total}</button></div>}</>}</section>)}</div>
  </>;
}
