import { useCallback, useEffect, useState } from 'react'
import type { UpdateState } from '@/types'

/** App update status from the main process (electron/updater.ts), kept live while a check or download runs. */
export function useUpdate() {
  const [state, setState] = useState<UpdateState | null>(null)

  useEffect(() => {
    if (!window.api?.update) return
    window.api.update.state().then(setState).catch(() => {})
    return window.api.update.onState(setState)
  }, [])

  const check = useCallback(async () => { const s = await window.api.update.check(); setState(s); return s }, [])
  const install = useCallback(async () => { const s = await window.api.update.install(); setState(s); return s }, [])

  return { state, available: !!state?.available, latest: state?.latest ?? null, check, install }
}
