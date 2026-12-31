# Bass Hub

A local-first companion app for bass anglers: keep your tackle inventory and
wishlist, plan and log trips, save the links you keep going back to, and check
conditions on the water before you leave. Turn fishing videos and articles into
a Knowledge Base, and ask AI questions that draw on all of it. It runs on macOS
(Electron) and as a native iPad app (Capacitor) from one shared React codebase.
Your data is stored on your device in SQLite. The AI features are optional, use
your own API key, and send what they need to the AI provider you choose.

<p>
  <img src="doc/dashboard-dark.png" alt="Bass Hub dashboard in the dark theme" width="49%">
  <img src="doc/dashboard-light.png" alt="Bass Hub dashboard in the light theme" width="49%">
</p>

## Features

### Dashboard

Today's conditions at a glance. The strip across the top shows air temperature,
wind and gusts, barometric pressure with its trend, the next tide and sunset.
Below it: what you own, how many days until your next trip, your saved links, a
10-day forecast you can expand day by day (Open-Meteo), and the day's tide
curve for Port Royal on the Rappahannock (NOAA).

### Gear Catalog

Rods, reels, lures, line and terminal tackle, split into what you own and what
you want. Browse everything at once or filter by category, and search by brand
or model.

**Smart Add** fills in a new item from a product page: paste a URL from Tackle
Warehouse, Bass Pro Shops and similar sites, and Bass Hub reads the brand, model,
specs, description and photo for you. Items can re-fetch their product photo
later from the edit form.

![Gear Catalog](doc/gear-catalog.png)
![Adding gear with Smart Add](doc/gear-add.png)

### Trips

Plan upcoming trips and keep notes on past ones: dates, location, costs, links
and a journal. Each trip shows its location on a Google Map.

![Trips](doc/trips.png)
![Trip detail with map](doc/trip-detail.png)

### Links

Group the sites you use (retailers, how-to videos, lodges) so they're one click
away.

![Links](doc/links.png)

### Knowledge Base

Give Bass Hub YouTube videos and web articles, and AI turns them into topic
articles ("Strolling") that combine what every source says about a technique.

- **Import** a video, a web article, or a batch picked from a playlist or
  channel. Batches are read one at a time in the background, and the queue
  picks up where it left off after a restart.
- **Choose the topics.** AI suggests where each source belongs; you confirm
  before anything is written.
- **Check the sources.** Articles cite them with footnotes. A video citation
  plays the video from that moment, and a web citation opens the page.
- **Update when you want.** A topic shows how many new sources it has, and is
  rewritten only when you ask. The previous version can be restored.
- **Watch a playlist.** Link an unlisted YouTube playlist in Settings, and new
  videos you add to it wait in an inbox until you approve or dismiss them.

Importing and writing happen on the Mac. The iPad reads the finished articles
and plays the cited videos.

### Ask AI

The **Ask AI** button on every screen opens a chat beside what you're looking
at. It starts out focused on that screen, such as your gear or the trip you have
open, and you can widen it to everything.

To answer, it can look through your trips, gear and Knowledge Base, get the
forecast and NOAA tides for a place and dates, and search the web for recent
fishing reports. Answers cite the Knowledge Base, link to web pages, and keep
the model's own general knowledge in a separate paragraph. Each one shows what
was looked up and what it cost. Chats are saved, so you can come back to them.

Ask AI works on both the Mac and the iPad.

### Settings

Set your Google Maps and AI keys, choose the AI models, link the playlist to
watch, back up or restore the whole database, and fill in missing product photos
for gear that has a product URL.

![Settings](doc/settings.png)

### Light and dark themes

Choose Light, Auto or Dark with the switch in the top-right corner. Auto is the
default and follows the system's light/dark setting live; Light gives the ivory
theme and Dark the warm charcoal-and-brass theme. Your choice is remembered.

## Getting started (macOS)

**Requirements:** Node.js 18 or later and npm.

```bash
git clone https://github.com/richfdrums/bass-hub.git
cd bass-hub
npm install
cp .env.example .env   # then add your Google Maps key (optional)
npm start
```

