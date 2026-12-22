# Shortlist

A private tracker for internships, research programs, REUs, fellowships, and cold outreach. It finds new listings every day, keeps your deadlines and next steps in one place, and never applies or emails anyone for you.

There are two ways to use it:

- **In a browser**, at https://threepoint1four.github.io/shortlist/. Nothing to install, and it works on a phone. See [The browser version](#the-browser-version).
- **On your own computer**, as one small program with one database file. This adds Gmail catch-up and the weekly email. Start below.

Each keeps its own list. Every outside connection is optional.

## Start it

You need Node 22.18 or newer.

```bash
npm install
```

```bash
npm run build
```

```bash
npm start
```

Open http://localhost:4173 and choose a password. The first check for new listings starts right away and takes about a minute. Then open **Settings, Profile** and add your class year, graduation month, interests, and seasons. Those decide what Discover shows and why.

To look around with made-up data first, run `npm run demo` and open http://localhost:4174. The command prints the password. Demo data lives in `data/demo`, is rebuilt on every start, and never mixes with yours.

## The browser version

GitHub Pages only hands out files, so the whole app, database included, runs inside your browser. Each morning, GitHub reads the same public sources and publishes one file of listings, which the app then sorts for you on your device. GitHub starts timed jobs late, and skips some when it's busy, so there are five tries a day, the first at about 6 Eastern. The first to run does the work and the rest stop. Discover always shows how old the listings are. To refresh them yourself, open **Actions**, then **Publish**, then **Run workflow** on GitHub, and choose **yes**.

**What's public:** the code and that file of listings. **What isn't:** your list, your profile, and what you've applied to. They stay in your browser. Anyone can open the address, but they get an empty tracker of their own.

**Bring your list over from your computer:** in the app on your computer, open Settings, Data and account, and download **Everything (JSON)**. In the browser version, choose **Bring in a list you already have** on Home. Reading the same file again adds nothing twice.

**Use it on more than one device:** Settings, Sync has three steps. You make a private repository on GitHub, make a key that can open only that repository, and paste the key in. Do the last step on each device. Edits made on two devices are combined, and GitHub keeps every earlier version. The app refuses to sync to a public repository. The key lasts up to a year, and the app tells you when it stops working.

Without sync, the only copy is in that browser. Safari can clear a site's storage after a week without a visit unless you add it to your Home Screen, so turn on sync or export now and then.

**What it can't do:** catch up from Gmail, send the weekly email, or read most pasted links, because other sites don't let a web page read them. Links to Greenhouse, Lever, and Ashby jobs do work. For the rest, the link is saved and you fill in the details.

**Publish a change:** commit it, then run this. It checks for private details first, and sends the files without your commit history.

```bash
npm run publish:pages "What changed"
```

To try it on your computer first, run `npm run build:pages`, then `npm run collect dist-pages/listings`, then `node scripts/static.ts`, and open http://localhost:4175/shortlist/.

## Keep it running for the daily check

The 7 a.m. check and the weekly email need the program running, but not a browser tab. On a Mac, this starts it whenever you sign in:

```bash
npm run background install
```

`npm run background status` shows whether it's running, and `npm run background remove` turns it off. `npm run background print` shows the file it would install. Messages go to `~/Library/Logs/Shortlist.log`.

- If macOS asks to let `node` read your Documents folder, allow it. This project lives there.
- If the Mac is asleep or off at 7, the check runs when it's next awake. Each day's check runs once.
- After you change the code, run `npm run build`, then `npm run background install` again.

## Everyday use

**Every row has the same buttons:** Apply opens the site, I applied logs it with today's date, and the trash can deletes it. Each one can be undone. After you open an application and come back, the app asks whether you applied.

**In Discover, green means applied and yellow means on your list.** Rows you act on stay where they are, marked, until you leave the page, so the list never closes or jumps. Next time you visit, they're gone from Discover. Click the box to open the item.

**Searching Discover also searches your list.** Anything you saved, applied to, or finished with shows first under On your list, with its status and the date you applied.

**Closing soon** shows listings with a deadline in the next three weeks. Most listings don't give one, so an empty result doesn't mean nothing is closing. **New since** shows what turned up after your last visit. Four hours away from Discover ends a visit.

