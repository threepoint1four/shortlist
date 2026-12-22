import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, X } from "lucide-react";
import type { Group, NextDate } from "../../shared/model.ts";
import { AREAS, AUDIENCE_FILTERS, EVENT_TYPES } from "../../shared/model.ts";
import { formatTime, relativeDate } from "../../shared/dates.ts";
import { dropToast, undo, useToasts } from "./lib.tsx";

/** The ring fills as an application moves along, so each stage reads by shape alone. */
export function StageMark({ group, size = 16 }: { group: Group; size?: number }) {
  const arc = (f: number) => { const a = f * 2 * Math.PI - Math.PI / 2; return `M8 8V3.6A4.4 4.4 0 ${f > 0.5 ? 1 : 0} 1 ${8 + 4.4 * Math.cos(a)} ${8 + 4.4 * Math.sin(a)}Z`; };
  return <svg className={`stage stage-${group}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
    {group === "closed" ? <><circle cx="8" cy="8" r="7" fill="currentColor" /><path d="M5 8.3l2 2 4-4.3" fill="none" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></>
      : <><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={group === "saved" ? "2.4 2.6" : undefined} />
        {group === "shortlisted" && <path d={arc(0.25)} fill="currentColor" />}{group === "preparing" && <path d={arc(0.5)} fill="currentColor" />}{group === "waiting" && <path d={arc(0.75)} fill="currentColor" />}{group === "next" && <circle cx="8" cy="8" r="4.4" fill="currentColor" />}</>}
  </svg>;
}
export function OrgMark({ name }: { name: string }) {
  const words = name.replace(/^(the|university of)\s+/i, "").trim();
  return <span className="org-mark" aria-hidden="true">{(words.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase()}</span>;
}
export function DateLabel({ d, today }: { d: NextDate | null; today: string }) {
  if (!d) return <span className="date none">No date</span>;
  const kind = d.type === "task" ? "Task" : EVENT_TYPES[d.type];
  return <span className={`date${d.overdue ? " overdue" : ""}`}><b>{relativeDate(d.date, today, d.precision)}{d.time ? `, ${formatTime(d.time)}` : ""}</b><small>{d.overdue ? (d.type === "deadline" ? "Deadline passed" : `${kind}, overdue`) : kind}{!d.confirmed && ["deadline", "opening"].includes(d.type) ? ", unconfirmed" : ""}</small></span>;
}

export function Button({ kind = "plain", icon, children, ...p }: { kind?: "primary" | "plain" | "quiet" | "danger"; icon?: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...p} className={`btn ${kind} ${p.className ?? ""}`}>{icon}{children}</button>;
}
export function IconButton({ label, children, ...p }: { label: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" title={label} aria-label={label} {...p} className={`icon-btn ${p.className ?? ""}`}>{children}</button>;
}

/** A floating panel tied to its button. Closes on Escape or an outside click and returns focus. */
export function Popover({ button, children, align = "end", label, className }: { button: (p: { onClick: () => void; "aria-expanded": boolean; "aria-haspopup": true; ref: React.Ref<HTMLButtonElement> }) => ReactNode; children: (close: () => void) => ReactNode; align?: "start" | "end"; label: string; className?: string }) {
  const [open, set] = useState(false), btn = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null), [pos, setPos] = useState<React.CSSProperties>({ visibility: "hidden" });
  const close = () => { set(false); btn.current?.focus({ preventScroll: true }); };
  useLayoutEffect(() => {
    if (!open || !btn.current || !box.current) return;
    const place = () => {
      const b = btn.current!.getBoundingClientRect(), h = box.current!.scrollHeight, w = box.current!.offsetWidth, below = innerHeight - b.bottom - 12, up = below < Math.min(h, 260) && b.top > below;
      setPos({ left: Math.max(8, Math.min(align === "end" ? b.right - w : b.left, innerWidth - w - 8)), ...(up ? { bottom: innerHeight - b.top + 6 } : { top: b.bottom + 6 }), maxHeight: Math.max(160, up ? b.top - 16 : below) });
    };
    place();
    (box.current.querySelector<HTMLElement>("[data-autofocus],button,input,select,a") ?? box.current).focus({ preventScroll: true });
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) set(false); };
    document.addEventListener("pointerdown", out); addEventListener("resize", place);
    return () => { document.removeEventListener("pointerdown", out); removeEventListener("resize", place); };
  }, [open, align]);
  return <>{button({ onClick: () => set(!open), "aria-expanded": open, "aria-haspopup": true, ref: btn })}
    {open && createPortal(<div ref={box} className={`popover ${className ?? ""}`} role="dialog" aria-label={label} tabIndex={-1} style={pos} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); close(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { const items = [...box.current!.querySelectorAll<HTMLElement>(".menu-item")], i = items.indexOf(document.activeElement as HTMLElement); if (items.length && !/INPUT|SELECT|TEXTAREA/.test((e.target as HTMLElement).tagName)) { e.preventDefault(); items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]!.focus(); } }
      if (e.key === "Tab") { const f = [...box.current!.querySelectorAll<HTMLElement>("button,input,select,a,textarea")].filter((x) => !x.hasAttribute("disabled")), edge = e.shiftKey ? f[0] : f.at(-1); if (document.activeElement === edge) { e.preventDefault(); close(); } }
    }}>{children(close)}</div>, document.querySelector("dialog[open]") ?? document.body)}</>;
}
export const MenuItem = ({ icon, checked, children, ...p }: { icon?: ReactNode; checked?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" {...p} className="menu-item">{icon}<span>{children}</span>{checked && <Check size={15} aria-label="Selected" />}</button>;

export function Dialog({ title, onClose, children, wide, bare }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; bare?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  // showModal() would focus the Close button, so point it at the first thing you'd type in or pick.
  useLayoutEffect(() => { const d = ref.current!, before = document.activeElement as HTMLElement; if (!d.open) d.showModal(); d.querySelector<HTMLElement>("textarea,input:not([type=checkbox]),.menu-list button")?.focus(); return () => { d.close(); before?.focus?.({ preventScroll: true }); }; }, []);
  return <dialog ref={ref} className={`dialog${wide ? " wide" : ""}${bare ? " bare" : ""}`} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} onPointerDown={(e) => { if (e.target === ref.current) onClose(); }} onKeyDown={(e) => e.stopPropagation()}>
    <div className="dialog-body"><header className={bare ? "sr" : ""}><h2 id={id}>{title}</h2><IconButton label="Close" onClick={onClose}><X size={18} /></IconButton></header>{children}</div>
  </dialog>;
}
export function Toasts() {
  const list = useToasts(), body = <div className="toasts" role="status" aria-live="polite">{list.map((t) => <div key={t.id} className={`toast${t.error ? " error" : ""}`}><span>{t.text}</span>
    {t.undoId && <button type="button" onClick={() => undo(t.undoId!)}>Undo</button>}{t.action && <button type="button" onClick={() => { t.action!.run(); dropToast(t.id); }}>{t.action.label}</button>}
    <button type="button" aria-label="Dismiss" onClick={() => dropToast(t.id)}><X size={14} /></button></div>)}</div>;
  return createPortal(body, document.body);
}
export interface Quick { audience: string; area: string }
/** One-tap filters for the things you look for most. They combine, and the class-year pair is either-or. */
export function QuickFilters({ value, onChange, children, years = true }: { value: Quick; onChange: (v: Quick) => void; children?: ReactNode; years?: boolean }) {
  const areas = value.area.split(",").filter(Boolean), chip = (on: boolean, label: string, click: () => void) => <button key={label} type="button" aria-pressed={on} onClick={click}>{label}</button>;
  return <div className="quick" role="group" aria-label="Quick filters">
    {children}{years && Object.entries(AUDIENCE_FILTERS).map(([k, f]) => chip(value.audience === k, f.label, () => onChange({ ...value, audience: value.audience === k ? "" : k })))}
    {Object.entries(AREAS).map(([k, l]) => chip(areas.includes(k), l, () => onChange({ ...value, area: (areas.includes(k) ? areas.filter((a) => a !== k) : [...areas, k]).join(",") })))}
  </div>;
}
/** One more tap-to-filter button, with how many it would show. */
export const Chip = ({ on, label, n, onClick }: { on: boolean; label: string; n?: number; onClick: () => void }) => <button type="button" aria-pressed={on} aria-label={n ? `${label}, ${n.toLocaleString("en-US")}` : undefined} onClick={onClick}>{label}{!!n && <span className="n">{n.toLocaleString("en-US")}</span>}</button>;
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="empty"><h3>{title}</h3>{children && <div>{children}</div>}</div>;
export const Loading = ({ rows = 5 }: { rows?: number }) => <div className="skeleton" aria-busy="true" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <i key={i} style={{ width: `${88 - (i % 4) * 11}%` }} />)}</div>;
export const Problem = ({ error, retry, stale }: { error: Error; retry: () => void; stale?: boolean }) => <div className="problem" role="alert"><span>{stale ? "Showing the last version loaded. " : ""}{error.message}</span><Button onClick={retry}>Try again</Button></div>;
export const Field = ({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) => <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
/** A date or time. Empty, it's a blank box on an iPhone, so there it says what goes in it. */
export function When({ label, hint = label, onChange, ...p }: { label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const box = useRef<HTMLInputElement>(null), [blank, see] = useState(!p.defaultValue), empty = p.value === undefined ? blank : !p.value;
  useEffect(() => { const form = box.current?.form, again = () => see(!p.defaultValue); form?.addEventListener("reset", again); return () => form?.removeEventListener("reset", again); }, []);
  return <input ref={box} className="input" aria-label={label} data-empty={empty ? hint : undefined} onChange={(e) => { see(!e.target.value); onChange?.(e); }} {...p} />;
}
export const Toggle = ({ label, hint, checked, onChange, disabled }: { label: string; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => <label className={`toggle${disabled ? " off" : ""}`}><span>{label}{hint && <small>{hint}</small>}</span><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /></label>;
