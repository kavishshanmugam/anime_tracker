# Senpai — project instructions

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