**Too early** holds good roles you can't apply to yet only because of your class year or graduation date, grouped by the summer you'd fit. Choose Remind me to put one on your list. It comes back on August 1 of the year before, and sooner if a posting you can apply to turns up. For the rest, a notice tells you when their year arrives. This all depends on the class year and graduation date in Settings, Profile. With a graduation date set, the app asks you each August to update your class year.

**Start applying**, on Home, takes you through what's open one at a time: near deadlines from your list first, then the strongest new finds.

**Follow-up nudges.** When an application has been quiet for three weeks, Home and the item itself suggest following up, and say what the wait counts from, such as "No reply since you applied on Nov 10". Programs get twice as long, counted from their deadline. People you emailed get about half as long. Choose **I followed up**, **Update** if you did hear back, **Remind me in a week**, or **No follow-up needed**. You're asked at most twice about the same silence, and never about low-priority items. Change the wait or turn it off in Settings, Reminders. Nudges show while the app is open; they aren't emailed or sent to your phone.

**Dates in your phone's calendar.** Press the calendar button next to any date still ahead, on Home, on the Calendar page, or in an item's details. **Add all** on the Calendar page takes every date at once. The first time, you choose Apple Calendar or Google Calendar. A date known only by its month has no button until you fill in the day.

- **Apple Calendar** (or Outlook, or anything else that opens calendar files) gets the date with alerts: 3 days and 1 day before a deadline, and 1 day and 1 hour before an interview.
- **Google Calendar** opens with the date filled in, and you press Save. Google's link can't set alerts, so pick one before you save if you want it. On a phone, sign in to Google first. Google takes **Add all** only on a computer, and the steps are shown.
- Your calendar keeps its own copy. If a date moves, press the button again: Apple Calendar offers to update the one it has. In Google Calendar, change or delete the old one.
- The computer version can't be opened from your phone. Use the browser version there, or add dates on the computer and let your calendar bring them over.

**Deleted** keeps what you remove until you delete it forever. Until then, importing or checking for listings won't bring it back.

| Key | Does |
| --- | --- |
| `N` | Add a link, a name, or an application you already sent |
| `Cmd K` or `Ctrl K` | Search everything, or run a command |
| `/` | Search the current list |
| Arrow keys, `Enter`, `Esc` | Move through rows, open, close |
| `A` `D` | Mark the focused row applied, or delete it |
| `M` `S` `X` | Move, star, or select the focused row |
| `Cmd Z` or `Ctrl Z` | Undo the last change while its message is showing |

**What comes first:** lists open with well-known names, startups, and programs made for first- and second-years. Business side roles such as sales and marketing, overseas programs, and things you've already applied to go lower. The one-tap filters above each list narrow it to underclassmen-only programs, anything first-years can apply to, startups, the Bay Area, or travel and housing help, and they combine.

**What gets left out:** Discover opens on Best picks, at most three per company, with the same job shown once. It leaves out roles meant for PhD, master's, or high school students, other class years or graduation dates, other fields, other seasons, and other countries. Everything adds back other fields, seasons, and countries, each with the reason. Roles you're only too early for are in Too early. The posting's own words decide who can apply, because the tags on job sites are often wrong. If a posting couldn't be read, it says so under Check first. If you haven't given a graduation date, your class year stands in for it. On your own list, weak items collect under Probably skip with a reason, and starring one keeps it. Nothing is deleted unless you do it.

**Black or white:** Settings, Appearance. It follows your device until you choose.

**Bring in an existing tracker:** Settings, Data and account, Import a spreadsheet. In Google Sheets, choose File, Download, Microsoft Excel, which keeps links and checkboxes. You see every change before it's saved, and importing again doesn't make copies.

## Optional connections

Copy `.env.example` to `.env`, fill in what you want, and restart. `.env` is never committed.

### Gmail catch-up and direct Google Sheets import

Read-only access that suggests updates for you to confirm.

