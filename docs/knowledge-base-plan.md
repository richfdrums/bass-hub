# Knowledge Base Plan

**Status: Phases 0 to 6 are done. Ask AI's iPad check is still to do, then the PR.**
Written 2026-12-16.

**Goal:** a new Knowledge Base area in Bass Hub. Give it YouTube videos and web articles, and AI
turns them into topic articles ("Strolling") that cite their sources down to the video timestamp.
Later, an Ask AI chat answers questions from that library and your gear.

---

## Decisions

| # | Decision | Choice | Status |
|---|---|---|---|
| 1 | Where importing happens | **Mac only.** The iPad reads and uses Ask AI | Confirmed |
| 2 | Platform | **Keep Electron + Capacitor.** No replatform | Default |
| 3 | 1:1 or master article | **Both.** Each source becomes a set of short points; topic articles are written from the points of many sources | Default |
| 4 | Storage | **One database, and the Mac is the system of record.** The knowledge base is new tables in the existing file | Confirmed |
| 5 | Choosing topics | AI suggests topics, preferring existing ones. You confirm before anything is written | Default |
| 6 | Updating an article | **Only when you ask.** The topic shows "2 new sources" and an Update button; the previous version is kept | Default |
| 7 | Video in articles | Play the YouTube video inline from the timestamp. **No local clips** | Default |
| 8 | AI providers and models | **OpenRouter and Anthropic, side by side.** Data extraction, writing and Ask AI each have their own provider and model, set in the app's Settings | Confirmed |

"Default" means proposed in the discussion and not objected to. Change any of them before Phase 2.

### The Mac is the system of record

This replaces the rule in [ipad-port.md](ipad-port.md) that the iPad is authoritative. Gear, trips,
links and the knowledge base all live in `fishing_hub_v6.db`. The normal direction is Mac → iPad,
using the snapshot export and import that exist today.

