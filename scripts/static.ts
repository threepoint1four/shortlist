// Serves a folder the way GitHub Pages does: under /shortlist/, with 404.html for unknown addresses.
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".wasm": "application/wasm", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };
export function servePages(folder: string, port: number, base = "/shortlist/", extra: Record<string, () => string> = {}): Promise<Server> {
  const server = createServer((q, a) => {
    const path = decodeURIComponent(new URL(q.url ?? "/", "http://x").pathname), inside = path.startsWith(base) ? path.slice(base.length) : null;
    if (inside !== null && extra[inside]) return void a.writeHead(200, { "content-type": TYPES[extname(inside)] ?? "text/plain" }).end(extra[inside]!());
    let file = join(folder, normalize(`/${inside ?? "404.html"}`));
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    const found = inside !== null && existsSync(file);
    a.writeHead(found ? 200 : 404, { "content-type": found ? TYPES[extname(file)] ?? "application/octet-stream" : TYPES[".html"]! }).end(readFileSync(found ? file : join(folder, "404.html")));
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok(server)));
}
if (import.meta.main) { const port = Number(process.env.PORT ?? 4175); await servePages(process.argv[2] ?? "dist-pages", port); console.log(`The browser version is at http://localhost:${port}/shortlist/`); }
