/**
 * Name shown to the user: the English title when there is one, otherwise the romaji title.
 * (`anime.title` stays the romaji title internally — it's the key for saved sources/progress.)
 */
export function displayTitle(a: { title: string; title_en?: string | null } | null | undefined): string {
  if (!a) return ''
  return a.title_en?.trim() || a.title
}

/**
 * The small line under the title on the title page: anime only (romaji when the English title is shown, and the
 * Japanese title). Movies and TV (Tamil included) show their English title alone: '' = no line.
 */
export function secondaryTitle(a: { title: string; title_en?: string | null; title_jp?: string | null; media_type?: string | null }): string {
  if (a.media_type === 'movie' || a.media_type === 'tv') return ''
  return [displayTitle(a) !== a.title ? a.title : null, a.title_jp].filter(Boolean).join(' · ')
}
