# Home Media — movies, TV shows and anime

A local-first desktop app for movies, TV shows and anime in one place: track what you watch, discover what is new (Tamil films included), and play from your own home server, on a PC or on a TV. It syncs airing schedules from AniList and never loses track of sequels.

> **Renamed from Senpai.** Home Media is the same app with a new name. Install it over Senpai — just run
> `Home Media Setup X.Y.Z.exe` with Senpai installed (do **not** uninstall Senpai first). The installer treats it as an
> update: Senpai disappears from Start and from Windows *Apps*, Home Media takes its place (in the same program folder).
> On its first start Home Media **copies** your data from `%APPDATA%\senpai` to `%APPDATA%\Home Media` — library,
> settings, backups and your saved sign-ins / API keys all come along. The old `%APPDATA%\senpai` folder is left
> untouched as a backup. Before deleting it, check that **Settings → About** shows `...\AppData\Roaming\Home Media` as
> your data folder (if it still shows `...\senpai`, the copy has not worked yet: keep it). If you already uninstalled Senpai, its uninstaller has
> removed `%APPDATA%\senpai`: import a JSON backup instead. Should you ever see both **Senpai** and **Home Media** in
> *Apps*, uninstalling Senpai is safe once Settings → About shows the Home Media folder. A taskbar pin to Senpai
> stops working after the update: unpin it and pin Home Media again.

## Features