`npm start` runs the app in development with hot reload. Trips show maps only
when a Google Maps key is set, either as `GOOGLE_MAPS_API_KEY` in `.env` or
under **Settings → Integrations**. The key needs the **Maps Embed API**
enabled. Everything else works without one.

To build the app:

```bash
npm run package   # Bass Hub.app in out/
npm run make      # distributable zip
```

### Setting up AI

Knowledge Base imports and Ask AI need an API key from
[OpenRouter](https://openrouter.ai), [Anthropic](https://platform.claude.com),
or both. The provider bills you for what you use.

1. Under **Settings → AI**, paste a key and press **Save**. Saving also tests it.
2. Pick a provider and model for each job: data extraction, writing and Ask AI.
   The iPad only needs the Ask AI model.

Keys are kept in the device's Keychain, never in the database, so backups and
snapshots don't carry them. Enter them on each device.

The first YouTube import downloads
[yt-dlp](https://github.com/yt-dlp/yt-dlp), which fetches captions and video
details, not the videos themselves. If YouTube imports stop working, update it
under **Settings → Knowledge Base**.

## Add to the wishlist from the browser

On a product page, send it to Bass Hub with one command. Bass Hub opens with the
gear form filled in from the page and set to **Wishlist**. Nothing is saved until
you click **Save**. If the product is already in your gear (owned or wishlist),
Bass Hub shows that item instead.

Both senders only open a link of the form `bass-hub://add?url=<encoded page address>`.
Bass Hub accepts `http` and `https` addresses and ignores any other link. If a form is open when a link arrives, Bass Hub keeps your
edits and shows **Product link waiting**. **Open now** leaves the form (unsaved
changes are lost). **Dismiss** drops the link.

### Mac: the `bhw` launcher

1. Build the app (needs only macOS):

   ```sh
   npm run build:launcher
   ```

   This makes `launcher/build/BHW.app`. It has no window and no Dock icon.
2. Copy it to Applications: `cp -R launcher/build/BHW.app /Applications/`
3. Install a build of Bass Hub that includes this feature (`npm run package`),
   and open it once, so macOS learns that Bass Hub handles `bass-hub://` links.
4. Open a product page in Chrome or Safari. Open Alfred (or Spotlight), type
   `bhw` and press Return.
5. The first time, macOS asks whether BHW may control Chrome (or Safari). Click
   **OK**. If you clicked Don't Allow, switch it on in System Settings > Privacy &
   Security > Automation > BHW, then run `bhw` again.

BHW uses the browser you were in last, so it works from Chrome or Safari when both are
open. It shows a short message when it can't read a page: no browser window, a
page that isn't a web page (a new tab, for example), or no permission.

### iPad: the "Add to Bass Hub" Shortcut

Build it in the Shortcuts app on the iPad:

1. Open **Shortcuts**, tap **+** to make a new shortcut, and name it
   **Add to Bass Hub**.
2. Tap the shortcut's name at the top, then **Details** (or the ⓘ button). Turn on
   **Show in Share Sheet**. Under **Share Sheet Types**, keep only **Safari web
   pages** and **URLs**.
3. Add these actions, in order:
   1. **Get URLs from** *Shortcut Input*.
   2. **URL Encode** the *URLs* (action "URL Encode", set to Encode).
   3. **Text**: type `bass-hub://add?url=` and then tap the *URL Encoded Text* variable after it.
   4. **Open URLs** with the *Text*.
4. Tap **Done**.
5. In Safari, open a product page, tap **Share**, pick **Add to Bass Hub**. Bass
   Hub opens with the form filled in. iPadOS may ask once whether to open Bass Hub: tap **Open**.

An iCloud link to install this shortcut will go here.

## iPad app

The same interface runs natively on iPad, sharing the database code, the
scraper and every screen with the Mac app.

<p>
  <img src="doc/ipad-dashboard-dark.png" alt="Bass Hub on iPad, dark theme" width="49%">
  <img src="doc/ipad-dashboard-light.png" alt="Bass Hub on iPad, light theme" width="49%">
</p>

### Installing on your iPad

Requires a Mac with Xcode.

```bash
npm install
npm run build:ios   # builds the web bundle and syncs it into the Xcode project
npx cap open ios    # opens the project in Xcode
```

1. Connect the iPad, unlock it and tap **Trust** if asked.
2. In Xcode, choose the iPad as the run destination and press **⌘R**. The
   project uses automatic signing; to sign with your own Apple ID, change
   `DEVELOPMENT_TEAM` in `ios/App/App.xcodeproj/project.pbxproj` (or pick your
   team under *Signing & Capabilities*).
3. First run only, on the iPad:
   - turn on **Settings → Privacy & Security → Developer Mode** if iPadOS asks,
     and let it restart;
   - trust your profile under **Settings → General → VPN & Device Management**.

With a free Apple developer account the app stops opening after **7 days**;
with a paid Apple Developer Program account, after **a year**.
Plug in and press ⌘R again to renew it; your data is kept.

`npm run assets:ios` regenerates the app icon and launch image from
`src/assets/logo.png`.

### Moving data between Mac and iPad

There's no sync: each device has its own database, and you move it as a single
file.

1. **Mac → iPad:** on the Mac, **Settings → Export .db File** and save it
   somewhere the iPad can reach (iCloud Drive, AirDrop). On the iPad,
   **Settings → Snapshots → Choose Snapshot** and confirm.
2. **iPad → Mac:** **Share Snapshot** on the iPad, then **Restore from File** on
   the Mac.

Importing **replaces** everything on the receiving device, including the
Knowledge Base; it doesn't merge. Ask AI chats are the exception: they're merged,
so both devices' chats are kept. Treat the Mac as the main copy, since that's
where the Knowledge Base is built.
Both apps keep their last five automatic backups next to the database.

The design notes and decisions behind the iPad port are in
[`docs/ipad-port.md`](docs/ipad-port.md).

## How it's built

- **React** UI shared by both apps, styled with plain CSS and theme tokens
  (`src/index.css`); Manrope and IBM Plex Mono are bundled, so no fonts load
  from the network.
- **SQLite** behind one platform-neutral core (`src/core/`): `better-sqlite3`
  on the Mac, a small Swift plugin on the iPad.
- **Electron Forge + Vite** for the Mac app; **Capacitor** for the iPad.
- Weather from **Open-Meteo**, tides from **NOAA CO-OPS**, maps from the
  **Google Maps Embed API**.
- AI through **OpenRouter** or **Anthropic**; YouTube captions through
  **yt-dlp**.

```
bass-hub/
├── src/
│   ├── App.jsx          # app shell: navigation, theme
│   ├── components/      # screens and widgets (shared by both apps)
│   ├── core/            # database, backend API, Smart Add scraper (shared)
│   │   ├── ai/          # OpenRouter and Anthropic clients
│   │   ├── ask/         # Ask AI: prompts, lookups, saved chats
│   │   └── kb/          # Knowledge Base: tables, extraction, writing
│   ├── shared/          # API types, platform detection
│   ├── main/            # Mac-only: better-sqlite3 adapter, Knowledge Base import
│   ├── ios/             # iPad entry point and native plugin bindings
│   ├── main.js          # Electron main process
│   ├── preload.ts       # Electron preload bridge
│   └── index.css        # all styles and theme tokens
├── ios/                 # Capacitor Xcode project (Swift plugins live here)
├── scripts/             # iPad icon and launch image generator
├── docs/                # iPad port notes, Knowledge Base plan
└── doc/                 # README screenshots
```

The design and decisions behind the Knowledge Base and Ask AI are in
[`docs/knowledge-base-plan.md`](docs/knowledge-base-plan.md).

Contributor notes (architecture, conventions, how to add a feature on both
platforms) are in [`CLAUDE.md`](CLAUDE.md) and [`AGENTS.md`](AGENTS.md).

## License

MIT