1. In [Google Cloud Console](https://console.cloud.google.com), create a project. Enable the **Gmail API**, and the **Google Sheets API** if you want it.
2. Set up the OAuth consent screen as **External** and add yourself as a test user. Add the scopes `gmail.readonly` and `spreadsheets.readonly`.
3. Create an OAuth client of type **Web application** with this redirect address: `http://localhost:4173/api/google/callback`
4. Put the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then restart.
5. Choose **Connect Gmail** in Settings.

While the consent screen is in Testing, Google ends the connection after seven days. Publishing the app (you can skip verification for personal use) avoids that, and Google shows an "unverified app" warning once. A school or work account may block outside apps, in which case only its administrator can allow it.

Email is matched with fixed rules on your computer and is never sent to an AI model. Only a one-sentence excerpt is kept. Disconnecting removes the stored token.

### Weekly email

Uses a separate sending account, never your Gmail connection. In `.env`:

```
EMAIL_TRANSPORT=smtp
SMTP_URL=smtps://user:password@smtp.example.com:465
EMAIL_FROM=Shortlist <shortlist@example.com>
```

Then enter your address in **Settings, Weekly email**, type the code you receive, and turn it on. It defaults to Sunday at 6 p.m. To try it without sending anything, use `EMAIL_TRANSPORT=file`, which writes each message to `data/outbox`.

Links in the email point to `APP_ORIGIN`. With the default setup they open only on this computer.

### Better page reading and web search

- `ANTHROPIC_API_KEY` lets an AI model fill in details from messy public job pages. A quoted fact is kept only if those words are on the page. Without a key, built-in rules do the reading.
- `BRAVE_API_KEY` lets you save web searches as a daily source.

## Where listings come from

| Source | What it covers |
| --- | --- |
| Simplify's public internship list | Software, AI, data, and quant internships |
| NSF award database | REU sites with funding that covers next summer |
| MathPrograms.org | Math programs, at the slow pace the site asks for |
| Underclassmen Opportunities | A public list of programs open to first- and second-years |
| Official job boards | About 50 employers to start, mostly startups such as Ramp, Perplexity, Figma, Etched, and Mercor, plus trading firms |

Paste a careers link in **Settings, Discovery** to watch another employer. Greenhouse, Lever, and Ashby boards work best. Program pages and RSS feeds also work.

What it doesn't cover: LinkedIn, Handshake, and anything else behind a login, and Y Combinator's job site, whose terms don't allow automated reading. NSF listings show that a site is funded, not that applications are open, so they always say to confirm the dates. Few fellowships, competitions, or lab openings appear in these sources, so add the pages you care about.

### How the ranking knows a name

The well-known and startup names are hand-picked lists at the top of `server/signals.ts`. Edit them to taste, then restart. Class year, travel, housing, and moving help come from each posting's own words, and anything unclear says "Check first".

## Your data

Everything is in `data/`: `shortlist.db`, plus `secret.key`, which encrypts Google tokens. Both are readable only by your account.

```bash
npm run backup
```

This makes a checked copy in `data/backups`, and it's safe while the app is running. To restore one, stop the app, replace `data/shortlist.db` with the copy, and delete any `shortlist.db-wal` and `shortlist.db-shm` files. You can also export CSV or JSON, or delete everything, from **Settings, Data and account**.

Database changes are SQL files in `server/migrations`, applied in order at startup.

## Hosting it somewhere else

Use a host with a permanent disk and one always-on process, such as a small virtual server behind HTTPS. Serverless hosts such as Vercel won't work, because they don't keep the database file.

Set `HOST=0.0.0.0`, `APP_ORIGIN`, `SETUP_CODE`, and `APP_SECRET`. The app refuses to start on a public address without `APP_ORIGIN` and `SETUP_CODE`. Add `https://your-address/api/google/callback` to the Google client if you use it.

If your host puts idle apps to sleep, set `CRON_SECRET` and have any scheduler call this every 15 minutes. Repeated calls are safe:

```
curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://your-address/api/cron
```

## Tests

```bash
npm test
```

```bash
npm run test:e2e
```

```bash
npm run test:pages
```

The first runs 267 checks of the rules, ranking, nudges, calendar files, imports, email matching, scheduling, security, and sync. Add `DB=browser` in front to run them on the browser version's database. The second drives the app in your installed Chrome against 530 made-up records, and the third does the same for the browser version. None of them touches your data, sends email, or calls outside services. Run `npm run build` before the second and `npm run build:pages` before the third.

[TESTING.md](TESTING.md) lists what was verified, and which connections haven't been tried with a real account.

## Layout

`server/` holds the API, sources, scheduler, and ranking. `web/src/` is the interface, and `web/src/local/` runs the server's code inside the browser and handles sync. `.github/workflows/pages.yml` publishes the site and its daily listings, and `scripts/plan.ts` decides which of the two a run should do. `shared/` has the statuses and date rules both use. `npm run dev` rebuilds as you edit, at http://localhost:5173.
