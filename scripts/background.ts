// Keeps Shortlist running on this Mac, from sign-in onward: npm run background install | status | remove
// "print" shows the file that install would write, without changing anything.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const LABEL = "local.shortlist", file = join(homedir(), "Library/LaunchAgents", `${LABEL}.plist`), log = join(homedir(), "Library/Logs/Shortlist.log"), root = fileURLToPath(new URL("..", import.meta.url));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${esc(process.execPath)}</string><string>${esc(join(root, "server/index.ts"))}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>${esc(log)}</string>
  <key>StandardErrorPath</key><string>${esc(log)}</string>
</dict></plist>
`;
const domain = `gui/${userInfo().uid}`, stop = () => spawnSync("launchctl", ["bootout", `${domain}/${LABEL}`], { stdio: "ignore" }), loaded = () => spawnSync("launchctl", ["print", `${domain}/${LABEL}`], { stdio: "ignore" }).status === 0, what = process.argv[2];

if (what === "print") process.stdout.write(plist);
else if (process.platform !== "darwin") { console.error("This helper is for macOS. On Linux, run `npm start` from a systemd service."); process.exit(1); }
else if (what === "install") {
  if (!existsSync(join(root, "dist/index.html"))) { console.error("Run `npm run build` first."); process.exit(1); }
  mkdirSync(join(homedir(), "Library/LaunchAgents"), { recursive: true }); writeFileSync(file, plist); stop();
  // Unloading finishes a moment after bootout returns, and loading before then fails with "5: Input/output error".
  for (let i = 0; i < 60 && loaded(); i++) await setTimeout(250);
  for (let i = 0; ; i++) {
    const r = spawnSync("launchctl", ["bootstrap", domain, file], { encoding: "utf8" });
    if (!r.status) break;
    if (i >= 9) { console.error(`macOS wouldn't start the background service: ${r.stderr.trim()}\nRun this again in a minute.`); process.exit(1); }
    await setTimeout(500);
  }
  console.log(`Shortlist now starts when you sign in. Messages go to ${log}\nIf macOS asks to let node read your Documents folder, allow it.`);
} else if (what === "remove") { stop(); rmSync(file, { force: true }); console.log("Shortlist no longer runs in the background. Your data is untouched."); }
else if (what === "status") {
  const r = spawnSync("launchctl", ["print", `${domain}/${LABEL}`], { encoding: "utf8" });
  console.log(r.status ? "Not running in the background." : `Background service: ${/state = (.+)/.exec(r.stdout)?.[1] ?? "loaded"}. Messages: ${log}`);
} else console.log("Use one of: npm run background install, status, remove, print");
