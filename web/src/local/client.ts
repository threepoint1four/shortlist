// The page's side of the browser version: sends each request to the background thread and waits for its answer.
import type { Answer } from "./worker.ts";

const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "shortlist" });
const open = new Map<number, (a: Answer) => void>();
let seq = 0, broken = "", stale = false, refresh = () => {};
export const onChange = (f: () => void) => { refresh = f; };
worker.onmessage = (e: MessageEvent) => {
  const m = e.data as { answer?: Answer; changed?: boolean; broken?: string };
  if (m.answer) {
    open.get(m.answer.id)?.(m.answer); open.delete(m.answer.id);
    if (stale && !open.size) { stale = false; setTimeout(refresh); }
  } else if (m.changed) { stale = open.size > 0; refresh(); } // answers already on their way may predate the change, so look again after them
  else if (m.broken) fail(m.broken === "download" ? "Shortlist couldn't finish loading. Check your connection, then reload the page." : "Shortlist couldn't open its storage in this browser. Reload the page. If that doesn't help, update your browser.");
};
const fail = (why: string) => { broken = why; for (const [id, done] of open) done({ id, to: "", status: 500, type: "", text: JSON.stringify({ error: why }) }); open.clear(); };
worker.onerror = () => fail("Shortlist couldn't start in this browser. It needs a current version of Safari, Chrome, Edge, or Firefox.");
document.addEventListener("visibilitychange", () => worker.postMessage({ visible: !document.hidden }));
addEventListener("focus", () => worker.postMessage({ visible: true }));

export function ask(path: string, method: string, body?: unknown): Promise<Answer> {
  if (broken) return Promise.resolve({ id: 0, to: "", status: 500, type: "", text: JSON.stringify({ error: broken }) });
  const id = ++seq, file = body instanceof FormData ? (body.get("file") as File) : undefined;
  return new Promise((done) => { open.set(id, done); worker.postMessage({ ask: { id, path, method, ...(file ? { file } : body !== undefined && { body }) } }); });
}
/** Exports are made in the background thread, then handed to the browser as an ordinary download. */
export async function download(path: string) {
  const a = await ask(path, "GET"), link = document.createElement("a");
  if (a.status !== 200) throw new Error("The file couldn't be made. Try again.");
  link.href = URL.createObjectURL(new Blob([a.text], { type: a.type })); link.download = a.name ?? "shortlist"; link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}
