import type { Feed } from "../../../server/feed.ts";
import type { Ctx } from "../../../server/context.ts";
import { ADAPTERS, type SourceResult } from "../../../server/sources/index.ts";
import { DEFAULT_SOURCES } from "../../../server/discovery.ts";
import { UserError } from "../../../server/settings.ts";

export interface Latest { v: number; builtAt: string; count: number }
/** The file GitHub builds each morning. It's fetched once per version and kept only while it's being read. */
export function listings(base: string) {
  let feed: Feed | null = null, latest: Latest | null = null, at = 0;
  const get = async <T,>(name: string, cache: RequestCache): Promise<T> => {
    let r: Response;
    try { r = await fetch(new URL(`listings/${name}`, base), { cache }); } catch { throw new UserError("The latest listings couldn't be downloaded. Check your connection, then try again.", 503); }
    if (!r.ok) throw new UserError("The latest listings aren't available right now. Try again later.", 503);
    return r.json() as Promise<T>;
  };
  const newest = async (force = false) => { if (!latest || force || Date.now() - at > 60_000) { latest = await get<Latest>("latest.json", "no-cache"); at = Date.now(); } return latest; };
  const load = async () => { const n = await newest(); if (feed?.builtAt !== n.builtAt) feed = await get<Feed>("listings.json", "no-cache"); return feed!; };
  const same = (s: { kind: string; config: Record<string, string> }, kind: string, c: Record<string, string>) => s.kind === kind && (s.config.board ?? "") === (c.board ?? "") && (s.config.url ?? "") === (c.url ?? "");
  return {
    newest, load,
    drop: () => { feed = null; },
    reader: (ctx: () => Ctx): NonNullable<Ctx["read"]> => async (kind, config): Promise<SourceResult> => {
      const s = (await load()).sources.find((x) => same(x, kind, config));
      if (s) { if (s.error && !s.items.length) throw new Error(s.error); return { items: s.items, complete: s.complete && !s.error, checkedAt: s.checkedAt ?? undefined }; }
      if (DEFAULT_SOURCES.some((x) => same(x, kind, config))) throw new Error("It isn't in today's listings.");
      if (!["greenhouse", "lever", "ashby"].includes(kind)) throw new Error("Only Greenhouse, Lever, and Ashby job boards can be added here.");
      return ADAPTERS[kind]!.fetch(ctx(), config, null as never); // a board you added yourself, read straight from the employer
    },
  };
}
