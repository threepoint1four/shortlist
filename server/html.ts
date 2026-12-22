import * as cheerio from "cheerio";
/** Page HTML to readable text, with line breaks kept at block edges so sentences don't run together. */
export function fromHtml(html: string): string {
  const $ = cheerio.load(html);
  $("script,style,noscript,svg,nav,footer,template,iframe").remove();
  $("br").replaceWith("\n");
  $("p,div,li,h1,h2,h3,h4,h5,h6,tr,section,article,dd,dt,ul,ol").append("\n");
  return $.root().text().replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
