// Which audio track and subtitles the home-server player starts a movie / TV episode with (Settings → Playback).
// Pure: tested in scripts/test-play.ts.

/** An audio or text-subtitle track of the file, as play:open lists it (Jellyfin's MediaStreams). */
export interface MediaTrack { index: number; label: string; default: boolean; lang?: string | null; forced?: boolean; sdh?: boolean }

/** 'original' = the title's original language when the file has it, else the file's default; 'file' = the file's default. */
export type AudioPref = 'original' | 'file'
/** 'foreign' = English when the audio is not English (forced English signs-only subtitles when it is). */
export type SubsPref = 'off' | 'foreign' | 'english' | 'tamil'
export interface TrackPrefs { audio: AudioPref; subs: SubsPref }
export const TRACK_PREFS_KEY = 'home_player_prefs'
export const DEFAULT_TRACK_PREFS: TrackPrefs = { audio: 'original', subs: 'foreign' }

/** Saved text (app_state) → prefs; anything unreadable → the defaults. */
export function parseTrackPrefs(raw: string | null | undefined): TrackPrefs {
  let p: any = null
  try { p = raw ? JSON.parse(raw) : null } catch { /* defaults */ }
  return {
    audio: p?.audio === 'file' ? 'file' : 'original',
    subs: ['off', 'foreign', 'english', 'tamil'].includes(p?.subs) ? p.subs : 'foreign',
  }
}

// ISO 639-2 (what Jellyfin / MKV files mostly use: 'eng', 'tam') and English names → ISO 639-1 (what TMDB uses: 'en', 'ta').
const CODES: Record<string, string> = {
  eng: 'en', english: 'en', tam: 'ta', tamil: 'ta', jpn: 'ja', japanese: 'ja', hin: 'hi', hindi: 'hi', tel: 'te', telugu: 'te',
  mal: 'ml', malayalam: 'ml', kan: 'kn', kannada: 'kn', kor: 'ko', korean: 'ko', zho: 'zh', chi: 'zh', chinese: 'zh', cmn: 'zh', mandarin: 'zh',
  yue: 'cn', cantonese: 'cn', // TMDB writes Cantonese as 'cn'
  fra: 'fr', fre: 'fr', french: 'fr', deu: 'de', ger: 'de', german: 'de', spa: 'es', spanish: 'es', ita: 'it', italian: 'it',
  por: 'pt', portuguese: 'pt', rus: 'ru', russian: 'ru', ara: 'ar', arabic: 'ar', tha: 'th', thai: 'th', ind: 'id', ben: 'bn', mar: 'mr', urd: 'ur',
}
/** A language tag as a two-letter code: 'eng' / 'en' / 'en-US' / 'English' → 'en'. Missing / 'und' → null; unknown codes stay as they are. */
export function langCode(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim().toLowerCase().split(/[-_]/)[0]
  if (!t || t === 'und' || t === 'unknown' || t === 'mul' || t === 'zxx') return null
  return CODES[t] ?? t
}

/** Track tags that count as `lang`: Cantonese films often carry their sound tagged as Chinese ('chi' / 'zho'). */
const SAME: Record<string, string[]> = { cn: ['cn', 'zh'] }
const isLang = (tag: unknown, lang: string) => { const c = langCode(tag); return !!c && (SAME[lang] ?? [lang]).includes(c) }

/** The best subtitle track in `lang`: full subtitles before forced (signs-only) ones, then not SDH, then the file's default, then the first. */
function bestSub(subs: MediaTrack[], lang: string, forced = false): MediaTrack | null {
  const rank = (s: MediaTrack) => (!!s.forced !== forced ? 4 : 0) + (s.sdh ? 2 : 0) + (s.default ? 0 : 1)
  const all = subs.filter(s => isLang(s.lang, lang) && (forced ? s.forced : true))
  return all.sort((a, b) => rank(a) - rank(b))[0] ?? null
}
/** A manual pick of an untagged track is kept by its position: '#3' = track index 3. */
const byIndex = (v: string | null | undefined) => v?.startsWith('#') ? Number(v.slice(1)) : null

/**
 * The tracks to start with. `titleLang`: the title's original language (TMDB, 'ta' = Tamil). `manual`: what the user
 * picked by hand earlier for this title (a language, or 'off' for subtitles) — it wins over the settings for the rest
 * of the title. Returns `audio`: the audio track to switch to, or null to keep the one the stream has (`current`);
 * `subtitle`: the text subtitle track to show, or null for none.
 */
export function chooseTracks(
  t: { audio: MediaTrack[]; subtitles: MediaTrack[]; current: number | null },
  titleLang: string | null | undefined, prefs: TrackPrefs, manual: { audio?: string | null; sub?: string | null } = {},
): { audio: number | null; subtitle: number | null } {
  const lang = langCode(titleLang) // '' / junk / missing: unknown
  // Tamil titles (owner's rule): Tamil audio whenever the file has it, whatever the audio setting; English subtitles
  // when there are some, else none. Only a pick by hand for the title overrides it.
  const tamil = lang === 'ta'
  // Audio: a track picked by hand (by language, or by position when untagged), else the original language (when
  // wanted, always for Tamil, and the file has it), else the stream's own.
  const wantAudio = manual.audio ?? (prefs.audio === 'original' || tamil ? lang : null)
  const at = byIndex(wantAudio)
  const matches = at != null ? t.audio.filter(a => a.index === at) : wantAudio ? t.audio.filter(a => isLang(a.lang, wantAudio)) : []
  const pick = matches.find(a => a.index === t.current) ?? matches.find(a => a.default) ?? matches[0] ?? null
  const audio = pick && pick.index !== t.current ? pick.index : null
  const playing = t.audio.find(a => a.index === (audio ?? t.current)) ?? t.audio.find(a => a.default) ?? t.audio[0]
  // What is heard: the track's tag; a file with untagged audio counts as the title's original language.
  const heard = langCode(playing?.lang) ?? lang

  if (manual.sub === 'off') return { audio, subtitle: null }
  const subAt = byIndex(manual.sub)
  if (subAt != null) return { audio, subtitle: t.subtitles.some(s => s.index === subAt) ? subAt : null }
  if (manual.sub) return { audio, subtitle: bestSub(t.subtitles, manual.sub)?.index ?? null }
  const english = bestSub(t.subtitles, 'en')
  // Subtitles switched off in Settings stay off; otherwise English or none, never another language's, no notice.
  // A Tamil title whose audio was picked by hand follows the normal rules below for that audio.
  if (tamil && !manual.audio) return { audio, subtitle: prefs.subs === 'off' ? null : english?.index ?? null }
  switch (prefs.subs) {
    case 'off': return { audio, subtitle: null }
    case 'english': return { audio, subtitle: english?.index ?? null }
    case 'tamil': return { audio, subtitle: (bestSub(t.subtitles, 'ta') ?? (heard !== 'en' ? english : null))?.index ?? null }
    default: // 'foreign'
      if (heard === 'en') return { audio, subtitle: bestSub(t.subtitles, 'en', true)?.index ?? null } // only the forced (signs / foreign lines) track
      if (!heard) return { audio, subtitle: t.subtitles.find(s => s.default)?.index ?? null } // nothing known: as the file says
      return { audio, subtitle: english?.index ?? null }
  }
}
