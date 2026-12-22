import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

/** What the published page may load and talk to: itself, GitHub for syncing, and three job boards. */
const POLICY = ["default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "connect-src 'self' https://api.github.com https://boards-api.greenhouse.io https://api.lever.co https://api.ashbyhq.com", "worker-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"].join("; ");
/** `vite build --mode pages` makes the version for GitHub Pages, which runs without a server. */
const pages = (): Plugin => ({
  name: "pages",
  transformIndexHtml: () => [
    { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: POLICY }, injectTo: "head-prepend" },
    { tag: "meta", attrs: { name: "referrer", content: "no-referrer" }, injectTo: "head" },
    { tag: "meta", attrs: { name: "robots", content: "noindex" }, injectTo: "head" },
    { tag: "link", attrs: { rel: "manifest", href: "app.webmanifest" }, injectTo: "head" },
    { tag: "link", attrs: { rel: "apple-touch-icon", href: "icon-180.png" }, injectTo: "head" },
    { tag: "meta", attrs: { name: "apple-mobile-web-app-title", content: "Shortlist" }, injectTo: "head" },
  ],
  // GitHub Pages answers unknown addresses with 404.html, so a copy of the page lets reloads and shared links work.
  generateBundle: { order: "post", handler(_, bundle) { const page = bundle["index.html"]; if (page?.type === "asset") this.emitFile({ type: "asset", fileName: "404.html", source: page.source }); } },
});
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url)), base = process.env.PAGES_BASE ?? "/shortlist/";

export default defineConfig(({ mode }) => ({
  root: "web",
  plugins: [react(), ...(mode === "pages" ? [pages()] : [])],
  build: { assetsInlineLimit: 0, outDir: mode === "pages" ? "../dist-pages" : "../dist", emptyOutDir: true },
  server: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:4173" } } },
  ...(mode === "pages" && {
    base,
    define: { __BUILD__: JSON.stringify((process.env.COMMIT || process.env.GITHUB_SHA)?.slice(0, 12) ?? String(Date.now())) },
    resolve: { alias: { "node:crypto": here("web/src/local/node.ts"), "node:util": here("web/src/local/node.ts") } },
    worker: { format: "es" as const },
  }),
  test: { root: ".", include: ["tests/**/*.test.ts"], environment: "node" },
}));
