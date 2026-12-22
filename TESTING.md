# What was tested

Last run December 22, 2026, on macOS with Node 22.18 and Chrome. All 267 rule tests passed on both databases, the computer's and the browser's, along with all 27 browser checks and all 60 checks of the browser version.

The browser checks used a separate demo database with 532 made-up opportunities: long titles, several seasons, undated research leads, and 58 items in one status.

## The scenarios you listed

| Scenario | Result | How it was checked |
| --- | --- | --- |
| Save a link when the page can't be read, log a past application, find both after reloading | Pass | Browser |
| Search finds an item in a collapsed group; List and Board keep filters; moving a card updates everything; undo works | Pass | Browser, including a real drag and a keyboard move |
| Deadline, reference deadline, and follow-up coexist; finishing one leaves the others | Pass | Browser and rules |
| A listing found twice is suggested once; a new cycle stays separate; dismissed or applied items leave recommendations | Pass | Rules; removing, saving, and applying also in the browser |
| A confirmation for an untracked application suggests an item; logging it by hand first still gives one record; repeated imports and scans add nothing | Pass | Rules; adding from an email and importing twice also in the browser |
| A failed source or AI outage doesn't break the tracker; a retried weekly job sends one email at most | Pass | Rules, with a stand-in mail service |
| Comfortable on phone and desktop, by keyboard, in dark mode, at real volume | Pass | Browser: 20 screens at 375 and 1280 pixels wide, light and dark, checked for sideways scrolling, text contrast, and unnamed controls, plus touch-target size on phones |
| Well-known, startup, and first-year listings lead; side roles, overseas programs, and things you've applied to trail; one company can't fill the top | Pass | Rules |
| Applied and Delete work in one click from the list, the board, Home, and Discover, with Undo, a changed date, Deleted, and Restore | Pass | Rules and browser. The board and Home buttons share the list's code and were checked by eye |
| Deleted items stay gone after another import or listing check; only deleted items can be removed forever | Pass | Rules |
| Best picks leaves out roles for other levels, fields, seasons, and countries, and holds each company to three | Pass | Rules, and by reading the results on real listings |
| Roles whose text asks for a master's or PhD, another class year, or an earlier graduation date aren't suggested to a first-year, whatever the job site's tags say | Pass | Rules built from real postings, a comparison of old and new results on 5,255 listings, and browser |
| Show more stays open, and rows keep their place while you save, start, apply, or undo. Applied is green and Saved is yellow in light and dark | Pass | Rules and browser |
| Searching Discover shows matching items from your own list, with their status | Pass | Rules and browser |
| Closing soon and New since your last visit show only what they say, and a first visit calls nothing new | Pass | Rules and browser. The time away was simulated |
| Roles you're too early for are grouped by the summer you'd fit; Remind me, Undo, and coming back in the right year work, and a reminder survives the old posting closing | Pass | Rules, with the clock moved ahead, and browser |
| An application that's gone quiet asks for a follow-up, says what the wait counts from, and stops when you answer. Programs wait longer, people you emailed less, and nobody is asked more than twice | Pass | Rules, with the clock moved day by day, and browser. The list of days it would ask on was also worked out for a real list of 70 items |
| Any date goes to Apple Calendar as a file or to Google Calendar as a filled-in event. Pressing again updates the same event, interviews keep their time in any time zone, and Add all adds each date once | Pass | Rules, browser, and Calendar on an iPhone simulator. For Google, only the filled-in address was checked, without an account |
| Home gives the right deadline when another date comes first, and never makes up a day for one known only by its month | Pass | Rules and browser, and by comparing every suggestion for a real list with what's saved |
| Weak items on your own list are set aside with a reason; starring, planning, or starting one keeps it | Pass | Rules and browser |
| Going through applications one at a time, by keyboard, with Undo; being asked about an application when you come back | Pass | Browser. Coming back was simulated with a focus event |
| One-tap filters for class year, startups, Bay Area, and travel or housing help, alone and combined | Pass | Rules and browser |
| Plain black or plain white, remembered after a reload | Pass | Browser |
| A hand-kept tracker with "Company — Program" names, a first-years column, and a separate deadline calendar imports cleanly, twice, with no copies | Pass | Rules, with made-up data |

With 538 records, the list answered in about 5 ms, search settled in about 0.2 seconds, and opening 279 rows took about 0.5 seconds.

