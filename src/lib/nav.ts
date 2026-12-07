// The main sections. Lives outside TopNav so the command palette can list them without importing the component that mounts it.
// Every section is a tab in the bar (order = Alt+1…7 in Layout).
export const NAV = [
  { to: '/', label: 'Home', desc: 'Up next, recommendations, what is airing' },
  { to: '/library', label: 'My List', desc: "Everything you've watched, are watching or plan to watch" },
  { to: '/browse', label: 'Browse', desc: 'Anime, movies and TV — filter by dub, airing, genre, year' },
  { to: '/seasonal', label: 'Seasonal', desc: "What's airing each season" },
  { to: '/calendar', label: 'Calendar', desc: 'Upcoming episodes for your shows' },
  { to: '/for-you', label: 'For You', desc: 'Recommendations from your library' },
  { to: '/coming-for-you', label: 'Sequels', desc: 'Sequels & spin-offs of shows you watched' },
]
