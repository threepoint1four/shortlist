import type { Ctx } from "../context.ts";

const cache = new Map<string, { at: number; rules: { allow: boolean; re: RegExp; len: number }[] }>();
export function parseRobots(txt: string) {
  const rules: { allow: boolean; re: RegExp; len: number }[] = [];
  let applies = false, inAgents = false;
  for (const line of txt.split(/\r?\n/)) {
    const m = line.replace(/#.*/, "").match(/^\s*(user-agent|allow|disallow)\s*:\s*(.*?)\s*$/i);
    if (!m) continue;
    const k = m[1]!.toLowerCase(), v = m[2]!;
    if (k === "user-agent") { const hit = v === "*" || /shortlist/i.test(v); applies = inAgents ? applies || hit : hit; inAgents = true; continue; }
    inAgents = false;
    if (applies && v) rules.push({ allow: k === "allow", len: v.length, re: new RegExp("^" + v.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$")) });
  }
  return rules;
}
export const robotsAllows = (rules: ReturnType<typeof parseRobots>, path: string) => {
  const hits = rules.filter((r) => r.re.test(path)).sort((a, b) => b.len - a.len || Number(b.allow) - Number(a.allow));
  return hits[0]?.allow ?? true;
};
/** Used for pages checked on a schedule. A link you paste yourself is read once, like a normal visit. */
export async function allowedByRobots(ctx: Ctx, url: string): Promise<boolean> {
  const u = new URL(url), hit = cache.get(u.origin);
  if (hit && Date.now() - hit.at < 864e5) return robotsAllows(hit.rules, u.pathname + u.search);
  let rules: ReturnType<typeof parseRobots> = [];
  try { rules = parseRobots((await ctx.fetch(`${u.origin}/robots.txt`, { maxBytes: 500_000 })).body); } catch { /* no robots file */ }
  cache.set(u.origin, { at: Date.now(), rules });
  return robotsAllows(rules, u.pathname + u.search);
}
