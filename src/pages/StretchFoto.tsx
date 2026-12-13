import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import ToolShell from '../components/ToolShell'
import Dropzone from '../components/Dropzone'
import { Button, Chips, ErrorText, FileBar, Panel, Slider, baseName, canvasToBlob } from '../components/ui'
import { deliver } from '../lib/handoff'

type Format = 'image/jpeg' | 'image/png' | 'image/webp'
type RatioId = 'asli' | '1:1' | '4:3' | '3:4' | '16:9' | '9:16' | '4:5' | '3:2' | '2:3'
type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const MIN_DIM = 16
const MAX_DIM = 8000

const ratios: { value: RatioId; label: string; r: number | null }[] = [
  { value: 'asli', label: 'Asli', r: null },
  { value: '1:1', label: '1:1', r: 1 },
  { value: '4:3', label: '4:3', r: 4 / 3 },
  { value: '3:4', label: '3:4', r: 3 / 4 },
  { value: '16:9', label: '16:9', r: 16 / 9 },
  { value: '9:16', label: '9:16', r: 9 / 16 },
  { value: '4:5', label: '4:5', r: 4 / 5 },
  { value: '3:2', label: '3:2', r: 3 / 2 },
  { value: '2:3', label: '2:3', r: 2 / 3 },
]

const handlePos: Record<Handle, string> = {
  nw: 'left-0 top-0 cursor-nwse-resize',
  n: 'left-1/2 top-0 cursor-ns-resize',
  ne: 'left-full top-0 cursor-nesw-resize',
  e: 'left-full top-1/2 cursor-ew-resize',
  se: 'left-full top-full cursor-nwse-resize',
  s: 'left-1/2 top-full cursor-ns-resize',
  sw: 'left-0 top-full cursor-nesw-resize',
  w: 'left-0 top-1/2 cursor-ew-resize',
}

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), b)

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a))
  let y = Math.abs(Math.round(b))
  while (y) {
    const t = y
    y = x % y
    x = t
  }
  return x || 1
}

function formatRatioLabel(w: number, h: number): string {
  const actual = w / h
  for (const item of ratios) {
    if (item.r && Math.abs(actual - item.r) < 0.015) return item.label
  }
  const g = gcd(w, h)
  const rw = Math.round(w / g)
  const rh = Math.round(h / g)
  if (rw <= 21 && rh <= 21) return `${rw}:${rh}`
  return `${actual.toFixed(2)}:1`
}

type DragState = {
  handle: Handle
  startX: number
  startY: number
  startW: number
  startH: number
  scaleAtStart: number
}