- **Automatic status** — start playing a show (in either player) and it moves to Watching; watch (or tick off) the last episode and it becomes Completed with the dates filled in. Choosing a status yourself always wins
- **My List** — one list for movies, TV and anime (its own tab): see *My List* below. Adding a title with **+ My List** also downloads it to your home server
- **Tracking** (Anime → Tracking, formerly *My List*; shows anime until you pick another type) — a MyAnimeList-style table of everything you've watched, are watching or plan to watch (tabs per status with counts; score, +1 episode and Watch/Rewatch on every row; poster grid view optional), with notes and progress tracking
- **Movies and TV shows** — with your own free [TMDB](https://www.themoviedb.org) API key (**Settings → Accounts → TMDB**), My List, Browse and search (Ctrl K) also cover movies and TV shows; My List and Browse have an All / Anime / Movies / TV switch (Browse also a **Tamil** view — see *Tamil movies and TV*), and search results are labelled by type. A movie is one "Mark watched" (in the title page's ⋯ menu, or *Seen*) and tracks status, score, the watched date, notes and tags (a rewatch is started from My List → Watched); a TV show is one entry whose episodes are listed per season (S02E05) on its page — the calendar and "Continue watching" show the running episode number instead. Status, score, dates, notes, tags, stats, the calendar (next episodes, movie release dates) and Up Next work as for anime. Movie release dates and TV air dates are shown one day after the date TMDB lists (TMDB lists the origin country's date, without a time). They are tracked, and they play only from your own home server: a movie / TV row has a Watch button when its file is in your Jellyfin library (see *Home server*), otherwise it shows its type; they are never sent to the streaming sites. Not included: AniList / MyAnimeList sync for these titles (they stay local). An anime that TMDB also lists is not matched with its AniList entry automatically — add it from one side only. Without a key, anime works exactly as before and the movie / TV views, Home, the collection pages and search (Ctrl K) show a short setup prompt with a link to Settings → Accounts (TMDB is the first card there). *This product uses the TMDB API but is not endorsed or certified by TMDB.*
- **First start** — a short, skippable setup: your name, a TMDB key (Settings → Accounts), your home server (optional) and your anime list (MyAnimeList file or AniList username). Skipping or finishing it is remembered, so an empty library does not bring it back
- **MAL / AniList import** — One-time migration from MyAnimeList XML export or AniList username
- **Airing calendar** — Week and month views showing upcoming episodes for your shows (highlighted), plus the 20 most popular shows airing right now (can be switched off; asked ahead of the background sync, so they show even with a big library); says so when nothing is airing
- **Season watchdog** — Automatically detects sequels and spin-offs for shows you've watched
- **Recommendations** — For You + a Home row: learns from what you complete (no ratings needed; low scores and drops count against similar shows), combines AniList recommendations across your favourites with your genre/tag taste, explains each pick, and filters by genre, Sub/Dub, airing and hidden gems; shows already in your lists (matched by AniList or MAL id) are never recommended, and Home's discovery rows skip what you've finished or dropped
- **Seasonal browser** — Browse what's airing each season
- **Stats** — Episodes watched, hours, genre breakdown, score distribution, watch heatmap
- **Up Next** — Home lists every show you're watching whose next episode is out; airing shows you've caught up on move to *Caught Up* (with a countdown) and pop back the moment the next episode airs (a movie / TV show on a long break may sit under *Caught Up* until its next episode has a date)
- **Sub / Dub** — pick per show from the episode list (applies to every episode); works both for sites that list the dub as a separate show (found under English titles and AniList alternate names) and for sites with Sub/Dub server buttons on one episode page (Home Media clicks the right one); falls back to sub when an episode has no dub
- **English dub tracking** — dub status (complete / in progress / sub only) from the community MAL-Dubs list, DUB badges, Sub/Dub and airing filters, and a notification when a show's dub finishes
- **Subtitles** — in the streaming player English subtitle tracks are switched on automatically; change or turn off from the player's ⚙ menu. The home-server player has its own subtitle list (text subtitles of the file)
- **Profile** — Settings → Profile: your name and avatar (colour or picture, kept on this computer only), a quick stats summary, which page the app opens on, and which notifications you get (new episodes, sequels, dubs)
- **Navigation** — the top bar has six tabs: **Home · Movies · TV · Anime · My List · Server**, with search, notifications, Stats, Settings and your profile as icons beside them.
  - **Home** mixes everything: the hero, then continue watching (anime, movies and TV) and what arrived on your home server (with Play) right under it, new episodes, recommendations of every kind (AniList for anime, TMDB recommendations of the movies / shows you liked), the franchise tiles (one row), Top 10 movies and shows this week, new movies, Starring …, movies coming soon and a few category rows.
  - **Movies** and **TV**: a hero of what is trending, ready on your server, Top 10 this week (Movies: the franchise tiles under it), new releases (TV: new episodes this week), coming soon (movies, with *+ My List* = get it when it's out, and a **Coming soon** page of upcoming Tamil and English movies by month with All / Tamil / English chips), Tamil rows, popular, one genre at a time, and *Browse all* for the full filterable grid. Needs a TMDB key.
  - **Anime**: the anime home (Up Next, Caught Up, recommendations, what is airing) with **Tracking, Seasonal, Calendar, For You, Sequels and Browse** as sub-tabs under it. Every old address still works.
  - **My List**: what you are watching or want to — movies, TV and anime — in rows *Continue watching*, *Ready to watch*, *Downloading*, *Coming soon* and *Not on the server yet* (plus *On My List* while the server does not answer — those cards say *Server unavailable*, never "not on the server"), each card with its server state. Its **Watched** tab lists everything you have seen (see *Seen and Watched*).
  - **Server**: what is downloading, what is ready to watch, what you asked for, and disk space (see *Home server*). The tab shows a small badge with the number of downloads in progress.
- **The look** — a blend of the big streaming services in Home Media's own style: a full-bleed rotating hero on Home, Movies, TV and Anime (title, short synopsis, *Play* when the file is on your server, *+ My List*, *More info*), a frosted top bar that turns solid as you scroll, rounded posters that fade in over a shimmer (rows show placeholder posters while they load), and round paging arrows on every row. Posters lift on hover; after half a second (or 0.8 s of keyboard / TV focus) a bigger **pop-out card** opens above the row: backdrop, title, year · rating · runtime or seasons · genres, a short synopsis and *Play* (your home server for movies / TV when Jellyfin has it; the anime player for anime), *+ My List*, *✓ Seen* and *More info*. Movies and shows get their facts from TMDB, anime from AniList (year · score · episodes · genres); the picture is the title's backdrop (an anime's AniList banner), its poster when it has none. After 1.5 s the **trailer** plays in it, muted: for movies and shows YouTube's official trailer, else teaser, from TMDB's video list; for anime AniList's own trailer when it is on YouTube; no trailer, picture only (the 🔇 button turns the sound on; nothing is downloaded or kept). It closes when the pointer leaves, the focus moves on or on Escape; a pop-out opened by the pointer closes when the page scrolls, one opened by the keyboard / remote follows its poster. One at a time. TV mode: Enter on a card still opens the title page, Down reaches the pop-out's buttons, Left / Right move along them, Up goes back to the card. The trailer shows once YouTube's player starts; if YouTube can't be reached the backdrop stays. Trailers can be switched off in **Settings → Playback → Play trailer previews** (then the picture only); anime cards show the picture only. An **On server** mark sits on every poster whose file is on your home server (Jellyfin's movies and shows, Radarr's movies with a file), in every row.
  - **Franchise tiles** (a *Collections* row on Home and Movies that scrolls sideways): Marvel, Star Wars, Pixar, Disney, DC, Wizarding World, James Bond, Fast & Furious, Studio Ghibli, Rajinikanth, Vijay and the Lokesh Cinematic Universe. Each tile is a TMDB backdrop with the name in the app's own type (no official logos). The definitions live in one file, `src/lib/collections.ts` (TMDB companies, collections, keywords, actors and a few hand-checked title lists).
  - **Collection pages** (`/collection/<name>`, opened from a tile): a banner with how many movies and shows TMDB lists for it, then the titles with *+ My List* and the server mark, ordered by *Release order*, *Story order* (Marvel, Star Wars, Wizarding World, LCU) or *Newest*, and filtered to *All / Movies / Shows*. Collections, hand-checked lists and an actor's roles (Rajinikanth, Vijay: all their acting credits, without appearances as themselves, cameos and talk shows) come whole; the big studio lists (Marvel Studios, Pixar, Disney, DC, Ghibli) load 20 at a time as you scroll (or *Load more*), and leave out TMDB entries with fewer than 20 votes (10 for shows) — mostly featurettes and placeholders. Story order puts the titles it knows first and the rest after them in release order (it loads the whole list first).
  - **Top 10 this week**: *Top 10 movies* and *Top 10 shows* rows (TMDB's weekly trending) with big rank numbers beside the posters, on Home, Movies and TV.
  - **Category rows** on Home (Action & adventure, Comedy, Animation), and **Starring …**: the actor who is in most of the movies and shows you finished, with their films (needs two finished titles that share an actor).
- **Streaming-style UI** — horizontal shelves, episode thumbnails & titles (AniList), series pages with episode grids, player with Up Next list
- **In-app streaming (anime, from the streaming sites)** — Locked-down player with skip intro/outro (AniSkip), true video fullscreen (⛶ on the video), an on-video ⚙ menu for 0.5–3x speed and "Best available" quality that steps down only when it buffers, auto progress tracking and next-episode prompt
- **Self-healing sources** — Streaming sites are data-driven, health-checked, auto-failover between mirrors, and new domains are discovered automatically when one dies
- **Security gate** — Every streaming domain is vetted (malware DNS filters, domain age, redirects, parked/fake-site detection) before the player will load it
- **Player extras (streaming player only)** — "Video only" mode (V) that shows just the video, picture-in-picture (I), screenshots (C, saved to `Pictures\Home Media`), a sleep timer, a "still watching?" prompt after 3 autoplayed episodes, playback speed and source remembered per show, keyboard media keys (play/pause, next, previous) while Home Media is focused, and Filler / Recap markers on episodes of long shows (episode data from Jikan, the unofficial MyAnimeList API)
- **Tags, filters and bulk edit** — your own tags on any show (a custom list is a tag), My List filters for genre, format, year, score, studio, Sub/Dub, airing and tag, and select-many to set status, score or a tag or remove shows in one go
- **Discovery** — "Because you watched …" rows and "Surprise me" (a random pick from your watchlist, optionally short shows only) on Home, trailers, a Characters & Staff tab with voice actors, studio and staff pages, a countdown to the next episode, and a Dub filter on the calendar
- **Year in review and streaks** — Stats shows your current and longest watch streak and top studios; "Year in review" sums up a year (episodes, hours, top genres and studios, busiest day, most-binged show). Episode figures only count what you watched or marked in Home Media — imported lists have no per-episode history
- **Light theme** — Settings → Profile → Theme: Dark, Light or System, plus a choice of six accent colours. The player, banners and artwork stay dark
- **Update check** — Home Media checks GitHub for a newer release shortly after start-up and from Settings → About; *Get the update* opens the release page in your browser, where you download the installer and run it yourself
- **Logo** — a house with a play button, in the accent colour (`resources/logo.svg`; the app icon is `resources/icon.png`, made from it)
- **Command palette** — Ctrl+K to search and jump to any show, or run an action: go to a page, continue watching, Surprise me, sync accounts, export a backup
- **Data export/import** — Full JSON backup and restore

## Install

### Option A: Use the pre-built installer (recommended)

1. Copy **`Home Media Setup X.X.X.exe`** to the PC (from `release\` after a build, or wherever it was shared).
2. Double-click it.
3. Windows shows **"Windows protected your PC"** because the installer isn't code-signed — click **More info → Run anyway**.
4. Follow the prompts. Home Media appears in the **Start Menu**.

No Node.js or anything else is needed on that PC.

### Option B: Build the installer yourself

Requires **Node.js** v18+ ([nodejs.org](https://nodejs.org/), LTS recommended) and **Windows 10/11**.

1. Get the latest code: `git pull` (or download the repo).
2. Double-click **`INSTALL.bat`** — it installs dependencies, builds `release\Home Media Setup X.X.X.exe` (~3–5 min first time) and opens it.
3. Click through the installer.

No Developer Mode or admin rights needed (see `build/fix-cache.js`). The built `.exe` can be copied to any other PC.

Home Media installs to `%LOCALAPPDATA%\Programs\Home Media\` (per-user, no admin). Installed over Senpai, it keeps
Senpai's folder, `%LOCALAPPDATA%\Programs\Senpai\`.

### Updating to a new version

1. **Export a backup first** (Settings → Library & Data → Export JSON) — just in case.
2. Close Home Media.
3. Run the new `Home Media Setup X.X.X.exe`. It installs over the old version and **keeps your library, settings and sources**.

Going back to an older version is not supported once you have added movies or TV shows: older versions do not know
about them and would treat those rows as anime. A JSON backup does not carry your AniList / MyAnimeList sign-in, your
TMDB key or your home-server addresses and keys (they are encrypted for the PC they were saved on) — sign in and enter them again after importing on another PC. The id this install shows Jellyfin as its device is not carried either: every PC gets its own, and neither are the sources' approved sites and Safe Browsing key.
Importing a backup merges it into your library: the library is backed up first, each title in the file is matched to
the same title here (by its MyAnimeList, AniList or TMDB id) and updated, other titles are added, and your list
entries, watch history and schedules follow their title. Importing the same file twice does not double the watch history.

The library file is backed up when Home Media starts and before a sync or an import (`backups` in the app's data
folder: the 5 newest, plus one for each of the last 7 days; a copy that has not changed is not made again). If the
library file is ever empty or damaged at start, it is moved aside (`senpai.db.broken-…`) and the newest good backup is
opened instead — Home Media says so.

Home Media also tells you when there is a new version (Settings → About → Check now): **Get the update** opens the
release page on GitHub in your browser — download the installer there and run it. For the check to work, the GitHub
repository must be public and each version published as a normal release (not a draft or pre-release) tagged with the
version from `package.json` (e.g. `v0.2.0`). The installer is not code-signed, so Windows may warn about it.

## First-time setup

1. **Bring your list** — on first launch choose *Import from MyAnimeList* (XML export) or go to
   **Settings → Library & Data** and import from MAL, AniList (username) or a Home Media JSON backup.
   Or skip and add shows from Home / Browse as you go.
2. **Streaming sources** — **Settings → Sources**. 9anime, AnimeSuge and 4anime are built in and are checked by the
   security gate automatically on startup. Domains marked *awaiting approval* need you to click **Approve**
   (click the domain name to open it in your browser first). To add a site you trust, paste any link from it into
   **Add a site you trust**. See [Streaming Sources](#streaming-sources) for how this works.
3. **Playback preferences** — **Settings → Playback**: default Sub/Dub, subtitles (English/Off), autoplay next episode,
   auto-skip intro, and any paid services you subscribe to (episodes then open there instead).
4. **Sync with AniList / MyAnimeList (optional)** — **Settings → Accounts**. One-time, ~1 minute per service:
   - **AniList:** anilist.co → Settings → Developer → *Create New Client*. Redirect URL:
     `https://anilist.co/api/v2/oauth/pin`. Copy the **Client ID** into Home Media and click **Connect**.
   - **MyAnimeList:** myanimelist.net → Account Settings → API → *Create ID*. App type **other**, Redirect URL:
     `http://localhost:52713/senpai-mal-callback`. Copy the **Client ID** into Home Media and click **Connect**.
   - Sign-in happens on the official site in a pop-up. After that every status/progress/score/date change syncs
     automatically; **Sync whole library now** pushes everything once.
   - **Home Media → site is automatic.** Home Media's status, progress and dates replace what the site has (a show with no
     score or rewatch count in Home Media keeps the site's). Import your list into Home Media first and check it looks right
     before connecting.
   - **Site → Home Media happens only when you ask.** **Check for changes from AniList / MyAnimeList** reads your list on
     the site and shows what would change — nothing is written yet. **Apply** reads the list again, backs up the
     database (`backups` folder in the app's data folder; see *Updating* above) and then makes the changes. The rules:
     - Per show, the side that was changed most recently wins. Home Media's "last changed" time moves on *any* edit of
       the entry (notes and tags included), so an old show you re-tagged here counts as newer than the site.
     - An empty value never erases a filled one: a missing score, date or rewatch count is filled in from the other
       side, whichever is newer.
     - Progress only goes down when the site's change is clearly newer (more than 5 minutes); closer than that, the
       higher progress is kept and the preview says so.
     - The site is never sent *lower* progress and is never moved away from Completed by a pull, even when Home Media's
       copy is newer (a freshly imported old list is "newer" than everything): the site's higher progress /
       Completed is taken into Home Media instead, and the preview counts those shows separately. To roll progress back
       or un-complete a show on purpose, change it on the site.
     - A value pulled from one site keeps that site's own "last changed" time, so a later edit made on the other
       site still wins when you check that one.
     - Nothing is ever removed from your list because it is missing on the site. Shows that are only on the site
       are added (cover and details are fetched afterwards, as for an import); shows that are only in Home Media stay
       as they are.
     - Shows where Home Media is newer are sent to the site after **Apply** has updated your list — in the background,
       about a second per show; a message says how many were sent and how many failed (keep the Accounts tab open
       to see it). No other sync can start until that has finished.
     - Scores are whole numbers 1–10 in Home Media. An AniList account on a 100-point or decimal scale has its scores
       rounded on the way in, and gets the rounded value back when Home Media next sends that show.
     - AniList entries tell Home Media the show's MyAnimeList id, so a pull also fills in a missing AniList / MAL id on
       shows you already have (never replacing one that is set).
   - **Sync has not been tested against real AniList / MyAnimeList accounts yet** — neither sending nor checking for
     changes. Export a backup (**Settings → Library & Data**) before the first **Apply**, and read the preview.
5. **Watch something** — open a show and press **Start watching** / **Continue**. On the player, the **⚙** button
   (bottom-right of the video, appears when you move the mouse) has speed, quality, subtitles, Sub/Dub, autoplay and
   auto-skip; the **⛶** button next to it fullscreens the video. **Open in browser** opens the page that's playing in
   your normal browser. If an episode can't be found automatically, use **Source → Paste a link** (an episode link,
   or just the site's address — Home Media looks the episode up there) or pick the show on the
   site's search page once — Home Media remembers it for later episodes.

### Troubleshooting

| Problem | Fix |
|---|---|
| "Couldn't find this episode" | Settings → Sources: approve a pending domain or add a site you trust; or **Paste a link** in the player |
| Domain shows *unreachable* | The site is down or blocked by your network/ISP — it's retried hourly; try another source |
| Video won't start | Click play inside the video — sites usually need one click before playback starts |
| A site shows a "Just a moment…" check | Complete it in the player once; it's the site's bot protection |
| Episode list looks short for dub | Only episodes that are actually dubbed/aired are shown. On sites with Sub/Dub buttons on one page the count can't be read in advance: an episode without a dub plays the sub with a notice |

## Home server (optional)

If you run a media server at home, Home Media can show what is on it, what is downloading, and ask it for new titles.
Set it up in **Settings → Home server**. Nothing is contacted until you save an address there, and without it Home Media
works exactly as before.

| Piece | What it does | Usual address |
|---|---|---|
| **Sonarr** | Keeps the list of TV shows and anime you want and gets the episodes | `http://<server>:8989` |
| **Radarr** | The same for movies | `http://<server>:7878` |
| **Download app** (e.g. qBittorrent) and **Prowlarr** | Do the actual downloading and searching. Set up on the server, inside Sonarr / Radarr — Home Media never talks to them and has no say in where they search | — |
| **Jellyfin** | Plays the files | `http://<server>:8096` |

How the pieces connect:

```
Home Media ──► AniList / TMDB                      information about titles
Home Media ──► Sonarr / Radarr ──► download app ──► files ──► Jellyfin
           requests, status                               playback, inside Home Media
```

**Connecting** — for each of Sonarr, Radarr and Jellyfin enter the address and an API key, then **Save and test**:

- Sonarr and Radarr: *Settings → General → API Key*.
- Jellyfin: *Dashboard → API Keys → New API Key*.
- For Sonarr and Radarr, then pick where requested titles go: a root folder (Sonarr: one for TV, one for anime) and
  a quality profile. Both lists come from the server.

Keys are stored encrypted on this PC, are sent only to the address you saved (as a request header, never in a link),
and are not part of a JSON backup. Only home-network addresses are accepted (`192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`,
`localhost`, a plain name such as `nas`, or a `.local` name) unless you tick *This server is outside my home network*,
and an outside address must be `https://`. If you change the address, the key has to be pasted again.
Home Media judges the address as written: a name is not looked up first (so `nas` is trusted to be on your network), and
if Windows is set to use a proxy, requests go through it like any other app's.

**What you get**

- On a title's page, a **Home server** line: not on the server / on the server, how many episodes are downloaded,
  whether Sonarr / Radarr is monitoring it, and the progress of anything downloading. Downloaded episodes are
  marked on the episode cards. **Get** adds the title to Sonarr / Radarr and starts a search, after showing
  you the folder, the quality, the room left on the server and — for a series — the seasons to get.
  **Get more seasons** and **Remove from server** are on the same line once the title is there (see *Disk space*).
- In **My List**, a small badge on titles that are on the server (*On server*, *On server 5/12*, *Downloading 40%*,
  *Requested*; *Server unavailable* when Sonarr / Radarr did not answer — then no *Get* button). *Downloading* counts only what is still on its way; a download that failed or could not be imported
  shows as *needs attention* (details on the Server tab).
- The **Server** tab (one banner with *Retry* and *Settings* when Sonarr or Radarr can't be reached): *Downloading* (the current queue of both services, refreshed every 15 seconds while the window
  is visible), *Ready to watch* (what was downloaded in the last two weeks, with Play, Open and Remove; *Clear list*
  hides them without deleting anything), *Coming when released*, *Picked for you* (with *Not interested*), *Asked for*
  (requests not ready yet) and *Disk space*. Remove uses the same check as the title page.

**Get it, then watch it** — after **Get**, the title page follows the request live (every 15 seconds while the
window is visible): *Searching for a copy…* → *Downloading 42% · 12 min left* with a progress bar → **Ready to watch**
with a **Play** button (the home-server player, at your next episode). When nothing is found it says so plainly: *Not
released yet* (it downloads by itself when it is out) or *No copy found yet — it'll download automatically when one
appears*. Every movie is added to Radarr with minimum availability *released*, so it is never grabbed as a cinema
recording.

**Upcoming list and notifications** — a movie that is not out yet has **Get it when it's out** (on its page and under
the cards of the *Coming soon* rows on Home and Movies): Radarr watches for it and downloads it on release. Whenever
something you asked for (Get, Get it when it's out, Picked for you) has been downloaded, Windows shows a
notification — *Interstellar is on your home server — ready to watch*; clicking it opens the title. Home Media checks
every five minutes while it is open, and once at start for what arrived while it was closed; what you were told about
is remembered, so nothing is announced twice. Turn it off in **Settings → Home server → Notifications**.

**My List** — one list for movies, TV and anime: what you are Watching or Plan to Watch (the same statuses as Anime →
Tracking, so the anime tracking works as before). **+ My List** / **✓ My List** is on every title page, on every card
(hover, or focus with the keyboard / TV mode) and on the banner. With the home server set up, **adding also downloads it**:

- a **movie** goes to Radarr straight away (minimum availability *released*); one that is not out yet downloads on
  release and you get the *ready to watch* notification;
- a **TV show or anime** goes to Sonarr (anime as an anime series, in the anime folder) with nothing monitored; then
  only the **next 2 episodes you have not watched** are monitored and searched for, from where you are (an anime at
  E40 → E41 and E42);
- **rolling downloads**: as you watch — in Home Media (the player, *mark watched*, +1) or on the TV through Jellyfin
  (its *played* flags) — the next ones follow, so 2 unwatched episodes are always downloaded ahead, across seasons.
  It stops at the last aired episode and picks up new ones when they air (checked every 5 minutes while Home Media is
  open, and at start). Specials never count. It only moves forward: lowering your progress, or an episode deleted
  from the server, does not fetch earlier episodes again (a **Rewatch** starts from the first episode). An anime stops
  at its entry's own last episode (the next season is its own entry), and an anime that ani.zip cannot place in the
  TheTVDB series is not rolled at all (nothing is guessed). Watched episodes are deleted only by *Remove watched titles automatically* (see *Disk space*; still off by default);
- **removing** from My List stops further downloads and asks: keep what is downloaded, or delete it from the server
  (with the usual confirmations). If the server cannot be reached the stop is retried until it goes through.

**Seen and Watched** — **✓ Seen** is on every card (beside *+ My List*; hover, or focus in TV mode) and on every title
page: one click marks the title watched. It is the tracker's own *Completed* (every episode, finished today, your rating
untouched — Anime → Tracking's Completed list is the same data). A title on My List leaves it, and its downloads stop
quietly (what is on the server is kept). The toast's **Undo** puts back exactly what was there; ✓ Seen on a seen title
takes the mark off the same way.

- Seen titles (and anything Completed) **leave the suggestion rows**: Home (banner, Top 10 — which then shows the next
  ones —, Recommended, New movies, Coming soon, genre rows, *Starring …*), the Movies / TV / Anime tabs, For You,
  *Because you watched*, the Coming soon page; automatic picks never pick a title in your library.
- They **stay** on franchise pages, search (Ctrl K) and Browse, studio / staff pages and the Server tab, with a **✓ Seen** mark
  (the poster dimmed).
- **My List → Watched**: everything seen — movies, TV and anime — the last finished first, with *All / Anime / Movies /
  TV* chips and counts. **↻ Rewatch** (or **+ My List** on a seen title) puts it back on My List as Watching from the start (one more rewatch counted) and,
  like any add to My List, asks the home server for it again: a movie whose file is gone is switched on in Radarr again
  and searched for; a series gets its first 2 episodes. **Undo seen** takes the mark off (back to what it was before it
  was marked; a title that was only marked seen leaves the library; one completed some other way goes back to Plan to
  Watch without asking the server — it shows on My List as *Not on the server yet* with *Get it*). **Play** when the
  file is on your server.

Safeguards for an existing library: titles already in your library are **never sent by themselves** — My List shows
them under *Not on the server yet* with a **Get it** button. Only an add or one status change made by hand asks the
server; bulk edits, imports and AniList / MyAnimeList sync never request anything, and removing a title stops only
what My List itself asked for (a series or movie you had on the server before is left alone). Without a home server,
adding only lists the title, with a one-line hint.

**Automatic picks** (off unless you switch it on: **Settings → Home server → Automatic picks**) — Home Media asks Radarr
for new and upcoming **Tamil and English** movies you are likely to enjoy. It is free and works on this PC only: it
looks at the movies and shows you rated highly or finished, asks TMDB what fans of those also like (plus TMDB's new,
upcoming and Tamil lists), keeps movies out in the last 120 days or due in the next 180 that are rated at least
6.5 by at least 50 people (both adjustable), and ranks them by how many of your favourites point to them, your genres,
your share of Tamil titles and the rating. Safeguards: at most 3 a week (adjustable, up to 10), runs at most once a
day, never asks again for a movie you removed, said *Not interested* to, already asked for or already have. Picks show
on the Server tab as **Picked for you**; *Not interested* removes the movie from Radarr and it is never picked again.
- Jellyfin: titles that are in its libraries play inside Home Media — see *Watching your own files* below.

**How titles are matched** — nothing is matched by name. Movies are found by their TMDB id. TV shows by their TheTVDB
id, which TMDB provides. Anime by the TheTVDB id from ani.zip (the service the episode lists already come from).
AniList lists every season of an anime as its own entry while Sonarr has one series with seasons, so:

- requesting an anime adds the series to Sonarr with **only that entry's season** ticked (you can tick more); when
  Home Media cannot tell which season the entry is, nothing is ticked and you pick;
- a series of which only some seasons were asked for counts those seasons' episodes (the tooltip says which);
- an anime's page counts that entry's own episodes. My List counts the entry's TheTVDB season, which is the same
  thing when the entry is one whole season; an entry that is part of a season or spans several shows the season's
  or the whole series' count there (the badge's tooltip says which);
- My List's badges for titles not matched yet fill in a few at a time while My List is open, so a big list
  takes a while the first time;
- an anime **movie** is looked up on TMDB once (same title, year at most one apart, exactly one match) and then goes
  to Radarr as that movie; when TMDB has no single match it shows *Not matched* and cannot be requested;
- an anime without a TheTVDB mapping shows *Not matched* and cannot be requested from Home Media yet;
  when ani.zip or TMDB cannot be asked, the line says so instead and it is tried again;
- for TV shows, episode ticks rely on TMDB and TheTVDB numbering a show's seasons the same way, which is usual but not guaranteed.

### Tamil movies and TV

- **Browse → Tamil** (needs the TMDB key): *New Tamil releases* (in Indian cinemas or online in the last 60 days),
  *Coming soon in cinemas* (the next 6 months), *Popular Tamil movies* and *Popular Tamil TV* — TMDB titles whose
  original language is Tamil. Searching there (or with Ctrl K) finds titles typed in English or in Tamil script.
- A Tamil film's release date is its **release in India** (cinema, else digital), not an earlier premiere abroad:
  that is the date the calendar, *Coming soon* and the "out" notification use (one day later, as for all movies).
- Movies and TV shows show their English title only (no second line in Tamil script); Tamil text in descriptions
  is drawn with Windows' Nirmala UI font.
- **Requests**: Settings → Home server → Radarr has an optional **Folder for Tamil movies**, Sonarr a **Folder for
  Tamil TV**. A title whose original language is Tamil goes there (otherwise, or when none is picked, to the normal
  folder); the confirmation shows the folder. Point a Jellyfin library ("Tamil", type Movies) at that folder.
  In Radarr / Sonarr the quality profile's **language** must allow Tamil — *Original* or *Any* — or Tamil releases
  are rejected (Radarr: Settings → Profiles → the profile → Language; Sonarr 4: a custom format, or leave it at Any).
- Titles saved before this version learn their original language the next time their page is opened.

### Disk space

How big the files are — quality profile, size limits — is set in Sonarr / Radarr, not in Home Media. What Home Media does:

- **Free space.** Settings → Home server lists each folder with the room left on its disk, and *Get* shows it
  for the folder the title would go to. Under 20 GB or under 10 % it is shown as a warning; when the server does
  not say, it reads *space unknown*. It never stops a request.
- **Seasons.** *Get* for a series lists its seasons with checkboxes. A TV show starts with every regular season
  ticked (specials not); an anime entry with its own season only. Only ticked seasons are watched for and searched.
  *Also get new episodes as they air, including future seasons* appears for titles still coming out (ticked for a
  TV show, not ticked for an anime entry): on means every season that starts later is downloaded too; off means
  only the ticked seasons (episodes still to come in a ticked season arrive either way). Nothing downloads by
  itself other than what you ticked and, with that box on, new episodes. Choosing seasons needs **Sonarr v4 or
  newer**: with Sonarr 3 the confirmation says so and the whole series is added, as before.
- **Get more seasons** — for a series already on the server: tick the seasons to add; Sonarr starts watching for
  them and searches each. If the series was switched off in Sonarr, it is switched on with only the seasons you
  ticked — the others are switched off, and the confirmation says so.
- **Remove from server** — on the title's page. It asks the server what is there and shows the number of files and
  their size before anything happens; the delete button is never the preselected one. A movie is deleted in Radarr
  with its file. A TV show: one season (its files are deleted and Sonarr stops watching for it) or the whole show.
  An anime entry: its own season; the whole series is a separate choice that names the other entries of your list
  whose files would go too; a season that other entries of your list share is marked the same way. If a download
  of the title is in progress the dialog says so (it would be imported again). It cannot be undone. Your list,
  progress and history are never touched.
- **Remove watched titles automatically** — Settings → Home server → Disk space. **Off by default.** Switching it
  on shows what would be removed and asks you to confirm; the **first run is 24 hours later**. From then on, about
  once a day while Home Media is open (never more often than every 24 hours), it deletes from the server:
  - a **movie** whose entry is Completed, with its progress at watched, and whose last watch is at least N days old
    (default 14);
  - a **season** your progress has passed (Watching or Completed) and of which every episode has a watch in Home Media,
    the newest at least N days old.

  Your **progress** decides, not only the history: a title you are **rewatching**, or marked unwatched again, or
  that is one episode short, is kept. It never removes: a title that is not in your list or is not Watching /
  Completed; a title you scored 8 or higher (unless you untick that); anything with a download in the queue, or
  anything at all while the queue cannot be read in full; the **latest season of a TV show** that is not finished
  or cancelled; an **anime entry that has not finished airing** or whose season is not known; a **season several
  entries of your list share**, unless every one of them qualifies (and none is scored 8 or higher) and together
  they are exactly the season on the server; any season Home Media and the server count differently; a whole series at
  once; and never more than **5 things per run**. If a server does not answer, nothing is removed that time. Just
  before each delete the server is asked again, and if the title there is no longer the one that was judged,
  nothing is deleted.

  The switch holds for the Sonarr / Radarr addresses it was switched on for: change, add or remove one and it is
  **paused** — nothing is removed until you switch it on again. After a backup file is restored nothing is removed
  for 24 hours. **You are told what was removed**: a message and an entry under the bell when a run removed
  something, and every removal is listed under the switch (also a season that could only be switched off, its
  files left). *Would remove now* shows what the next run would take — also while the switch is off. These
  settings are not part of a backup file: restoring a backup never switches removing on.

Not tried against a real Sonarr / Radarr: the requests follow their published API (v3) and source, and the name of
the per-season search command (`SeasonSearch`) follows Sonarr's naming convention.

### Watching your own files

Once Jellyfin is connected, pick **Watch as** under Settings → Home server → Jellyfin (an API key belongs to no
Jellyfin user, and Jellyfin keeps resume positions per user; with exactly one user it is picked for you). From then on:

- A movie, TV show or anime that is in your Jellyfin library gets a **Watch** button — on its page, in My List, on
  the Up Next cards and in Ctrl+K — and plays in Home Media's own player from your server.
- A movie or TV show that is **not** on your server has no Watch button, as before. They are never sent to the
  streaming sites.
- An anime that is not on your server plays from the streaming sites as before. One that is on your server plays
  your file; its page has a small *Play from sites instead* link.
- Home Media resumes where you stopped (its own saved position first, otherwise Jellyfin's), moves a title you had not
  started to Watching once it plays, marks the episode watched at 85 % like the other player (progress, status,
  the "finished" prompt), and tells Jellyfin too: the position is
  saved to the chosen Jellyfin user and the episode is marked as played there.
- Player: play / pause, seek bar with the buffered part, volume, speed, full screen, previous / next episode,
  *Mark watched*, text subtitles, audio track. Keys: Space, ← → (10 s), ↑ ↓ (volume), F, M.
- **Audio language and subtitles** (Settings → Playback → *Movies and TV from your home server*): a movie / TV show
  starts in its **original language** when the file has that track (a Tamil film in Tamil even when the file's first
  track is Hindi or English; another track than the file's first means the server sends a new stream, sound
  converted), or *as the file says*. Subtitles: **English when the audio isn't English** (default; with English audio
  only a *forced* signs-only English track is shown), *Always English*, *Tamil when available* (else English for
  non-English audio) or *Off*. Full subtitles are preferred over forced ones and plain ones over SDH. A language you
  pick in the player is kept for the rest of that title. Language tags `ta` / `tam`, `en` / `eng` etc. are read
  alike; an untagged audio track counts as the original language; an untagged track you pick is kept by its position.
  Anime keeps the file's own choice, as before. **Tamil movies and shows** always start with the Tamil track when
  there is one (whatever the audio setting) and English subtitles when the file has them, otherwise none (never
  another language's; *Off* in Settings keeps them off). A pick in the player still wins for that title; after picking
  the audio by hand, subtitles follow the normal setting for that audio.

**How the file is found** — by id, never by name. A movie by its TMDB id. A TV show by its TheTVDB id (or TMDB id),
then the episode by season and episode number. An anime by the TheTVDB id from ani.zip, then the episode through
ani.zip's episode mapping; an episode without a mapping is *not matched* rather than guessed. For this to work the
Jellyfin library needs its usual metadata (TMDB / TheTVDB ids on the items), which Sonarr / Radarr naming gives it.

**What plays directly, what is converted**

- Directly (the file as it is, seeking is instant): MP4 / M4V / MOV / MKV with H.264 (8-bit), VP9 or AV1 video and
  AAC, MP3, Opus or FLAC audio; WebM with VP8, VP9 or AV1 video and Opus or Vorbis audio (a WebM with any other
  audio is converted).
- **HEVC / H.265 (x265)** — also directly, in MP4 / MKV, **when this PC can play it**: Home Media asks the player once
  whether it decodes HEVC (Main profile), 10-bit HEVC (Main 10), and HEVC at 4K, and tells Jellyfin only that:
  an HEVC file of another profile, or larger than what was checked (1080p, or 2160p), is converted. That depends
  on this PC's graphics hardware (the player has no software HEVC decoder), not on the server. Settings → Home
  server → Jellyfin shows the result: *This PC plays: H.264, VP9, AV1, HEVC (H.265), HEVC 10-bit, HEVC 4K*.
- **Sound the player cannot play** — AC3 / E-AC3 / DTS / TrueHD, or an audio track other than the default — with
  a picture it can: Jellyfin sends the picture as it is and converts only the sound (to stereo AAC). That is light
  work even for an old server. The player says so in a small line.
- **A picture the player cannot play** — HEVC on a PC without HEVC, 10-bit H.264 (common for older anime), MPEG-2,
  VC-1 … — is converted by Jellyfin to H.264 while you watch. That is heavy: a slow server cannot keep up and the
  video stutters. The player says *This file is being converted on your server — it may stutter on a slow machine*
  with the reason, and **Open in Jellyfin** is there as always. If your PC does not play HEVC, prefer H.264 (x264)
  releases: a quality profile / custom format in Sonarr / Radarr can require them.
- Converting needs transcoding to be allowed for the user in Jellyfin. If a file that should play directly does
  not, Home Media asks for a converted stream by itself — once; for an HEVC file that means a real conversion to H.264.
  The same happens when a stream with the picture passed through (only the sound converted) does not play.
- If Jellyfin can offer neither, the player says *This file needs a format this player can't handle* and offers
  **Open in Jellyfin** (its web player in your browser).

**Known limits**

- In a converted stream, moving to another position restarts the stream from there (a short wait each time; held
  arrow keys add up and restart it once); the buffered part is only what is ahead of the current position.
- Subtitles: text subtitles only (SRT, ASS — shown as plain text, without ASS styling). Picture-based subtitles
  (PGS, VobSub) cannot be shown; burning them in is not supported yet.
- Whether a show is "on the server" is decided per series in lists; whether one episode's file exists is only known
  when you open it. If it is missing, an anime episode plays from the streaming sites instead (a short note says
  so) and a movie / TV episode takes you back to its page.
- If ani.zip cannot be reached, an anime episode is not played from the server (the player says it could not look
  the anime up — try again in a moment): where an episode sits in the series is never guessed.
- For TV shows the episode is looked up by the season / episode number TMDB gives it, in a Jellyfin library that
  usually follows TheTVDB's numbering. A show the two number differently (other season splits, specials, DVD
  order) can show an episode as not on the server, or open a different one. Anime **movies** are not matched yet.
- Jellyfin 10.9 or newer is needed. Jellyfin's dashboard shows the playback under the API key's name rather than
  the user's; the resume position and played mark still go to the chosen user.
- The same movie twice in Jellyfin: the first one listed is played, unless only another copy plays without
  converting. No intro skipping,
  autoplay countdown, sleep timer or remembered speed in this player yet (those belong to the streaming player).

This has been built against the Sonarr / Radarr API documentation and Jellyfin's server source, and tested with
simulated servers only — **not yet against real ones**. That includes playback itself: the player has not been run
against a real Jellyfin.

## Uninstall

Uninstall from **Windows Settings > Apps > Home Media** like any other program.
This removes the app only: your data in `%APPDATA%\Home Media\` (and the old `%APPDATA%\senpai\` copy, if there is
one) stays, so a reinstall picks your library up again. Delete those folders yourself to remove everything.
Screenshots in `Pictures\Home Media` are not removed.

## Data

Your database is stored at `%APPDATA%\Home Media\` (file `senpai.db`, the name from before the rename) and is
automatically backed up on every launch when it changed (the last 5, plus one a day for a week).
Export anytime from **Settings → Library & Data** as JSON (or MAL XML).

## Importing from MyAnimeList

1. Go to [myanimelist.net](https://myanimelist.net) > Profile > Export (or [direct link](https://myanimelist.net/panel.php?go=export))
2. Download the export — a file named like `animelist_1234567890_-_1234567.xml.gz`
3. In Home Media, go to **Settings → Library & Data → MAL Import** and select that file. Both the `.xml.gz` as downloaded
   and an extracted `.xml` work (Windows may label the `.xml` as a "Microsoft Edge HTML Document" — that's the right file)
4. Check the summary (entries per status) and click **Import**. Status, progress, score, dates, episode count and
   rewatch count are imported; re-importing later keeps the covers/details already fetched
5. Home Media then fetches cover art and metadata from AniList in the background

## TV mode and watching on your TV

### TV mode (a PC connected to the TV)

For a PC on the TV, used from the sofa with a wireless keyboard or a remote that sends arrow keys, Enter, Back and
media keys. Switch it on in **Settings → Playback → TV**, or press **F9** anywhere (F9 again switches it off).

- Bigger text and cards (everything grows by a quarter), and a thick accent ring around whatever has the focus.
- **Arrow keys** move to the nearest item in that direction (left / right stay in the row), **Enter** opens it,
  **Back / Backspace / Escape** goes back (Backspace still deletes text in a text box). A new page puts the focus
  on its first item, not on the top bar.
- Home-server player: **← →** 10 s back / forward, **↑ ↓** volume, **Enter / Space** pause, Back closes it, media
  keys (play / pause, next / previous track = next / previous episode) work too. Arrow keys move between the
  player's buttons once one of them has the focus; past the last one they belong to the video again.
- **Start in TV mode** (same place) opens the app full screen in TV mode every time. For one start only, run it
  with `--tv` (e.g. a shortcut to `"Home Media.exe" --tv`); that does not change the saved setting.

Not covered: game controllers, and coming back to the exact card you came from after Back (the page's first item
gets the focus).

### Jellyfin's own TV apps

With the home server set up, the TV can also play straight from Jellyfin, no PC needed: install the free
**Jellyfin** app on the TV or stick.

| TV / box | App |
|---|---|
| Android TV / Google TV (Sony, TCL, Philips, Chromecast with Google TV, Nvidia Shield) | **Jellyfin** from Google Play |
| Samsung (Tizen) | **Jellyfin** from the Samsung app store (recent models) |
| LG (webOS) | **Jellyfin** from the LG Content Store |
| Amazon Fire TV | **Jellyfin** from the Amazon Appstore |
| Apple TV | **Swiftfin** (free) or **Infuse** (free tier) from the App Store |

Server address: `http://home-server.local:8096`, or the laptop's number address (e.g. `http://192.168.1.50:8096`)
when the TV does not find `.local` names (many don't). Sign in with your Jellyfin user. Movies, TV, Anime and —
once added on the server — **Tamil** show up as their own libraries; titles requested from Home Media appear
there as soon as they are downloaded.

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| Ctrl+K | Command palette / search |
| Alt+1-5 | Jump to a tab in the top bar (Home, Movies, TV, Anime, Server) |
| Escape | Go back |
| F9 | TV mode on / off (see TV mode) |
| Space (Enter), ← →, ↑ ↓, F, M | Home-server player: play / pause, 10 s back / forward, volume, full screen, mute |
| S | Skip intro/outro (player) |
| N / P | Next / previous episode (player) |
| [ / ] | Slower / faster playback (player) |
| F | Fullscreen the video (player) |
| T | Theater mode — wide player, episodes underneath (player) |
| V | Video only — hide everything but the video (player) |
| I | Picture-in-picture (player) |
| C | Save a screenshot to `Pictures\Home Media` (player) |

"(player)" is the streaming player (anime from the sites). The home-server player has only the keys in its own row; skip intro / outro, the autoplay countdown, the sleep timer, theater / video-only mode, picture-in-picture, screenshots and per-show speed are not in it.

## Streaming Sources

Third-party streaming sites change domains constantly. Home Media treats them as data, not code.

**Source list (`electron/sources/providers.json`)** — each source defines its known domains, brand names,
search URL and scraping patterns. The app ships with this file built in and, every 6 hours, fetches the latest
copy from GitHub (`master` branch). When a site moves, edit that file and push — every install picks it up
without a rebuild. The URL can be changed in **Settings → Streaming Sources**.

**How a domain is chosen**
1. Domains are health-checked every 20 min; 3 failures in a row puts a domain in cooldown (5 min → 6 h back-off).
2. The healthiest vetted domain of the highest-priority source is tried first; on failure the next mirror, then the next source.
3. Show pages are cached per source as *paths* (`/category/one-piece`), so they keep working when the domain changes.
4. Both the romaji and English titles are searched; sub is preferred over dub.
5. If nothing matches automatically, the source's search page opens and the show is learned from your click.

**Domain discovery** (runs when a source has no healthy domain, daily, or via *Find new domains*):
redirects from old domains → the source's official domain-list pages (`hubs`) → the same brand on other TLDs
(`anitaku.to`, `anitaku.bz`, …). Every candidate goes through the security gate.

**Security gate** — a domain must pass before the player will load it:

| Check | Fails when |
|---|---|
| URL shape | not HTTPS, IP address, punycode look-alike, credentials in URL, `.zip`/`.mov` TLD |
| Site family | the domain's name isn't one of the source's brand names |
| DNS | doesn't resolve, or resolves to a private/loopback address (DNS rebinding) |
| Cloudflare 1.1.1.2 | flagged as malware/phishing |
| Quad9 | blocked by Quad9 threat intelligence |
| HTTPS probe | invalid TLS, off-site redirect (ad/malware redirect, hijacked domain), HTTP downgrade, parked/for-sale page, serves a file instead of a page |
| Fingerprint | search page doesn't look like the real site (clones, parked) |
| Google Safe Browsing | optional — add an API key in Settings |

Warnings (domain < 30 days old, bot challenge, unverifiable clone, risky TLD) put the domain on hold until you
click **Approve** in Settings. Unreachable domains (down, or blocked by your ISP/firewall) are retried hourly.
Tick *Require my approval for every discovered domain* to approve every new domain by hand.

**Player hardening** — the player runs in an isolated, sandboxed session: navigation off vetted domains,
popups, downloads and permission prompts (notifications, camera, location…) are blocked, known ad/malvertising
hosts are filtered, and plain-HTTP pages are refused. Links outside the player open in your normal browser.

**Built-in sources** — Gogoanime/Anitaku (currently all domains dead), 9anime (9anime.by), AnimeSuge (animesuge.ws, animesuge.lol) and 4anime (4anime.lol). These are unofficial mirrors of the original sites; untick any you don't want in Settings → Streaming Sources. Sites that put a bot check in front of everything are marked *browser-only*: Home Media never fetches them in the background — you pick the show once in the player and later episodes open directly.

**Adding a site you trust** — *Settings → Streaming Sources → Add a site you trust*: paste any link from the site.
Home Media runs the security gate first, then reads the homepage's search form / tries common search URLs, test-searches
a known title, detects gogo-style clones, and saves it as a source. In the player, *Source → Paste a link* does the
same for a specific episode page and plays it immediately.

**Manual source** — *Settings → Streaming Sources → Advanced: define a source manually*. "Gogo layout" works for
gogoanime clones; "Generic layout" finds the show by link titles and learns the episode URL pattern the first
time you pick an episode.

**Self-test** — `npm run test:sources` runs the security gate against live known-bad domains (Cloudflare and
Quad9 test domains) and exercises the engine against simulated mirrors. Add `-- --live` to run real discovery.

## Development

```
npm install
npm run dev
```