## The browser version

These checks serve the built site the way GitHub Pages does, with made-up listings and a stand-in for GitHub's sync service.

| Scenario | Result | How it was checked |
| --- | --- | --- |
| A first visit shows today's listings with nothing to set up, and asks no other site for anything | Pass | Browser |
| Applied, Save, Delete, Undo, and Restore, still there after a reload; every address can be reloaded or bookmarked | Pass | Browser |
| Two open tabs share one list, and closing either leaves the other working | Pass | Browser |
| Leaving the page partway through an update or a first visit does no harm: the list stays as it was, and the work starts over next time | Pass | Rules and browser. Also 89 interruptions on real listings in the Safari engine that comes with macOS 26.6 |
| Safari keeps a page you've left in the background, and Shortlist still opens in the same tab, or when you go Back | Pass | The Safari engine that comes with macOS, 40 of 40 tries. The automatic check imitates this, because test browsers turn that feature off |
| Updating the site keeps everything saved, with an old tab still open, and after going back to the old version and forward again | Pass | Browser, from the published version to this one |
| A list from the computer version comes across once, however often the file is read | Pass | Rules and browser, and with a real list of 70 items, compared field by field |
| A laptop and a phone end up with the same list: separate edits combine, deletes carry over, an edit beats a delete, and nothing keeps bouncing between them | Pass | Rules and browser, with the stand-in |
| A public repository or a bad key is refused in plain words, and the key is never in the saved file | Pass | Rules and browser |
| A connection that drops while the app loads is tried again, and a dead one is explained | Pass | Browser |
| Without a connection, an open page keeps working and saving | Pass | Browser. Opening the page fresh does need a connection |
| Shortened postings lead to the same decision as full ones | Pass | 1,397 real postings, five profiles: no change in who can apply |
| A source that fails keeps the day before's listings; if all fail, nothing is published | Pass | Rules |
| The morning refresh happens once a day however late GitHub starts it, never publishes code that failed its checks, and the page says how old the listings are | Pass | Rules. Whether GitHub starts it on time isn't something a test can settle |
| A tab left open from before an update says to close it when it can't do something new | Pass | Browser, from the published version to this one |
| On an iPhone, one tap opens a row, a message never covers the tabs, and an empty date box says what goes in it | Pass | Browser at phone size, and the iPhone simulator |
| Losing the internet gives one notice about sources, not dozens | Pass | Rules |

## Outside connections

| Connection | Tested live? |
| --- | --- |
| Simplify list, NSF awards, MathPrograms.org | Yes |
| Underclassmen Opportunities list | Yes |
| Greenhouse, Ashby, and Lever boards in the starting set (about 50 employers) | Yes |
| Program pages, RSS feeds | Yes, with one public example each. Neither is in the starting set. A page that refuses automated readers shows an error in Settings |
| Gmail | No. Needs a Google client ID and your sign-in. Tested against a stand-in |
| Google Sheets | No. Same requirement. Tested against a stand-in; Excel and CSV files were tested directly |
| Weekly email over SMTP | No. Needs a mail account. No email has been sent |
| AI page reading | No. Needs an Anthropic key. Tested against a stand-in |
| Brave web search | No. Needs a key. Tested against a stand-in |

The last live check read 5,228 listings from all 58 sources in 52 seconds, with none failing.

`npm audit` reports no known vulnerabilities. `package.json` pins patched versions of three HTML-parsing packages, because the library that uses them hasn't updated yet.

## Not tested

- The Mac background helper across a real sign-out, restart, or overnight sleep. It was installed on this Mac, could read and write its data, and came back by itself after being stopped.
- Class-year and travel wording is read by fixed rules. They were spot-checked against real postings, not every one, so read the posting before you rely on it.
- Firefox and real phones. Phone checks used Chrome at phone size and the iPhone 18 Pro simulator (iOS 27.3). Each published change also runs the browser version's checks in WebKit, the engine behind Safari, on GitHub's Mac.
- Google Calendar with a signed-in account. On a phone, Google drops the date if you have to sign in first, so the app says to press the button again.
- Sync with a real GitHub key. It was tested against a stand-in that answers the way GitHub's documentation describes.
- Hosting on a server, and an outside scheduler calling it.
- Screen readers. Labels, focus, and keyboard paths were checked.