export default function StretchFoto() {
  const [file, setFile] = useState<File | null>(null)
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  const [outW, setOutW] = useState(1)
  const [outH, setOutH] = useState(1)
  const [wDraft, setWDraft] = useState<string | null>(null)
  const [hDraft, setHDraft] = useState<string | null>(null)
  const [format, setFormat] = useState<Format>('image/jpeg')
  const [showGrid, setShowGrid] = useState(false)
  const [compareOriginal, setCompareOriginal] = useState(false)
  const [draggingHandle, setDraggingHandle] = useState<Handle | null>(null)
  const [lockedScale, setLockedScale] = useState<number | null>(null)
  const [stageBox, setStageBox] = useState({ w: 520, h: 380 })
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  const stageRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)

  useEffect(() => {
    const src = img?.src
    return () => {
      if (src) URL.revokeObjectURL(src)
    }
  }, [img])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect && rect.width > 0 && rect.height > 0) {
        setStageBox({ w: rect.width, h: rect.height })
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [file])

  function handleFiles(files: File[]) {
    const f = files[0]
    if (!f) return
    setError('')
    const url = URL.createObjectURL(f)
    const image = new Image()
    image.onload = () => {
      setImg(image)
      setFile(f)
      setOutW(image.naturalWidth)
      setOutH(image.naturalHeight)
      setFormat(f.type === 'image/png' ? 'image/png' : f.type === 'image/webp' ? 'image/webp' : 'image/jpeg')
      setCompareOriginal(false)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      setError('File ini tidak bisa dibaca sebagai gambar.')
    }
    image.src = url
  }

  const nw = img?.naturalWidth ?? 1
  const nh = img?.naturalHeight ?? 1
  const shownW = compareOriginal ? nw : outW
  const shownH = compareOriginal ? nh : outH

  // Keep a small margin around the stretched preview so all 8 drag handles stay easy to grab.
  const pad = 48
  const availW = Math.max(120, stageBox.w - pad)
  const availH = Math.max(120, stageBox.h - pad)
  const fitScale = Math.min((availW * 0.88) / shownW, (availH * 0.88) / shownH)
  const activeScale =
    lockedScale !== null ? Math.min(lockedScale, availW / shownW, availH / shownH) : fitScale
  const dispW = Math.max(24, shownW * activeScale)
  const dispH = Math.max(24, shownH * activeScale)

  const pctX = Math.round((outW / nw) * 100)
  const pctY = Math.round((outH / nh) * 100)
  const ratioLabel = formatRatioLabel(shownW, shownH)

  const activePreset: RatioId | '' = (() => {
    if (outW === nw && outH === nh) return 'asli'
    const actual = outW / outH
    for (const item of ratios) {
      if (item.r && Math.abs(actual - item.r) < 0.015) return item.value
    }
    return ''
  })()

  function applyRatio(id: RatioId) {
    setCompareOriginal(false)
    if (id === 'asli') {
      setOutW(nw)
      setOutH(nh)
      return
    }
    const target = ratios.find((item) => item.value === id)?.r
    if (!target) return

    // Expand whichever axis is needed so the output never loses resolution compared to the source image.
    const current = nw / nh
    if (target >= current) {
      setOutW(clamp(Math.round(nh * target), MIN_DIM, MAX_DIM))
      setOutH(clamp(nh, MIN_DIM, MAX_DIM))
    } else {
      setOutW(clamp(nw, MIN_DIM, MAX_DIM))
      setOutH(clamp(Math.round(nw / target), MIN_DIM, MAX_DIM))
    }
  }

  function swapDimensions() {
    setCompareOriginal(false)
    setOutW(outH)
    setOutH(outW)
  }

  function onHandlePointerDown(handle: Handle) {
    return (e: ReactPointerEvent<HTMLSpanElement>) => {
      e.stopPropagation()
      e.preventDefault()
      setCompareOriginal(false)
      e.currentTarget.setPointerCapture(e.pointerId)
      dragRef.current = {
        handle,
        startX: e.clientX,
        startY: e.clientY,
        startW: outW,
        startH: outH,
        scaleAtStart: fitScale,
      }
      setLockedScale(fitScale)
      setDraggingHandle(handle)
    }
  }

  function onHandlePointerMove(e: ReactPointerEvent<HTMLSpanElement>) {
    const d = dragRef.current
    if (!d) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    const s = Math.max(0.0001, d.scaleAtStart)

    // Image stays centered in the stage, so moving one edge by dx changes total width by 2 * dx.
    let nextW = d.startW
    let nextH = d.startH
    if (d.handle.includes('e')) nextW = d.startW + (2 * dx) / s
    if (d.handle.includes('w')) nextW = d.startW - (2 * dx) / s
    if (d.handle.includes('s')) nextH = d.startH + (2 * dy) / s
    if (d.handle.includes('n')) nextH = d.startH - (2 * dy) / s

    setOutW(clamp(Math.round(nextW), MIN_DIM, MAX_DIM))
    setOutH(clamp(Math.round(nextH), MIN_DIM, MAX_DIM))
  }

  function onHandlePointerEnd() {
    dragRef.current = null
    setDraggingHandle(null)
    setLockedScale(null)
  }

  function onStageKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? 5 : 1
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      setOutW((w) => clamp(Math.round(w + (nw * step) / 100), MIN_DIM, MAX_DIM))
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      setOutW((w) => clamp(Math.round(w - (nw * step) / 100), MIN_DIM, MAX_DIM))
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOutH((h) => clamp(Math.round(h + (nh * step) / 100), MIN_DIM, MAX_DIM))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setOutH((h) => clamp(Math.round(h - (nh * step) / 100), MIN_DIM, MAX_DIM))
    }
  }

  async function download() {
    if (!img || !file) return
    setWorking(true)
    setError('')
    try {
      const c = document.createElement('canvas')
      c.width = outW
      c.height = outH
      const ctx = c.getContext('2d')!
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      if (format === 'image/jpeg') {
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, outW, outH)
      }
      ctx.drawImage(img, 0, 0, outW, outH)
      const blob = await canvasToBlob(c, format, format === 'image/png' ? undefined : 0.94)
      const ext = format === 'image/png' ? 'png' : format === 'image/webp' ? 'webp' : 'jpg'
      deliver(blob, `${baseName(file.name)}-stretch-${outW}x${outH}.${ext}`)
    } catch (err) {
      console.error(err)
      setError('Gagal memproses gambar. Coba perkecil ukuran target atau pilih format lain.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <ToolShell
      icon="stretch-foto"
      title="Stretch Foto"
      description="Tarik foto ke atas, bawah, kiri, atau kanan untuk memperbaiki foto gepeng atau menyesuaikan ke rasio 4:3, 16:9, dan lainnya tanpa memotong."
    >
      {!file && (
        <Dropzone
          accept="image/png,image/jpeg,image/webp"
          onFiles={handleFiles}
          label="Pilih foto yang mau di-stretch"
          hint="JPG, PNG, atau WebP"
        />
      )}

      <ErrorText>{error}</ErrorText>

      {file && img && (
        <div>
          <FileBar
            name={file.name}
            detail={`Asli ${nw} × ${nh} px · Hasil ${outW} × ${outH} px (${ratioLabel})`}
            onChange={() => {
              setFile(null)
              setImg(null)
              setError('')
            }}
          />

          <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start">
            {/* Interactive stretch stage */}
            <div>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 tabular-nums text-muted">
                  <span>
                    <strong className="font-medium text-ink">{shownW} × {shownH} px</strong> · {ratioLabel}
                  </span>
                  <span className="rounded-full bg-surface px-2 py-0.5 ring-1 ring-ink/10">
                    {compareOriginal ? 'Asli 100% × 100%' : `${pctX}% × ${pctY}%`}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 font-medium ring-1 ring-ink/10 transition-colors hover:ring-brand-500">
                    <input
                      type="checkbox"
                      checked={showGrid}
                      onChange={(e) => setShowGrid(e.target.checked)}
                      className="h-3.5 w-3.5 accent-brand-500"
                    />
                    <span>Grid bantu</span>
                  </label>
                  <button
                    type="button"
                    onPointerDown={() => setCompareOriginal(true)}
                    onPointerUp={() => setCompareOriginal(false)}
                    onPointerLeave={() => setCompareOriginal(false)}
                    onPointerCancel={() => setCompareOriginal(false)}
                    onKeyDown={(e) => {
                      if (e.key === ' ' || e.key === 'Enter') setCompareOriginal(true)
                    }}
                    onKeyUp={() => setCompareOriginal(false)}
                    disabled={outW === nw && outH === nh}
                    className="inline-flex min-h-8 items-center rounded-full bg-surface px-3 font-medium ring-1 ring-ink/10 transition-colors hover:ring-brand-500 disabled:opacity-40"
                  >
                    {compareOriginal ? 'Menampilkan asli' : 'Tahan: lihat asli'}
                  </button>
                </div>
              </div>

              <div
                ref={stageRef}
                role="application"
                tabIndex={0}
                onKeyDown={onStageKeyDown}
                aria-label="Kanvas stretch foto. Tarik sisi atas, bawah, kiri, kanan, atau pojok untuk meregangkan foto. Tombol panah mengubah lebar dan tinggi."
                className="paper-dots relative flex h-[min(62vh,29rem)] w-full select-none items-center justify-center overflow-hidden rounded-2xl bg-surface ring-1 ring-ink/10 outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <div
                  className="checker-mini relative shrink-0 ring-2 ring-brand-500"
                  style={{
                    width: `${dispW}px`,
                    height: `${dispH}px`,
                    boxShadow: '0 0 0 1px rgba(0,0,0,0.2)',
                  }}
                >
                  <img
                    src={img.src}
                    alt="Pratinjau foto stretch"
                    draggable={false}
                    className="block h-full w-full object-fill"
                  />

                  {showGrid && (
                    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
                      {[1, 2].map((i) => (
                        <span key={`v${i}`} className="absolute inset-y-0 w-px bg-white/75 shadow-[0_0_2px_rgba(0,0,0,0.6)]" style={{ left: `${(i * 100) / 3}%` }} />
                      ))}
                      {[1, 2].map((i) => (
                        <span key={`h${i}`} className="absolute inset-x-0 h-px bg-white/75 shadow-[0_0_2px_rgba(0,0,0,0.6)]" style={{ top: `${(i * 100) / 3}%` }} />
                      ))}
                    </div>
                  )}

                  {/* 4 edge handles (top, bottom, left, right) + 4 corner handles */}
                  {!compareOriginal &&
                    (Object.keys(handlePos) as Handle[]).map((h) => {
                      const isCorner = h.length === 2
                      const isVerticalEdge = h === 'e' || h === 'w'
                      const active = draggingHandle === h
                      return (
                        <span
                          key={h}
                          aria-hidden="true"
                          onPointerDown={onHandlePointerDown(h)}
                          onPointerMove={onHandlePointerMove}
                          onPointerUp={onHandlePointerEnd}
                          onPointerCancel={onHandlePointerEnd}
                          className={`absolute z-10 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center ${handlePos[h]}`}
                        >
                          <span
                            className={`block border-2 border-white shadow transition-transform ${
                              active ? 'scale-125 bg-accent-500' : 'bg-brand-500'
                            } ${isCorner ? 'h-3.5 w-3.5 rounded-sm' : 'h-2.5 w-6 rounded-full'} ${
                              isVerticalEdge ? 'rotate-90' : ''
                            }`}
                          />
                        </span>
                      )
                    })}
                </div>

                {draggingHandle && (
                  <span className="pointer-events-none absolute left-3 top-3 rounded-full bg-ink/85 px-3 py-1 text-xs font-medium tabular-nums text-ground">
                    {outW} × {outH} px ({ratioLabel})
                  </span>
                )}
              </div>

              <p className="mt-2.5 text-center text-xs text-muted">
                Tarik pegangan atas/bawah untuk tinggi, kiri/kanan untuk lebar, atau pojok untuk tarik bebas. Isi foto tidak dipotong.
              </p>
            </div>

            {/* Right controls panel */}
            <div className="space-y-5">
              <Panel className="space-y-3">
                <fieldset>
                  <legend className="mb-2 text-sm font-medium">Template rasio</legend>
                  <div className="flex flex-wrap gap-1.5">
                    {ratios.map((item) => {
                      const active = activePreset === item.value
                      return (
                        <button
                          key={item.value}
                          type="button"
                          onClick={() => applyRatio(item.value)}
                          aria-pressed={active}
                          className={`inline-flex min-h-9 items-center rounded-full px-3 text-xs font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 ${
                            active
                              ? 'bg-brand-500/14 text-brand-700 ring-1 ring-brand-500'
                              : 'bg-ground text-ink/80 ring-1 ring-ink/10 hover:text-ink hover:ring-ink/25'
                          }`}
                        >
                          {item.label}
                        </button>
                      )
                    })}
                  </div>
                </fieldset>
                <p className="text-xs text-muted">
                  Memilih rasio akan meregangkan gambar tanpa memotong isi foto dan tetap menjaga ketajaman resolusi aslinya.
                </p>
              </Panel>

              <Panel className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">Atur skala & ukuran</h2>
                  <button
                    type="button"
                    onClick={() => applyRatio('asli')}
                    className="text-xs font-medium text-muted underline underline-offset-4 hover:text-ink"
                  >
                    Reset asli
                  </button>
                </div>

                <Slider
                  label="Tarik kiri / kanan (Lebar)"
                  value={clamp(pctX, 25, 300)}
                  display={`${pctX}%`}
                  min={25}
                  max={300}
                  step={1}
                  onChange={(pct) => {
                    setCompareOriginal(false)
                    setOutW(clamp(Math.round((nw * pct) / 100), MIN_DIM, MAX_DIM))
                  }}
                />

                <Slider
                  label="Tarik atas / bawah (Tinggi)"
                  value={clamp(pctY, 25, 300)}
                  display={`${pctY}%`}
                  min={25}
                  max={300}
                  step={1}
                  onChange={(pct) => {
                    setCompareOriginal(false)
                    setOutH(clamp(Math.round((nh * pct) / 100), MIN_DIM, MAX_DIM))
                  }}
                />

                <div>
                  <span className="text-xs font-medium text-muted">Ukuran piksel bebas</span>
                  <div className="mt-1.5 flex items-center gap-2">
                    <label className="sr-only" htmlFor="stretch-w">
                      Lebar piksel
                    </label>
                    <input
                      id="stretch-w"
                      type="number"
                      min={MIN_DIM}
                      max={MAX_DIM}
                      value={wDraft ?? String(outW)}
                      onChange={(e) => {
                        setCompareOriginal(false)
                        const raw = e.target.value
                        setWDraft(raw)
                        const val = Number(raw)
                        if (Number.isFinite(val) && val >= MIN_DIM) setOutW(clamp(Math.round(val), MIN_DIM, MAX_DIM))
                      }}
                      onBlur={() => {
                        if (wDraft !== null) {
                          const val = Number(wDraft)
                          if (Number.isFinite(val) && val > 0) setOutW(clamp(Math.round(val), MIN_DIM, MAX_DIM))
                          setWDraft(null)
                        }
                      }}
                      className="min-h-10 w-24 rounded-lg bg-ground px-2.5 text-sm tabular-nums outline-none ring-1 ring-ink/15 focus-visible:ring-2 focus-visible:ring-brand-500"
                    />
                    <span className="text-xs text-muted">×</span>
                    <label className="sr-only" htmlFor="stretch-h">
                      Tinggi piksel
                    </label>
                    <input
                      id="stretch-h"
                      type="number"
                      min={MIN_DIM}
                      max={MAX_DIM}
                      value={hDraft ?? String(outH)}
                      onChange={(e) => {
                        setCompareOriginal(false)
                        const raw = e.target.value
                        setHDraft(raw)
                        const val = Number(raw)
                        if (Number.isFinite(val) && val >= MIN_DIM) setOutH(clamp(Math.round(val), MIN_DIM, MAX_DIM))
                      }}
                      onBlur={() => {
                        if (hDraft !== null) {
                          const val = Number(hDraft)
                          if (Number.isFinite(val) && val > 0) setOutH(clamp(Math.round(val), MIN_DIM, MAX_DIM))
                          setHDraft(null)
                        }
                      }}
                      className="min-h-10 w-24 rounded-lg bg-ground px-2.5 text-sm tabular-nums outline-none ring-1 ring-ink/15 focus-visible:ring-2 focus-visible:ring-brand-500"
                    />
                    <button
                      type="button"
                      onClick={swapDimensions}
                      title="Tukar lebar dan tinggi"
                      aria-label="Tukar lebar dan tinggi"
                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-ground text-xs font-medium ring-1 ring-ink/15 transition-colors hover:ring-brand-500"
                    >
                      ⇄
                    </button>
                  </div>
                </div>
              </Panel>

              <Panel className="space-y-4">
                <Chips
                  name="stretch-format"
                  legend="Format hasil"
                  value={format}
                  onChange={setFormat}
                  options={[
                    { value: 'image/jpeg', label: 'JPG' },
                    { value: 'image/png', label: 'PNG' },
                    { value: 'image/webp', label: 'WebP' },
                  ]}
                />
                <Button onClick={download} disabled={working} className="w-full">
                  {working ? 'Memproses…' : 'Download gambar'}
                </Button>
              </Panel>
            </div>
          </div>
        </div>
      )}
    </ToolShell>
  )
}
