// Saving a frame of the playing video as a PNG. The image comes out of a third-party page,
// so everything here treats it as untrusted: the file name and folder are built in the main process.
import fs from 'fs'
import path from 'path'

const MAX_BYTES = 40 * 1024 * 1024 // ponytail: fixed cap — a 4K frame as PNG is well under this
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** "<show> - E<ep> - <mm.ss>.png", safe as a file name on Windows (and everywhere else). */
export function screenshotFileName(show: unknown, ep: unknown, seconds: unknown): string {
  const strip = (s: string) => s.replace(/^[. ]+|[. ]+$/g, '')
  // eslint-disable-next-line no-control-regex
  const clean = strip(strip(String(show ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ')).slice(0, 80))
  const e = Math.max(0, Math.floor(Number(ep) || 0))
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  return `${clean || 'Home Media'} - E${e} - ${String(Math.floor(s / 60)).padStart(2, '0')}.${String(s % 60).padStart(2, '0')}.png`
}

/** Decode a `data:image/png;base64,…` URL. Null unless it really is a PNG within the size cap. */
export function pngFromDataUrl(dataUrl: unknown): Buffer | null {
  const prefix = 'data:image/png;base64,'
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix) || dataUrl.length > MAX_BYTES * 1.4) return null
  const b64 = dataUrl.slice(prefix.length)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null
  const buf = Buffer.from(b64, 'base64')
  return buf.length <= MAX_BYTES && buf.subarray(0, 8).equals(PNG_MAGIC) ? buf : null
}

/** Write into `dir` (created if needed) without overwriting an existing file; returns the full path. */
export function savePng(dir: string, fileName: string, png: Buffer): string {
  fs.mkdirSync(dir, { recursive: true })
  const base = path.basename(fileName).replace(/\.png$/i, '')
  for (let i = 1; ; i++) {
    const file = path.join(dir, i === 1 ? `${base}.png` : `${base} (${i}).png`)
    try { fs.writeFileSync(file, png, { flag: 'wx' }); return file } catch (e: any) { if (e?.code !== 'EEXIST' || i >= 50) throw e }
  }
}

export interface Box { x: number; y: number; w: number; h: number }

/** Where the video sits in the webview's top document, as a capturePage rectangle.
 *  `video` is its box inside its own frame; `iframes` are the content boxes of the <iframe>s around it, innermost
 *  first, each in its parent's coordinates. The box is clipped to every frame on the way out and to the viewport.
 *  Null when the numbers are unusable or (almost) nothing of the video is visible.
 *  ponytail: plain offsets — a CSS-scaled or rotated iframe gives a wrong box; use DOMMatrix if a site does that. */
export function rectInTop(video: Box | null | undefined, iframes: Box[], viewport: { w: number; h: number }): { x: number; y: number; width: number; height: number } | null {
  const ok = (b: Box | null | undefined): b is Box => !!b && [b.x, b.y, b.w, b.h].every(n => typeof n === 'number' && Number.isFinite(n))
  if (!ok(video) || !iframes.every(ok)) return null
  let left = video.x, top = video.y, right = video.x + video.w, bottom = video.y + video.h
  for (const f of [...iframes, { x: 0, y: 0, w: viewport.w, h: viewport.h }]) {
    left = Math.max(left + f.x, f.x); top = Math.max(top + f.y, f.y)
    right = Math.min(right + f.x, f.x + f.w); bottom = Math.min(bottom + f.y, f.y + f.h)
  }
  const r = { x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) }
  return r.width >= 16 && r.height >= 16 ? r : null
}
