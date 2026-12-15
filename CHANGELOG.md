# Changelog

Version numbers are `MAJOR.MINOR.PATCH`:

- **MAJOR** — a major update that is the working, deployed standard. Stays at 0 until the app is deployed and
  working for real.
- **MINOR** — a noteworthy update that is not yet the deployed standard.
- **PATCH** — everything else: fixes, interface changes, wording, comments. Goes up with every push of such changes.

Each version has a git tag `vX.Y.Z`. Newest first.

## 0.11.1 — 2026-12-16
A full review of the app — what it looks like, how it talks to your server, and how it keeps your library safe —
and fixes for what it found.

**Your library is safer**
- Backups are checked before they're kept (last 5, plus one a day for a week). A damaged library file is set aside
  and the newest good backup opened, with a message — instead of starting empty.
- Saves are written fully to disk before they replace the old file, gathered into one save a second, and retried
  if Windows (antivirus, indexing) briefly locks the file — the old file is never overwritten half-way.
- Restoring a backup matches titles properly (it used to be able to attach your history to the wrong title), takes
  a backup first, and shows the error if the file is wrong.
- The app's screens can no longer read or write any file on the PC, or change account / key settings, directly;
  sites get no permissions; the trailer frame is sandboxed. Opening the app twice no longer runs a second copy.

**Home server**
- Removing a title from My List no longer cancels a request you made with *Get* (shows you had before stay).
- Deleting a season of a show you're working through stops it downloading again.
- *Rewatch* gets the first episodes again even when Jellyfin has them marked played; rolling downloads only move
  forward, and anime stops at the end of the season on your list.
- When Sonarr / Radarr don't answer, titles say *Server unavailable* (never "not on the server", no *Get*), and the
  Server tab shows one banner with *Retry*.
- Automatic picks carry on past a film the server refuses; *Not interested* only hides a pick once it's removed;
  Tamil films show the Tamil folder; "ready to watch" notifications don't repeat old downloads.

**Looks and flow**
- Title pages: **▶ Play** / **▶ Resume S01E05** is the main button when it's on your server; *Mark watched* moved
  into ⋯; one set of buttons instead of five. Movies track status, score, watched date, notes and tags.
- Home: *Continue watching* and *Ready on your server* come first; franchises are one scrolling row. Shows on a long
  break stay in *Continue watching*.
- Top 10 numbers no longer run into titles. Setup is name → TMDB key → home server → anime import, and isn't shown
  again once skipped. Pages without a TMDB key say what to do.
