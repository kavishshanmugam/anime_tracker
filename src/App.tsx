import { BrowserRouter, HashRouter, Routes, Route, Navigate } from 'react-router-dom'
import FinishedModal from '@/components/FinishedModal'
import { useEffect, useState } from 'react'
import { ToastProvider } from '@/hooks/useToast'
import { LibraryProvider, useLibrary } from '@/hooks/useLibrary'
import { useTvNav } from '@/hooks/useTvNav'

/** TV mode's keys (F9, arrows, Enter, Back): needs the router and the toasts. */
function TvKeys() { useTvNav(); return null }

// ponytail: lazy-load page components, add eager imports if startup matters
import { lazy, Suspense } from 'react'

const Home = lazy(() => import('@/pages/Home'))
const AnimeHome = lazy(() => import('@/pages/AnimeHome'))
const MediaHome = lazy(() => import('@/pages/MediaHome'))
const Server = lazy(() => import('@/pages/Server'))
const MyList = lazy(() => import('@/pages/MyList'))
const Collection = lazy(() => import('@/pages/Collection'))
const ComingSoon = lazy(() => import('@/pages/ComingSoon'))
const Library = lazy(() => import('@/pages/Library'))
const ComingForYou = lazy(() => import('@/pages/ComingForYou'))
const Calendar = lazy(() => import('@/pages/Calendar'))
const ForYou = lazy(() => import('@/pages/ForYou'))
const Stats = lazy(() => import('@/pages/Stats'))
const Wrapped = lazy(() => import('@/pages/Wrapped'))
const AnimeDetail = lazy(() => import('@/pages/AnimeDetail'))
const Onboarding = lazy(() => import('@/pages/Onboarding'))
const Seasonal = lazy(() => import('@/pages/Seasonal'))
const BrowseAll = lazy(() => import('@/pages/BrowseAll'))
const Works = lazy(() => import('@/pages/Works'))
const Settings = lazy(() => import('@/pages/Settings'))
const Watch = lazy(() => import('@/pages/Watch'))
const Play = lazy(() => import('@/pages/Play'))
const Layout = lazy(() => import('@/components/Layout'))

/** `hero`: shown under the floating nav of a hero page, so it stays dark like the hero that replaces it. */
function LoadingFallback({ hero }: { hero?: boolean }) {
  return <div data-theme={hero ? 'dark' : undefined} className="flex items-center justify-center h-screen bg-bg-0">
    <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
  </div>
}

const ONBOARDED = 'onboarding_done'

function AppRoutes() {
  const { entries, loading: libLoading } = useLibrary()
  // Onboarding is shown once: finishing or skipping it is remembered (app_state), so an empty library does not bring it back.
  const [skipped, setSkipped] = useState<boolean | null>(null)
  useEffect(() => { (window.api?.db.getAppState(ONBOARDED) ?? Promise.resolve(null)).then(v => setSkipped(v === '1'), () => setSkipped(false)) }, [])

  if (libLoading || skipped === null) return <LoadingFallback />
  const needsOnboarding = entries.length === 0 && !skipped

  const skipOnboarding = () => { setSkipped(true); window.api?.db.setAppState(ONBOARDED, '1').catch(() => {}) }

  return (
    <Routes>
      <Route path="/onboarding" element={
        <Suspense fallback={<LoadingFallback />}><Onboarding onSkip={skipOnboarding} /></Suspense>
      } />
      <Route path="/watch/:id/:ep" element={
        <Suspense fallback={<LoadingFallback />}><Watch /></Suspense>
      } />
      <Route path="/play/:id/:ep?" element={
        <Suspense fallback={<LoadingFallback />}><Play /></Suspense>
      } />
      <Route element={
        <Suspense fallback={<LoadingFallback />}><Layout /></Suspense>
      }>
        <Route path="/" element={
          needsOnboarding ? <Navigate to="/onboarding" replace /> :
          <Suspense fallback={<LoadingFallback hero />}><Home /></Suspense>
        } />
        <Route path="/anime" element={<Suspense fallback={<LoadingFallback hero />}><AnimeHome /></Suspense>} />
        <Route path="/movies" element={<Suspense fallback={<LoadingFallback hero />}><MediaHome key="movie" type="movie" /></Suspense>} />
        <Route path="/tv" element={<Suspense fallback={<LoadingFallback hero />}><MediaHome key="tv" type="tv" /></Suspense>} />
        <Route path="/collection/:slug" element={<Suspense fallback={<LoadingFallback hero />}><Collection /></Suspense>} />
        <Route path="/my-list" element={<Suspense fallback={<LoadingFallback />}><MyList /></Suspense>} />
        <Route path="/movies/coming-soon" element={<Suspense fallback={<LoadingFallback />}><ComingSoon /></Suspense>} />
        <Route path="/server" element={<Suspense fallback={<LoadingFallback />}><Server /></Suspense>} />
        <Route path="/library" element={<Suspense fallback={<LoadingFallback />}><Library /></Suspense>} />
        <Route path="/coming-for-you" element={<Suspense fallback={<LoadingFallback />}><ComingForYou /></Suspense>} />
        <Route path="/calendar" element={<Suspense fallback={<LoadingFallback />}><Calendar /></Suspense>} />
        <Route path="/for-you" element={<Suspense fallback={<LoadingFallback />}><ForYou /></Suspense>} />
        <Route path="/stats" element={<Suspense fallback={<LoadingFallback />}><Stats /></Suspense>} />
        <Route path="/wrapped/:year?" element={<Suspense fallback={<LoadingFallback />}><Wrapped /></Suspense>} />
        <Route path="/seasonal" element={<Suspense fallback={<LoadingFallback />}><Seasonal /></Suspense>} />
        <Route path="/browse" element={<Suspense fallback={<LoadingFallback />}><BrowseAll /></Suspense>} />
        <Route path="/anime/:id" element={<Suspense fallback={<LoadingFallback hero />}><AnimeDetail /></Suspense>} />
        <Route path="/studio/:id" element={<Suspense fallback={<LoadingFallback />}><Works kind="studio" /></Suspense>} />
        <Route path="/staff/:id" element={<Suspense fallback={<LoadingFallback />}><Works kind="staff" /></Suspense>} />
        <Route path="/settings" element={<Suspense fallback={<LoadingFallback />}><Settings /></Suspense>} />
        <Route path="/downloads" element={<Navigate to="/server" replace />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

// Built app is loaded from file:// where the path is the on-disk location of index.html,
// so BrowserRouter matches no route (blank window). Use hash routing there.
const Router = window.location.protocol === 'file:' ? HashRouter : BrowserRouter

export default function App() {
  return (
    <Router>
      <ToastProvider>
        <LibraryProvider>
          <AppRoutes />
          <TvKeys />
          <FinishedModal />
        </LibraryProvider>
      </ToastProvider>
    </Router>
  )
}