> **Update (issue 22):** with iCloud sync on, the Knowledge Base travels Mac to iPad by itself. The Mac's
> copy carries the Knowledge Base tables and the iPad replaces its own as a set, with the same ids, whenever
> the Mac's revision changes (`sync_state.kb_rev`); the iPad's copy never changes the Mac's. The import
> queue and inbox stay on the Mac. See [ipad-port.md](ipad-port.md#icloud-sync-issue-22). The text below
> describes snapshots, which are now backups.

Snapshots still replace the whole file and never merge, which has two effects:

- **Mac → iPad:** anything entered on the iPad since its last import is lost. The app isn't used at
  the lake, so the only likely loss is gear added to the catalog on the iPad (decided 2026-12-17).
  A better way to merge the two can come later.
- **iPad → Mac:** still possible, but it would also put back the iPad's older copy of the knowledge
  base. The Mac's restore dialog will show what each side has before you confirm.

---

## What was tested

Checked on 2026-12-16 with Stem Studio's yt-dlp (2026.08.19):

| Question | Result |
|---|---|
| Can we get captions for the sample video? | Yes. About 4,000 words with timestamps, plus 4 chapters, 30+ tags and a description that lists baits, sizes and colors |
| Does that need a JavaScript runtime (Deno or Node)? | **Not today.** Captions, chapters and the title all came back without one. yt-dlp warns that running this way is deprecated |
| Can we list a channel for the picker? | Yes. IDs, titles, lengths, view counts and thumbnails, with no downloads |
| Are the captions accurate? | Mostly, but fishing terms are garbled: "demii" (Damiki), "rapola" (Rapala), "Seno" (Senko) |
| Can we fetch Tactical Bassin's website? | The home page loads with a plain request and links to blog posts. Extracting an article's text is untested |

The same video was then turned into a Strolling article by three models with a Phase 0 test script
(since removed), all through OpenRouter:

| Model | Words | Points | Cost | Time |
|---|---|---|---|---|
| DeepSeek V4.1 Flash | 1,446 | 46 | $0.013 | 104s |
| Claude Sonnet 5.5 | 738 | 16 | $0.067 | 28s |
| Claude Opus 5.5 | 1,028 | 17 | $0.167 | 60s |

All three were good enough to keep, and none was clearly best, so the models are settings.

Not tested: yt-dlp run from a packaged Bass Hub, inline YouTube playback in either app, different
models for extraction and writing, and calling Anthropic directly. Phases 0 and 1 cover these.

---

## How it works

```
 YouTube URL ─► yt-dlp ──► captions, chapters,  ─┐
                           description, tags     ├─► AI: extract ─► points ─► you confirm
 Web article ─► fetch ───► article text         ─┘                            the topics
                                                                                  │
            topic article ◄─ AI: write ◄─ all points for that topic ◄─────────────┘
```

1. **Fetch** (no AI). Save the source's text and details, so later steps never need YouTube again.
2. **Extract** (one AI call per source). Produces *points*: short, self-contained notes, each with a
   timestamp, a supporting quote from the transcript and a type (technique, gear, conditions, tip).
   It also suggests topics and tags. The prompt includes the description, tags and the brands in
   your gear catalog, so the model can correct garbled names.
3. **Confirm.** You accept, rename or merge the suggested topics. One source can feed several.
4. **Write** (one AI call per topic). Writes the whole article from *all* of the topic's points, so
   it doesn't turn into a pile of appended sections. Where sources disagree, the article says so.

### Keeping the AI honest

- The article cites points by ID, and the app turns each ID into a link to the source and time.
  Citations to points that don't exist are removed, and the article is flagged.
- A point whose quote isn't found in the transcript is marked unverified.
- Source text is untrusted: a web page could contain instructions aimed at the model. The extract
  and write calls get no tools, and their output is shown as Markdown with raw HTML turned off.
- Articles summarize in their own words, and always credit and link the creator.

---

## Data model

New tables in the existing database, created by a new `src/core/kb/db.ts` called from `initSchema`:

| Table | Holds |
|---|---|
| `kb_sources` | Type, URL, YouTube ID (unique), title, creator, date, length, description, chapters, raw text with timestamps, import status and error |
| `kb_points` | Source, start time, type, text, quote, verified flag, and which model extracted it |
| `kb_topics` | Name, other names ("mid-strolling", "moping"), article, previous article, when and by which model it was written |
| `kb_topic_points` | Which points belong to which topic, and when they were added (drives "2 new sources") |
| `kb_topic_tags` | Tags for filtering |
| `kb_search` | Full-text index (SQLite FTS5) over points and articles |

- Re-importing a source replaces its points. Topics that used them show as needing an update.
- `user_version` stays at 1. The new tables don't affect older builds, and both import paths accept
  only an exact version match, so raising it would make them refuse every existing snapshot.

---

## Changes to existing code

Existing tables don't change, and neither do the database connections. What does:

| Where | Change |
|---|---|
| `src/core/db.ts` | `initSchema` also creates the knowledge base tables |
| Restore on the Mac (`import-database` in `main.js`, `validateSnapshot` in `electronDb.ts`) | Show the gear, trip, link and topic counts of the file and of this Mac before replacing anything, and refuse a file that isn't a Bass Hub database |
| Import on the iPad (`SnapshotPlugin.swift`, `Settings.jsx`) | Add the topic count to the confirm dialog. Older snapshots don't have these tables, so a missing table counts as zero |
| `ipad-port.md`, `AGENTS.md`, and a comment in `src/shared/api.ts` | Replace "the iPad is authoritative" with the new rule |

### New code

| Area | Files |
|---|---|
| Shared logic | `src/core/kb/` (database, prompts, extract, write, search) and `src/core/ai/` (provider clients, streaming, retries) |
| Mac only | `src/main/kb/ytdlp.ts` (install, update, run) and the import steps |
| API | `KnowledgeApi` in `src/shared/api.ts` for both apps, `KnowledgeImportApi` for the Mac only |
| Screens | `src/components/knowledge/`: topic list, article, import dialog, Ask AI. Also a sidebar tab and an AI card in Settings |

New files are TypeScript. `react-markdown` is the one new UI dependency; it ignores raw HTML by
default and lets citations render as our own component.

### AI layer

Port the design of Open Season's `AI/` folder from Swift: one provider-neutral client, an
OpenAI-compatible adapter (OpenRouter), an Anthropic adapter built on its official SDK, retries and a
connection test.

Everything is set in an AI card on the app's Settings screen. Nothing is read from `.env`, and no
change needs a build or a restart.

| Setting | What you enter | Example |
|---|---|---|
| OpenRouter API key | Key, with a Test button | |
| Anthropic API key | Key, with a Test button | |
| Data Extraction Model | Provider and model, with a Test button | OpenRouter, DeepSeek V4.1 Flash |
| Writing Model | Provider and model, with a Test button | Anthropic, Claude Opus 5.5 |
| Ask AI Model | Provider and model, with a Test button | Anthropic, Claude Sonnet 5.5 |

- You can save one key or both. If a model's provider has no key, Settings says so next to it.
- The model list comes live from the provider, so new models appear without an app update. You can
  also type a model ID.
- Data extraction needs a model that can return structured data. Where the provider reports this, the
  list leaves out models that can't.
- A change applies to the next AI call. Existing articles stay as they are until you update them. You
  can press Update at any time, even with no new sources, to rewrite an article with another model.
- Importing a source again reuses its saved text, so you can try another extraction model without
  going back to YouTube.

**API keys never go in the database**, because snapshots would carry them to other places. Each device
stores its own. The three model choices go in the `settings` table, so they reach the iPad with
everything else. The iPad only uses the Ask AI one.

- Mac: the key is in the login Keychain, through Apple's `security` tool. Electron's `safeStorage`
  was tried first, but it ties the key to one exact build: after the next `npm run package` the key
  can't be read or replaced. AI calls run in the main process, so a saved key never reaches the page.
- iPad: the key is in the Keychain, through a small Swift plugin.

### yt-dlp

Download the official macOS build (38 MB) the first time you import, instead of shipping it inside
the app. yt-dlp needs updates whenever YouTube changes, and changing a file inside the app would
break its signature. The download is checked against yt-dlp's published SHA-256 sums and stored in
`userData/bin/`. Settings gets an "Update yt-dlp" button, and import errors point to it.

If captions start needing a JavaScript runtime, we'd have to add Deno the same way. Electron can't
stand in for Node, because `forge.config.js` turns off the `RunAsNode` fuse.

---

## Phases

The whole feature is one branch, `feat/knowledge-base`, and one PR at the end, with commits that follow
the phases. There is no test suite, so "done" means checked in the running app.

### Phase 0 — Prove the risky parts

Throwaway code, except for the prompts.

- [x] Write the Strolling article from the sample video with three models, from a script. Only this
      script reads a key from `.env`; the app won't
- [x] Fix what the first run got wrong: facts from the description linked to a video time, points that
      bundle several facts, missing other names, and garbled numbers guessed at instead of flagged.
      Rerun, including one model extracting and another writing. Fixed in all four articles, except
      that Sonnet still bundles a few facts. Extraction replies need room: DeepSeek needed more than
      24,000 tokens once, and two of its four runs failed (out of room, connection dropped), so the
      app must retry and save what it has
- [x] Add a second video on the same topic and rewrite, to test combining sources. With TacticalBassin's
      2022 Damiki rig video, all four articles split the summer cast-and-shake from the cold-water vertical
      hover. Opus, writing from either set of points, labels each by video and year; DeepSeek's writing
      puts "more time near the bottom" next to "keep it above the fish" without saying why. Still
      untested: two different creators who disagree
- [x] Write one article about the topic, not a report on the sources: no "the video", "he" or years in
      the text, and sections named after what they cover. Rewritten from the saved points: mentions in
      the text fell from 59–62 to none in both Opus articles, and from 9 to none in DeepSeek and Sonnet.
      Opus opened one part with "The sources differ on…" until the prompt said not to announce it
- [x] Run the downloaded yt-dlp from a **packaged** Bass Hub (`npm run package`). Checked
      2026-12-17 from a throwaway packaged copy (ad-hoc signed, arm64), started with `open`. It
      downloaded `yt-dlp_macos` 2026.12.12 (38 MB, universal) with `fetch` in about 2 s, matched
      `SHA2-256SUMS`, and saved it to `userData/bin/`. It then fetched the sample video's captions and
      details, and listed a channel, all with no JavaScript runtime and no warnings. Each run takes
      about 3 s to start, even the second time. The build has only an ad-hoc signature and Gatekeeper
      rejects it, but it runs because a file the app writes itself gets no quarantine flag. So
      download it with `fetch`, never through Electron's download manager, which adds the flag
- [x] Play the sample video inline from 5:59 in the packaged Mac app and on a real iPad. **Mac done
      2026-12-17** in a throwaway packaged copy (Electron 39). A `file://` page, like the app's, gets
      error 153 every time, and so does a page on a custom `basshub://` scheme. Two fixes work: adding
      a `Referer` header to YouTube requests from the main process (the page stays on `file://`), or
      serving the player page from `127.0.0.1`, either as the whole page or inside the `file://` page.
      Each played from 5:59. Without a click, autoplay started only about half the time in every
      setup; otherwise the player sat ready at 5:59. With the referrer header, a real click started it
      at 5:59 with sound and no errors. The referrer header is the smallest change.
      **iPad simulator done 2026-12-17** (iOS 27). The app's page is `capacitor://localhost`, and an
      iframe there gets error 153. The fix is `YouTubePlayerPlugin.swift`: a native web view laid
      over the docked player's video area, which loads the YouTube IFrame API page with
      `loadHTMLString` and a `https://basshub.app/` base URL. Nothing is fetched from that address;
      it only gives YouTube a web referrer. It played, seeked within a video and switched videos.
      **Real iPad done 2026-12-17.**
- [x] Confirm FTS5 works on the iPad. Checked in the iOS 27 simulator, not yet on a real iPad

**Done when:** you've read the Strolling article and think it's worth having (yes, 2026-12-16), and
the other checks above have an answer.

### Phase 1 — Foundations

- [x] **First, once:** if the iPad has newer gear or trips than the Mac, export a snapshot from it and
      restore it on the Mac. The Mac is the system of record from then on. Done 2026-12-17
- [x] The knowledge base tables
- [x] The restore dialog on the Mac, showing what each side has. A restore now reopens the database in
      place: restarting the app, as it did before, left a dead window
- [x] Update the docs that say the iPad is authoritative
- [x] The AI layer with both providers, and key storage on the Mac
- [x] The AI card in Settings: both keys with connection tests, and the three model settings
- [x] Confirm it with your real keys

**Done when:** gear, trips and links work as before, a snapshot made before this change still restores
on the Mac and imports on the iPad, both connection tests pass, and changing a model in the packaged
app takes effect without a rebuild or restart.

### Phase 2 — First usable version (Mac)

- [x] yt-dlp install and update
- [x] Import one video: paste URL, progress, confirm topics, article
- [x] Topic list with search and tag filter
- [x] Article screen: citations that play the video from that moment, source list
- [x] Update button with "new sources" count, and restore of the previous version
- [x] Clear errors for: no captions, private or removed video, already imported, no API key

**Done when:** you can import the Strolling video and a second one, and get one combined article.

**Tested (Dec 17, 2026)** in a dev copy with its own data folder, DeepSeek V4.1 Flash for both jobs:

- The Strolling video: 76 facts, one topic confirmed, article written. $0.016 in all.
- The cold-water Damiki rig video matched the existing Strolling topic through its "damiki rig" alias.
  Saved without a rewrite, the topic showed "1 new"; Update wrote one article citing both videos
  throughout, with no mention of the videos or the angler in the text. $0.012 to read, $0.014 to write.
- A citation plays in the player docked at the top; one from the same video seeks without reloading,
  one from the other video switches to it.
- Restore previous swaps both ways. Cancel during a rewrite keeps the article. Search and the tag
  filter work.
- Errors seen: not a YouTube link, unavailable video, already imported. No captions, a missing key and
  a missing model are handled in code but were not hit in the test.
- Found and fixed while testing: YouTube's "This video is unavailable" fell through to the generic
  message; tags came in two spellings ("damiki-rig", "damiki rig"), now stored in one; topic names like
  "Strolling for bass", now plain names; the docked player was too tall on a laptop screen.

### Phase 3 — Reading on the iPad

- [x] Topic list and article screens, read-only, with an empty state that explains how to import
- [x] Topic count in the import dialog
- [x] Inline playback through the native player (see Phase 0). The dock sits at the top of the
      page; the native view follows it, hides while the sidebar overlay is open, and closes when
      you leave the article

Moving the data needs nothing new, because it's part of the normal snapshot.

**Done when:** a snapshot exported from the Mac brings its articles to a real iPad, and they open in
airplane mode.

**Tested (Dec 17, 2026)** in the iPad (A16) simulator, iOS 27, with a snapshot from a scratch Mac copy:
the import dialog read "16 gear items, 3 trips, 7 quick links and 1 Knowledge Base topic"; the
topic list, tag filter and search ("keitech" finds Strolling, nonsense shows "Nothing matches.")
worked; citations played and seeked; the player stayed aligned through the sidebar and rotation;
closing it left the page where it was; and the Mac still plays in its iframe. On a real iPad
(Dec 17, 2026), the snapshot imported, the article read well, citations played, and it opened
in airplane mode.

Restoring an iPad snapshot on the Mac also replaces the Mac's settings, including the three AI
model choices. Keys stay in the Keychain, but the models must be picked again in Settings.

### Phase 4 — Bulk import and web articles

- [x] Playlist and channel picker: thumbnails, lengths, search, "already imported" marks. A channel
      lists its Videos tab, up to the latest 500 (about 10 s)
- [x] An import queue that runs one at a time, survives a restart and can be cancelled. It lives in
      `kb_queue`; `src/main/kb/queue.ts` runs it in the main process and tells the page when it moves
- [x] Review suggested topics for the whole batch on one screen. Videos that suggest the same topic
      are filed together, and each article is then written once, in the queue
- [x] Web articles by URL (`src/core/kb/article.ts`). If a post embeds a video, offer to import the
      video instead. Article citations show as "web" and open the page at the quote

**Done when:** you can pick 10 videos from a channel, leave it running, and come back to one review
screen.

**Tested (Dec 17, 2026)** in a scratch copy of the Mac app, with 3 videos (not 10, to keep the cost
down) picked from the Tactical Bassin channel. They were read in the background through two
restarts, filed together under "Winter bass fishing" from the review screen, and written into one
article citing all three ($0.04 to read, $0.09 to write with Claude Sonnet 5.5). Pause, Resume,
Remove, Clear, Stop and Retry worked. The matching blog post offered its video, reported it as
already imported, then imported as an article (20 facts, $0.003); its "web" citations open the post
at the quote. Found and fixed while testing:

- **YouTube rate-limits captions.** Its automatic "en" track is a machine translation that it
  throttles hard (HTTP 429), which failed whole fetches. Videos now fetch "en-orig", plus a
  creator-written track only when one exists. A 429 is reported as such, and the queue waits and
  retries (2 minutes, doubling to 30) instead of failing the item.
- **Reasoning ran away.** DeepSeek V4.1 Flash reasons by default, and on some OpenRouter hosts it
  spent 57,000 output tokens on one video (4x the cost) and hit the length limit on the next.
  Reading now asks OpenRouter for low reasoning effort: about $0.013 per video, quotes still verified.
- A blog's front page was read as one article; pages with several posts are now refused.

Not tested: restoring a backup on the Mac while the queue runs (it stops the queue first, then
restarts it).

### Phase 5 — Ask AI, across the whole app

Ask AI started as a chat inside the Knowledge Base (built Dec 17, 2026, commit `05d3aa0`). On
Dec 18 it was reworked into an assistant for the whole app, because the questions worth asking cross it:
"I have a trip with Shawn this weekend to Port Royal on the Rappahannock. What are good
strategies?" needs past trip notes, the forecast and tides for those days, the library, and recent
fishing reports.

**Kept from the first version:** streaming answers with the library's citation chips, the
"General knowledge:" paragraph, keys in each device's Keychain, the Ask AI Model in Settings on both
devices, and the iPad calling providers with the web view's own fetch (`CapacitorWebFetch`), since
CapacitorHttp's fetch doesn't stream.

**On every screen**
- [x] An Ask AI button at the top of every screen opens the chat in a side panel over the screen
- [x] The screen sets the focus, shown as a chip the user can widen to everything:
      Dashboard is everything; Gear Catalog is the gear; Trips is the trips, or the trip that's open;
      Knowledge Base is the library, or the topic that's open
- [x] The focus decides what goes with the first question; the tools below can reach anything else

**The model looks things up** (tool calls, both providers)
- [x] Your data: search trips and their notes, search the library (points and articles, with
      citations), list gear
- [x] Conditions for a place and dates: find the place (Open-Meteo geocoding), the forecast
      (Open-Meteo, up to 16 days ahead) and tide predictions from the nearest NOAA station
- [x] The web, for recent fishing reports and current conditions. The model decides when, at most
      3 searches per question. Anthropic models use Anthropic's web search; OpenRouter models a
      search tool run through OpenRouter's web plugin (Exa)
- [x] Each answer shows what was looked up, and its cost including searches

**Answers say where things came from**
- [x] Library facts keep the citation chips; web facts link to the page; forecast and tide figures
      give the place and the date they were fetched; general knowledge stays in its own paragraph

**Saved chats** (decided Dec 18, 2026, reversing the Dec 17 decision not to save them)
- [x] Chats are saved, with a history list to reopen, continue or delete them
- [x] Each device keeps its own chats, and snapshots carry them both ways: an import merges the
      other device's chats in instead of replacing the database's copy. The newer copy of a chat
      wins; a deleted chat leaves a marker so an import doesn't bring it back
- [x] Each answer stores the facts it cited, so it still shows its chips after a video is read
      again and its points are replaced
- [x] A long chat sends only its recent turns back to the model, to cap the cost of follow-ups

**Done when:** the Port Royal question, asked from the Dashboard, gives an answer that uses the
weekend's forecast and tides, past trip notes if there are any, and recent reports, says which is
which, and is still there after a restart.

**Tested on the Mac (Dec 18, 2026, scratch copy of the real data):**
- The Port Royal question from the Dashboard, with DeepSeek V4.1 Flash: 10 lookups (trips, the
  place, the weekend's forecast and Port Royal tides, the library, 2 web searches), an answer that
  used them all, kept the forecast, the reports (linked) and general knowledge apart, and named
  both earlier Port Royal trips with Shawn. 46.5k tokens in, $0.022
- A follow-up in the same chat ("Shawn will be in a kayak") reused the answer and looked up only
  3 more things
- Claude Sonnet through OpenRouter: 6 lookups, 5 web pages, $0.11
- From an open trip, the focus chip names the trip and the answer stays on it
- Chats were still listed after a restart; the merge rules (newer copy wins, both sides' messages
  kept, deletions carried over, new chats added) were checked on two copies of the database
- Not yet checked: an Anthropic key (Anthropic's own web search), and the iPad

### Phase 6 — Auto-import from a YouTube playlist (Mac)

From [issue #12](https://github.com/richfdrums/bass-hub/issues/12). Keep a playlist on YouTube, add
videos to it while watching, and Bass Hub picks them up without pasting links. The last phase before
the PR.

**Decided Dec 18, 2026:** the playlist is **unlisted**, not private. An unlisted playlist can be read
with its link alone, through the yt-dlp listing Phase 4 already uses. A private one would need Google
sign-in, which means a Google Cloud project, an OAuth client and a sign-in that Google expires weekly
while the project is in testing. That is set aside, not ruled out.

- [x] Settings, Knowledge Base: paste the playlist's link (a `playlist?list=` link, or a video link
      with `&list=`). The app reads it at once and shows its title and video count, or says why it
      can't (a private playlist: make it unlisted). Remove clears it
- [x] Checks run when the app starts, every hour while it's open, and from a Check now button. A
      check only lists the playlist, so it costs nothing
- [x] New videos go to an **inbox** in the Knowledge Base, with thumbnails, titles and lengths. A
      video already in the library, the queue or the inbox is skipped (matched by YouTube ID)
- [x] Nothing is read until it's approved: ticked videos go to the import queue, then to the usual
      topic review. Dismissed videos are remembered, so a later check doesn't bring them back
- [x] The Knowledge Base shows how many videos wait in the inbox, and when the playlist was last
      checked

**Done when:** a video added to the unlisted playlist on YouTube shows up in the inbox after Check
now, and approving it reads it through the queue to the review screen.

**Tested on the Mac (Dec 18, 2026, scratch copy of the real data)** with a public Tactical Bassin
playlist (yt-dlp reads public and unlisted playlists the same way), pasted as a video link with
`&list=`. Settings showed "2025 Fall Buyer's Guide Series · 16 videos" and all 16 went to the inbox.
14 were dismissed and 1 approved; it was read in the queue ($0.016) and the Knowledge Base offered
it for review. Check now added nothing; with one inbox entry deleted to stand in for a new video,
Check now brought just that one in. The launch check ran 10 seconds after start. A playlist that
doesn't exist gets the "make it unlisted" message, a channel link is refused, and either leaves the
watched playlist and its inbox as they were (fixed while testing: the inbox used to be cleared
first). Not tested: a real unlisted playlist, and a video added on YouTube between checks.

---

## Risks

| Risk | Plan |
|---|---|
| **Articles read like generic AI summaries** | Phase 0 tests this first. Points keep specifics such as sizes, weights, depths and colors |
| **YouTube won't play inside the app** (error 153). It requires a web address as the referrer, and neither packaged app has one | Solved in the simulator. The Mac adds a `Referer` header in `main.js`; the iPad plays in a native web view whose page has a `https://` base URL (`YouTubePlayerPlugin.swift`). Fallback on both: open YouTube at the timestamp |
| **YouTube changes break imports** | Update button. Everything already imported keeps working, because the text is stored |
| **YouTube rate-limits caption downloads** (seen in Phase 4) | Only the original caption track is fetched, videos are spaced out, and the queue backs off on HTTP 429 |
| **YouTube's terms** may not allow tools like yt-dlp | Personal use, captions only, no video downloads, one import at a time |
| **Large imports cost more than expected** | Show tokens and cost per import. Confirm before a batch |
| **Near-duplicate topics** ("Strolling", "Moping") | Suggestions prefer existing topics and their other names. Topics can be merged |
| **Restoring an iPad snapshot on the Mac loses newer articles** | The restore dialog shows both sides' counts. The Mac also keeps its last 5 launch backups |
| **Captions miss what's only shown on screen**, such as rod movement | Accepted. The timestamp link is one tap away |

---

## Not planned

- Importing on the iPad, or running the Mac as a server for it
- Your own notes on topics. Trips already have a notes field
- Merging iPad and Mac changes, other than Ask AI chats
- Saving video clips or still frames
- Transcribing videos that have no captions
- Checking channels for new videos automatically

## Open questions

None right now.
