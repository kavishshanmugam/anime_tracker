import { Link } from 'react-router-dom'
import type { TmdbFail } from '@/types'

/** Shown where movies / TV shows would be when TMDB could not be asked: no key yet (the usual case), a rejected key, or no connection. */
export default function TmdbSetup({ problem, className = '' }: { problem?: TmdbFail | null; className?: string }) {
  const settings = <Link to="/settings?tab=accounts" className="text-accent hover:underline">Settings → Accounts</Link>
  return (
    <p className={`text-sm text-text-3 ${className}`}>
      {!problem || problem.reason === 'no-key' ? <>Movies and TV shows need a free TMDB API key. Set it up in {settings} (takes a minute).</>
        : problem.reason === 'bad-key' ? <>TMDB did not accept your API key. Paste it again in {settings}.</>
        : problem.message}
    </p>
  )
}
