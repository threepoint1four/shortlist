import { useEffect, useMemo, useRef, useState } from "react";
import { Bell, Calendar, Compass, House, Layers, ListChecks, Plus, Search, Send, Settings, Trash2, Upload } from "lucide-react";
import type { GroupPage } from "../../shared/model.ts";
import { act, api, go, openItem, toast, useApi, useDebounced } from "./lib.tsx";
import { Button, Dialog, StageMark } from "./ui.tsx";

let show: ((o: { applied?: boolean; text?: string } | null) => void) | null = null;
export const openAdd = (o: { applied?: boolean; text?: string } = {}) => show?.(o);

export function AddHost({ today }: { today: string }) {
  const [req, set] = useState<{ applied?: boolean; text?: string } | null>(null);
  show = set;
  return req ? <QuickAdd key={String(req.applied)} req={req} today={today} close={() => set(null)} /> : null;
}
function QuickAdd({ req, today, close }: { req: { applied?: boolean; text?: string }; today: string; close: () => void }) {
  const [text, setText] = useState(req.text ?? ""), [applied, setApplied] = useState(!!req.applied), [date, setDate] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const save = async (then?: "open") => {
    if (!text.trim()) return setError("Add a name, link, or note first.");
    setBusy(true);
    try {
      const r = await api<{ id: string; existing: boolean; undoId: string | null; possible?: { id: string; title: string } | null }>("/quick-add", "POST", { text, ...(applied ? { status: "applied", appliedOn: date || null } : {}) });
      close();
      void act(Promise.resolve(r), r.existing ? null : applied ? "Logged as applied" : "Saved");
      if (r.existing) toast({ text: r.undoId ? "Already on your list, now marked applied" : "That's already on your list", undoId: r.undoId, action: { label: "Open", run: () => openItem(r.id) } });
      else if (r.possible) toast({ text: `This may be the same as ${r.possible.title}`, action: { label: "Compare", run: () => openItem(r.possible!.id) } });
      if (then) openItem(r.id);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return <Dialog title="Add an opportunity" onClose={close}><form onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <textarea className="input add-input" autoFocus rows={2} placeholder="Paste a link, or type something like ML Intern at Acme" aria-label="Name, link, or note" value={text} onChange={(e) => { setText(e.target.value); setError(""); }} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void save(e.metaKey || e.ctrlKey ? "open" : undefined); } }} />
    <div className="add-applied"><label className="check-line"><input type="checkbox" checked={applied} onChange={(e) => setApplied(e.target.checked)} />Already applied</label>
      {applied && <label className="add-date">on <input type="date" className="input" max={today} value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date applied, optional" /><small className="muted">Leave blank if you don't remember</small></label>}</div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions"><Button kind="quiet" onClick={() => save("open")} disabled={busy}>Save and open</Button><Button kind="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button></div>
  </form></Dialog>;
}

export function Palette({ close }: { close: () => void }) {
  const [q, setQ] = useState(""), [at, setAt] = useState(0), list = useRef<HTMLDivElement>(null), dq = useDebounced(q.trim(), 120);
  const { data } = useApi<{ groups: GroupPage[] }>(dq ? `/opportunities?per=6&q=${encodeURIComponent(dq)}` : null, { keep: false });
  const rows = useMemo(() => {
    const cmds = ([["Add an opportunity", Plus, () => openAdd({ text: q })], ["Log an application you already sent", Send, () => openAdd({ applied: true, text: q })], ["Start applying, one at a time", ListChecks, () => go("/apply")], ["Go to Home", House, () => go("/")], ["Go to Discover", Compass, () => go("/discover")], ["Go to Opportunities", Layers, () => go("/opportunities")], ["Go to Applications", Send, () => go("/applications")], ["Go to Calendar", Calendar, () => go("/calendar")], ["Review email updates", Bell, () => go("/updates")], ["Import a spreadsheet", Upload, () => go("/import")], ["See what you deleted", Trash2, () => go("/deleted")], ["Settings", Settings, () => go("/settings/profile")]] as const)
      .filter(([l], i) => !q || l.toLowerCase().includes(q.toLowerCase()) || i < 2).map(([label, Icon, run]) => ({ key: label, label: label === "Add an opportunity" && q ? `Add “${q}”` : label, sub: "", icon: <Icon size={16} />, run }));
    const found = dq ? (data?.groups ?? []).flatMap((g) => g.items).sort((a, b) => b.score - a.score).slice(0, 8).map((i) => ({ key: i.id, label: i.title, sub: i.organization, icon: <StageMark group={i.group} />, run: () => openItem(i.id) })) : [];
    return [...found, ...cmds];
  }, [q, dq, data]);
  useEffect(() => setAt(0), [dq, data]);
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
  const run = (i: number) => { const r = rows[i]; if (r) { close(); setTimeout(r.run); } };
  return <Dialog title="Search and commands" onClose={close} bare><div className="palette-input"><Search size={17} /><input autoFocus placeholder="Search or type a command" aria-label="Search or type a command" role="combobox" aria-expanded aria-controls="palette" aria-activedescendant={`pal-${at}`} value={q} onChange={(e) => setQ(e.target.value)}
    onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setAt((at + 1) % rows.length); } if (e.key === "ArrowUp") { e.preventDefault(); setAt((at - 1 + rows.length) % rows.length); } if (e.key === "Enter") { e.preventDefault(); run(at); } }} /></div>
    <div id="palette" role="listbox" className="palette-list" ref={list}>{rows.map((r, i) => <div id={`pal-${i}`} role="option" aria-selected={i === at} key={r.key} onPointerMove={() => setAt(i)} onClick={() => run(i)}>{r.icon}<span>{r.label}</span><small>{r.sub}</small></div>)}</div></Dialog>;
}
