# Home Media (formerly Senpai) — project instructions

## Testing: do not contact streaming sites unless asked

- During development and testing, **do not retrieve episodes from the streaming sites** (9anime, AnimeSuge, 4anime,
  gogo and any other source site) and do not load their pages in the player.
- **Ask first** before any test that would access those sites. Only do it when the user specifically asks for
  episode playback / source routing to be tested.
- Default focus for testing is the app itself: screens, layout, flows, database behaviour.
- For UI test runs, launch the app with `SENPAI_NO_SOURCE_CHECKS=1` (skips the background source health checks) and
  disable every source provider in the test profile, so nothing reaches those sites.
- Metadata services the app relies on (AniList, ani.zip) are fine to use.
- Always test in an isolated `userData` profile, never the user's real library.
- TMDB (movie / TV metadata) is fine to use too. Never contact the user's Sonarr / Radarr / Jellyfin from tests
  unless asked: server features are tested with stubbed replies.

## Versions and changelog

- `package.json` version is `MAJOR.MINOR.PATCH`. MAJOR: a major update that is the working, deployed standard — it
  stays 0 until the user says the app is deployed and working. MINOR: a noteworthy update not yet the deployed
  standard. PATCH: everything else (fixes, interface changes, wording, comments), bumped with every push.
- Every version gets a dated entry in `CHANGELOG.md` (newest first, plain language) and a git tag `vX.Y.Z`.
- Bump with `npm version X.Y.Z --no-git-tag-version` so `package-lock.json` follows; rebuild the installer after a
  bump so its file name carries the number.