- TV mode: Up / Down go to the row directly above / below (the banner's buttons included); the pop-out shows focus;
  focus returns after search.
- Settings: TMDB key first, step numbers fixed, old streaming services removed. Calendar loads and says when empty.
  Consistent words (*Get*, *Seen*), readable dates, no Google Fonts request, sentence-case buttons.

## 0.11.0 — 2026-12-15
Mark what you've seen, and Netflix-style previews.

- **✓ Seen** on every card and title page (and in the pop-out). Seen titles leave Home, Top 10, the Movies / TV /
  Anime rows, recommendations, Coming soon and automatic picks (rows refill with the next ones). Collection pages,
  search and the Server page keep them, with a ✓ Seen mark. **Undo** puts back exactly what was there, and never
  starts a download. Seen on a My List title stops its downloads (files kept).
- **My List → Watched**: everything you've seen, newest first, All / Movies / TV / Anime. **Rewatch** puts it back on
  My List from the start and, if the file is gone, has your home server get it again; **Undo seen** too.
- **Pop-out cards**: point at a poster for half a second (or rest on it with the remote) and a bigger card opens with
  the backdrop, year · rating · length · genres, a short synopsis, Play, + My List, ✓ Seen and More info. After 1.5 s
  the trailer plays in it, muted (YouTube — streamed, nothing downloaded; 🔇 for sound; Tamil films get their own-
  language trailer where TMDB has one; anime from AniList). Turn off in Settings → Playback → Play trailer previews.

Not yet verified: a trailer actually playing (YouTube was blocked where this was tested — the backdrop shows instead).

## 0.10.0 — 2026-12-15
A new look: the best of the big streaming services, in Home Media's own style.

- **Franchise tiles** under the Home banner (and on Movies): Marvel, Star Wars, Pixar, Disney, DC, Wizarding World,
  James Bond, Fast & Furious, Studio Ghibli, Rajinikanth, Vijay and the Lokesh Cinematic Universe. Each opens a
  collection page with everything in it — release order, story order (Marvel, Star Wars, Wizarding World, LCU) or
  newest; movies or shows — with + My List and server status on every title. Big studios load more as you scroll.
- **Top 10 movies / shows this week** with big numbers, a full-width banner, cards that grow when you point at them
  (or select them with the remote), **On server** badges on posters, genre rows and a "Starring …" row for the actor
  you watch most.
- Glass top bar that turns solid as you scroll; posters fade in instead of showing blank boxes.
- New movies and Coming soon on Home / Movies now show Tamil and English films only.
- Play on a poster appears only when Jellyfin can actually play it; badges update when a download finishes.

## 0.9.0 — 2026-12-15
**My List**: add it, and your home server gets it.

- New **My List** tab (Home · Movies · TV · Anime · My List · Server), and **+ My List** on every title and card.
  My List is what you're watching or plan to watch — movies, TV and anime together — with rows for continue
  watching, ready to watch, downloading, coming soon and not on the server yet. (The anime tracker's own list is now
  Anime → Tracking.)
- **Adding downloads it:** a movie straight away (or on release, with a notification); a TV show or anime gets its
  next 2 unwatched episodes, and as you watch — in Home Media or Jellyfin's TV app — the next ones follow, always 2
  ahead, across seasons. Anime goes to the server too; anime movies go to Radarr when they can be matched on TMDB.
- **Removing** stops further downloads and asks whether to keep or delete what's already there. Removing many at
  once stops downloads only (files kept). Marking something Completed stops it quietly.
- Upgrading starts nothing: titles already in your library show "Not on the server · Get it".
- **Coming soon** page (Movies → Coming soon): upcoming Tamil and English movies by month, All / Tamil / English.

Not yet verified on the real server: rolling episodes from Jellyfin's played state, TV-mode use of + My List.

## 0.8.0 — 2026-12-14
A Netflix-style layout, and the home server does more by itself.

- New top bar: **Home · Movies · TV · Anime · Server**. Home mixes everything (continue watching, new on your server,
  recommendations, new and coming-soon movies). Anime holds the tracking pages (My List, Seasonal, Calendar, For You,
  Sequels, Browse). Old links still work.
- **Server** page: what's downloading (with time left), what's ready to watch (Play), what's coming when released,
  automatic picks, your requests, and disk space. A badge on Server shows how many are downloading.
- **Get it, then watch it:** after Get this, the title page shows Searching → Downloading % and time left → Ready ▶ Play.
- **Coming soon:** "Get it when it's out" on movies not out yet — Radarr downloads each on release.
- **Notifications:** a Windows notification when something you asked for is ready to watch (also catches up on what
  arrived while the app was closed). Can be turned off in Settings → Home server.
- **Automatic picks** (off until you turn it on, Settings → Home server): new Tamil and English movies matched to what
  you like and watch, requested automatically — at most 3 a week by default, with a minimum rating. "Not interested"
  removes one and it is never picked again.
- New logo: a house with a play button.
- Updates no longer download and run an installer by themselves: "Update available" opens the release page. An
  unused background connection was removed. (Both are the kind of behaviour antivirus programs like Kaspersky flag.)

Not yet verified on the real server: notifications, automatic picks, the full Get this → Play flow.

## 0.7.0 — 2026-12-11
Senpai is now **Home Media**: movies, TV shows and anime in one app, with Tamil movies and a TV mode.

- New name everywhere: window, installer (`Home Media Setup 0.7.0.exe`), shortcuts, Windows app list.
- Your library, settings, saved keys and backups carry over. Install Home Media over Senpai (don't uninstall Senpai
  first). On first start it copies everything from the old Senpai folder into its own `Home Media` folder; the old
  folder is kept as a backup and uninstalling no longer deletes any data. The copy is checked before it is used; if
  it can't be made, the app says so and keeps using the old folder. Settings → About shows which folder is in use.
  Re-pin it to the taskbar if you had Senpai pinned.
- Tamil: Browse → Tamil (new releases, coming soon, popular movies and TV, by Indian release dates); optional Tamil
  folders for requests to the home server (Radarr / Sonarr), so Tamil films get their own Jellyfin library.
- Playback (home server): Tamil films always start with Tamil audio, with English subtitles when the file has them
  (none otherwise, and none if subtitles are Off). Other titles: audio and subtitle preferences in Settings →
  Playback. A track you pick by hand is remembered for that title.
- Movies and TV show only their English title.
- TV mode for a computer on a TV: bigger text, arrow keys / remote to move, Enter to open, Back to go back, player
  keys and media keys. Settings → Playback, F9 to switch, or start with `--tv`.
- README: watching on your TV with Jellyfin's TV apps.

Not yet verified: the real upgrade over an installed Senpai, a real TV remote, playback against a real Jellyfin.

## 0.6.0 — 2026-12-07
Disk space on the home server, and smoother playback of your own files.

- Free space of the server's folders in Settings → Home server and in the "Get this" confirmation, with a warning
  when it is low.
- Season choice when requesting a TV show or anime: only the ticked seasons are fetched; "Also get new episodes as
  they air" is optional. "Get more seasons" for a show already on the server. (Sonarr version 3 adds the whole
  series and says so.)
