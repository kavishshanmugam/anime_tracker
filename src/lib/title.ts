/**
 * Name shown to the user: the English title when there is one, otherwise the romaji title.
 * (`anime.title` stays the romaji title internally — it's the key for saved sources/progress.)
 */
export function displayTitle(a: { title: string; title_en?: string | null } | null | undefined): string {
  if (!a) return ''
  return a.title_en?.trim() || a.title
}

/**
 * A movie / TV title's original title when it is in another script (Tamil, Japanese, Hindi, ...), to show under the
 * English one: `lang` is TMDB's original language, for screen readers and font choice. Latin-script originals
 * (French, Spanish, ...) are left out: they would only repeat the name with accents. null = nothing to show.
 */
export function originalTitle(a: { title: string; title_jp?: string | null; original_language?: string | null; media_type?: string | null } | null | undefined): { text: string; lang?: string } | null {
  const o = a?.title_jp?.trim()
  if (!a || !o || o === a.title || (a.media_type !== 'movie' && a.media_type !== 'tv')) return null
  if (!/[^\u0000-ɏḀ-ỿ -⁯\s]/.test(o)) return null // only Latin letters, digits, punctuation
  return { text: o, lang: a.original_language ?? undefined }
}
