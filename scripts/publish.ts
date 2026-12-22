// Puts the committed code on the public website: npm run publish:pages "What changed"
// Your own commits stay on this computer. The public repository gets one new commit per publish, under GitHub's private
// address for you, on a branch called "public" that shares no history with yours.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";

const run = (cmd: string, args: string[], env: Record<string, string> = {}) => execFileSync(cmd, args, { encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 64e6, stdio: ["ignore", "pipe", "pipe"] }).trim();
const maybe = (cmd: string, args: string[]) => { try { return run(cmd, args); } catch { return ""; } };
const stop = (why: string): never => { console.error(why); process.exit(1); };
const REPO = process.env.PAGES_REPO ?? "shortlist", message = process.argv[2] ?? "Update Shortlist", dry = process.argv.includes("--check");

if (maybe("git", ["status", "--porcelain"])) stop("Some changes aren't committed yet. Commit them first, then publish.");
// Nothing private may leave: your folders, your email, real keys, or anything from data/.
const files = run("git", ["ls-tree", "-r", "--name-only", "HEAD"]).split("\n");
const never = files.filter((f) => /^data\/|(^|\/)\.env($|\.(?!example))|\.(db|sqlite|xlsx)(-\w+)?$/.test(f));
if (never.length) stop(`These files are private and can't be published: ${never.join(", ")}`);
const mine = [homedir(), maybe("git", ["config", "user.email"]), maybe("git", ["config", "--global", "user.email"]), ...maybe("git", ["log", "--format=%ae%n%ce"]).split("\n"), ...(process.env.PRIVATE_WORDS ?? "").split("\n")].filter((x) => x && !/noreply/.test(x));
const keys = /gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{60,}|sk-ant-[\w-]{20,}|AIza[\w-]{35}|GOCSPX-[\w-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY/;
for (const f of files) {
  const text = run("git", ["show", `HEAD:${f}`]).toLowerCase(), raw = keys.test(run("git", ["show", `HEAD:${f}`]));
  if (raw || mine.some((x) => text.includes(x.toLowerCase()))) stop(`${f} holds something private (${raw ? "a key" : "your folder or email address"}). Take it out, commit, then publish.`);
}
console.log(`Checked ${files.length} files. Nothing private found.`);
if (dry) process.exit(0);

const me = JSON.parse(run("gh", ["api", "user", "--jq", "{login, id}"])) as { login: string; id: number }, email = `${me.id}+${me.login}@users.noreply.github.com`;
const url = `https://github.com/${me.login}/${REPO}.git`, tree = run("git", ["rev-parse", "HEAD^{tree}"]), parent = maybe("git", ["rev-parse", "--verify", "--quiet", "refs/heads/public"]);
if (parent && run("git", ["rev-parse", `${parent}^{tree}`]) === tree) console.log("The public branch already has this version.");
else {
  const who = { GIT_AUTHOR_NAME: me.login, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: me.login, GIT_COMMITTER_EMAIL: email };
  const commit = run("git", ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", message, "-m", "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"], who);
  run("git", ["update-ref", "refs/heads/public", commit]);
}
const others = run("git", ["log", "public", "--format=%ae%n%ce"]).split("\n").filter((x) => x !== email);
if (others.length) stop("The public branch has a commit with another email address, so it wasn't sent.");
run("git", ["push", url, "public:main"]);
console.log(`Sent to https://github.com/${me.login}/${REPO}. The site updates in a few minutes: https://${me.login.toLowerCase()}.github.io/${REPO}/`);