- "Remove from server" on a title's page: a movie, one season, or the whole show, after a confirmation that states
  what is deleted. Nothing is preselected. The list, progress and history are never touched.
- Automatic clean-up, off by default: removes a watched movie or a fully watched season after a set number of days,
  judged by your progress (a title being rewatched or marked unwatched is kept); keeps titles scored 8 or higher;
  at most 5 removals per run and one run per day. Switching it on shows what would go and asks first, and the first
  run is 24 hours later. It pauses when a server address changes and waits a day after a backup is restored. Senpai
  tells you what was removed; a preview and a log are in Settings.
- HEVC (x265) files play directly when this PC can decode them. When only the sound is in an unsupported format,
  only the sound is converted. The player says when the server has to convert the picture.
- Version numbers and this changelog.

Not yet verified against a real Sonarr, Radarr or Jellyfin.

## 0.5.1 — 2026-12-07
- The connection overview in Settings → Home server fits without scrolling.
- A title that cannot be matched says why instead of "not on your home server".
- The player's Next button is hidden when the next episode has not aired.
- README: formats that play without conversion.

## 0.5.0 — 2026-12-07
Watching your own files.

- Movies, TV and anime that are in your Jellyfin library play inside the app: resume, subtitles, audio track, speed,
  next / previous episode. Progress is kept in the app and in Jellyfin.
- Watch buttons for movies and TV when the file exists; anime with a local file plays that file, with "Play from
  sites instead".
- "Watch as" user choice in Settings → Home server.
- The API key never reaches the app's screens.

## 0.4.0 — 2026-12-07
Home server connection.

- Settings → Home server: Sonarr, Radarr and Jellyfin addresses and keys, connection test, folder and quality
  choice, and an overview of how the pieces connect.
- Per-title status (on the server, downloading, how many episodes) on title pages and in My List.
- "Get this" sends a title to Sonarr or Radarr after a confirmation.
- Downloads page.
- Keys are stored encrypted, tied to the address they were saved for, and left out of backups.

## 0.3.0 — 2026-12-07
Movies and TV shows.

- Search, browse and track movies and TV shows beside anime, with your own free TMDB key (Settings → Accounts).
- All / Anime / Movies / TV switch in My List and Browse; TV shows listed per season.
- Movies and TV are never sent to the anime streaming sources.

## 0.2.0 — 2026-12-07
- Player, library, discovery, stats and sync improvements built as one batch.
- Light and dark themes, and a choice of accent colour.

## 0.1.0
- First version: anime tracking with AniList data, streaming sources, calendar, stats, MyAnimeList / AniList import.

Note: installers built before 0.6.0 were all labelled 0.1.0 whatever they contained.
