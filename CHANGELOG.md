# Changelog

Version numbers are `MAJOR.MINOR.PATCH`:

- **MAJOR** — a major update that is the working, deployed standard. Stays at 0 until the app is deployed and
  working for real.
- **MINOR** — a noteworthy update that is not yet the deployed standard.
- **PATCH** — everything else: fixes, interface changes, wording, comments. Goes up with every push of such changes.

Each version has a git tag `vX.Y.Z`. Newest first.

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
