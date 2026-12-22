// The public listings file carries short excerpts, never whole postings: what the role is, plus the lines
// that say who can apply, what it pays, and when it closes. The full text stays on the employer's page.
import { saysDegree } from "./text.ts";

const KEEP = /\b(freshm[ae]n|first[- ]years?|sophomores?|juniors?|seniors?|rising|underclass\w*|undergrad\w*|bachelor\w*|b\.?s\.?|master\w*|ph\.?\s?d\.?|doctora\w*|mba|graduat(?:e|es|ing|ion)|new grads?|class(?: of| years?| standings?)|all years|any year|(?:first|second|third|fourth|1st|2nd|3rd|4th)[- ]year|enrolled|eligib\w*|citizen\w*|permanent resident|sponsor\w*|visa|work authori[sz]ation|high[- ]?school\w*|visiting students|stipends?|salary|compensation|hourly|unpaid|volunteer|per (?:hour|week|month|year|annum)|housing|lodging|accommodations?|airfare|flights?|relocat\w*|deadline|rolling|applications? (?:are |is )?(?:now |currently )?(?:open|closed?|due)|no longer accepting|start-?ups?|venture[- ]backed|seed[- ]stage|early[- ]stage|series [abc]|founding|y combinator|yc|remote)\b|\b(?:cover|reimburse|pay for|paid|provide)\w*[^.]{0,40}\btravel|\btravel\b[^.]{0,30}\b(?:covered|paid|reimbursed|provided|included|stipend|support|allowance)|[$]\s?\d[\d,.]*k?(?![\d,.]*\+?\s?(?:[bm]\b|bn\b|million|billion))|\b(?:students?|residing|based|studying) in (?:the )?[A-Z]/i;
/** These decide whether you can apply at all, so they're kept before anything else runs out of room. */
const VITAL = /\b(citizen\w*|permanent resident|sponsor\w*|graduat(?:e|es|ing|ion) (?:in|date|between|by|from|after|before)|(?:rising|current) (?:freshm\w+|sophomores?|juniors?|seniors?)|freshm[ae]n|first[- ]years?|sophomores?|high[- ]?school\w*|deadline)\b|[$]\s?\d[\d,.]*k?(?![\d,.]*\+?\s?(?:[bm]\b|bn\b|million|billion))/i;
/** Lines about the employer's legal duties mention the same words and say nothing about the role. */
const LEGAL = /\b(equal opportunity|regardless of|without regard|protected (?:veteran|status|class)|discriminat\w+|reasonable accommodations?|e-verify|criminal histor\w+|privacy (?:policy|notice)|disabilit(?:y|ies)|401\(?k|parental leave)\b/i;
const ROLE = /(?:^|\n)[ \t]*(?:about (?:the|this) (?:role|job|internship|position|program|team|opportunity)|the role|what (?:you(?:[’']ll| will)|you) (?:do|be doing|work on)|responsibilities|in this role|job description|role overview|your role|overview)\b[^\n]{0,40}\n+/i;
/** Named so your interests and skills can still match a listing whose full text isn't here. */
const TERMS = `math|mathematics|machine learning|deep learning|artificial intelligence|reinforcement learning|natural language processing|NLP|computer vision|robotics|generative AI|LLMs?|large language models?|data science|data engineering|statistics|probability|optimization|combinatorics|algebra|topology|geometry|number theory|analysis|cryptography|algorithms|distributed systems|operating systems|databases|compilers|networking|security|infrastructure|cloud|backend|front[- ]?end|full[- ]?stack|mobile|iOS|Android|embedded|game development|graphics|quantitative|trading|finance|economics|physics|biology|neuroscience|chemistry|healthcare|education|climate|policy|design|product management|Python|Java|JavaScript|TypeScript|C\\+\\+|C#|Rust|Go|Golang|Kotlin|Swift|Scala|Ruby|PHP|R|MATLAB|Julia|SQL|OCaml|Haskell|React|Node\\.js|Next\\.js|Django|Flask|Spring|PyTorch|TensorFlow|JAX|NumPy|pandas|scikit-learn|Spark|Kafka|Docker|Kubernetes|AWS|GCP|Azure|Linux|Git|CUDA|GPU|FPGA|Verilog|Lean|LaTeX`;
const MENTION = new RegExp(`(?<![A-Za-z0-9])(?:${TERMS})(?![A-Za-z0-9+#])`, "g"), MENTION_ANY = new RegExp(`(?<![A-Za-z0-9])(?:${TERMS.split("|").filter((t) => t.length > 5).join("|")})(?![A-Za-z0-9+#])`, "gi");

export function excerpt(text: string, max = 1500): string {
  text = text.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "").replace(/\r/g, ""); // nobody's address belongs in a public file
  if (text.length <= 800) return text.trim();
  const at = text.match(ROLE), body = (at ? text.slice(at.index! + at[0].length) : text).replace(/[ \t]+/g, " ").trim();
  const cut = body.slice(0, 340), end = Math.max(cut.lastIndexOf(". ") + 1, cut.lastIndexOf("\n")), about = cut.slice(0, end > 140 ? end : cut.lastIndexOf(" ")).trim();
  const lines = [...new Set(text.split(/(?<=[a-z0-9)][.!?;])\s+|\n+/).map((s) => s.replace(/\s+/g, " ").trim()))], keep = new Map<number, string>();
  let size = about.length;
  const decides = { test: (s: string) => VITAL.test(s) || saysDegree(s) || /\b(?:second|third|2nd|3rd)[- ](?:year )?(?:to|through|–|-) ?(?:third|fourth|3rd|4th)[- ]year/i.test(s) };
  for (const want of [{ test: (s: string) => saysDegree(s) }, decides, KEEP]) for (const [i, s] of lines.entries()) {
    if (keep.has(i) || s.length < 6 || !want.test(s) || about.includes(s) || (LEGAL.test(s) && !(/\bcitizen/i.test(s) && !/regardless of|without regard|equal opportunity/i.test(s)))) continue;
    const hit = Math.max(0, s.search(want === KEEP ? KEEP : VITAL)), short = s.length <= 260 ? s : s.slice(Math.max(0, hit - 110), hit + 150).trim();
    if (size + short.length > max) continue;
    keep.set(i, short); size += short.length;
  }
  const kept = [...keep].sort((a, b) => a[0] - b[0]).map(([, s]) => s);
  const seen = new Map<string, string>();
  for (const re of [MENTION, MENTION_ANY]) for (const m of text.matchAll(re)) if (!seen.has(m[0].toLowerCase())) seen.set(m[0].toLowerCase(), m[0]);
  const said = `${about} ${kept.join(" ")}`.toLowerCase(), extra = [...seen].filter(([k]) => !said.includes(k)).map(([, v]) => v).slice(0, 25);
  return [about, ...kept, extra.length ? `Mentions ${extra.join(", ")}.` : ""].filter(Boolean).join("\n");
}
