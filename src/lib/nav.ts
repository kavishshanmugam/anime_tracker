// The main sections. Lives outside TopNav so the command palette can list them without importing the component that mounts it.
// Every section is a tab in the bar (order = Alt+1…5 in Layout). `also`: other pages that belong to the tab (it shows as active there).
export const NAV = [
  { to: '/', label: 'Home', desc: 'Continue watching, ready on your server, new and recommended — movies, TV and anime' },
  { to: '/movies', label: 'Movies', desc: 'Trending, new, coming soon, Tamil, genres — and what is on your server', also: ['/movies/coming-soon'] },
  { to: '/tv', label: 'TV', desc: 'Trending, new episodes, Tamil, genres — and what is on your server' },
  { to: '/anime', label: 'Anime', desc: 'Up next, Tracking, Seasonal, Calendar, For You, Sequels', also: ['/library', '/seasonal', '/calendar', '/for-you', '/coming-for-you', '/browse'] },
  { to: '/my-list', label: 'My List', desc: 'Movies, TV and anime you are watching or want to — adding one downloads it to your home server' },
  { to: '/server', label: 'Server', desc: 'Downloads, ready to watch, coming when released, disk space' },
]

/** The Anime tab's own tabs (the tracking pages). */
export const ANIME_TABS = [
  { to: '/anime', label: 'Home', desc: 'Up next, recommendations, what is airing' },
  // ponytail: renamed from "My List" (that is now the top-bar tab); same page, same statuses.
  { to: '/library', label: 'Tracking', desc: "Everything you've watched, are watching or plan to watch" },
  { to: '/seasonal', label: 'Seasonal', desc: "What's airing each season" },
  { to: '/calendar', label: 'Calendar', desc: 'Upcoming episodes for your shows' },
  { to: '/for-you', label: 'For You', desc: 'Recommendations from your library' },
  { to: '/coming-for-you', label: 'Sequels', desc: 'Sequels & spin-offs of shows you watched' },
  { to: '/browse', label: 'Browse', desc: 'Anime, movies and TV — filter by dub, airing, genre, year' },
]
/** Pages that show the Anime tabs. */
export const isAnimePage = (path: string) => ANIME_TABS.some(t => path === t.to)
