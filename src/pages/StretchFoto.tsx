import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import JSZip from 'jszip'
import ToolShell from '../components/ToolShell'
import Dropzone from '../components/Dropzone'
import { Button, Chips, ErrorText, FileBar, Panel, Slider, baseName, canvasToBlob } from '../components/ui'
import { deliver } from '../lib/handoff'

type OutputFormat = 'asli' | 'image/jpeg' | 'image/png' | 'image/webp'
type RatioId = 'asli' | '1:1' | '4:3' | '3:4' | '16:9' | '9:16' | '4:5' | '3:2' | '2:3'
type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
type SyncMode = 'seragam' | 'sendiri'

type StretchItem = {
  id: string
  file: File
  url: string
  nw: number
  nh: number
  outW: number
  outH: number
}

const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp'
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

function computeRatioDimensions(nw: number, nh: number, target: number): { outW: number; outH: number } {
  // Expand whichever axis is needed so the stretched output never loses resolution compared to the original.
  const current = nw / nh
  if (target >= current) {
    return {
      outW: clamp(Math.round(nh * target), MIN_DIM, MAX_DIM),
      outH: clamp(nh, MIN_DIM, MAX_DIM),
    }
  }
  return {
    outW: clamp(nw, MIN_DIM, MAX_DIM),
    outH: clamp(Math.round(nw / target), MIN_DIM, MAX_DIM),
  }
}

function loadImageSize(url: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = () => reject(new Error('invalid image'))
    img.src = url
  })
}

function resolveMime(format: OutputFormat, sourceType: string): 'image/jpeg' | 'image/png' | 'image/webp' {
  if (format !== 'asli') return format
  if (sourceType === 'image/png') return 'image/png'
  if (sourceType === 'image/webp') return 'image/webp'
  return 'image/jpeg'
}

async function renderItemBlob(item: StretchItem, format: OutputFormat): Promise<{ blob: Blob; ext: string }> {
  const bitmap = await createImageBitmap(item.file)
  try {
    const c = document.createElement('canvas')
    c.width = item.outW
    c.height = item.outH
    const ctx = c.getContext('2d')!
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    const mime = resolveMime(format, item.file.type)
    if (mime === 'image/jpeg') {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, item.outW, item.outH)
    }
    ctx.drawImage(bitmap, 0, 0, item.outW, item.outH)
    const blob = await canvasToBlob(c, mime, mime === 'image/png' ? undefined : 0.94)
    const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg'
    return { blob, ext }
  } finally {
    bitmap.close()
  }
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
  const [items, setItems] = useState<StretchItem[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [syncMode, setSyncMode] = useState<SyncMode>('seragam')
  const [format, setFormat] = useState<OutputFormat>('asli')
  const [showGrid, setShowGrid] = useState(false)
  const [compareOriginal, setCompareOriginal] = useState(false)
  const [draggingHandle, setDraggingHandle] = useState<Handle | null>(null)
  const [lockedScale, setLockedScale] = useState<number | null>(null)
  const [stageBox, setStageBox] = useState({ w: 520, h: 380 })
  const [wDraft, setWDraft] = useState<string | null>(null)
  const [hDraft, setHDraft] = useState<string | null>(null)
  const [working, setWorking] = useState<'all' | 'one' | null>(null)
  const [progress, setProgress] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const stageRef = useRef<HTMLDivElement>(null)
  const addMoreRef = useRef<HTMLInputElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const itemsRef = useRef<StretchItem[]>([])

  useEffect(() => {
    itemsRef.current = items
  }, [items])

  useEffect(() => {
    const ref = itemsRef
    return () => {
      for (const item of ref.current) URL.revokeObjectURL(item.url)
    }
  }, [])

  const rawIndex = items.findIndex((item) => item.id === activeId)
  const activeIndex = rawIndex >= 0 ? rawIndex : 0
  const active = items[activeIndex] ?? null
  const hasItems = items.length > 0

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
  }, [hasItems])

  async function handleFiles(files: File[]) {
    if (!files.length) return
    setError('')
    setNotice('')
    const loaded: StretchItem[] = []
    let skipped = 0

    for (const f of files) {
      const url = URL.createObjectURL(f)
      try {
        const { w, h } = await loadImageSize(url)
        loaded.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file: f,
          url,
          nw: w,
          nh: h,
          outW: w,
          outH: h,
        })
      } catch {
        URL.revokeObjectURL(url)
        skipped++
      }
    }

    if (!loaded.length) {
      setError('File tidak bisa dibaca sebagai gambar. Gunakan JPG, PNG, atau WebP.')
      return
    }

    setItems((prev) => {
      // If adding more photos while in uniform mode, match the current photo's scale automatically.
      const base = prev[0]
      const shouldCopyScale = prev.length > 0 && syncMode === 'seragam' && base && (base.outW !== base.nw || base.outH !== base.nh)
      const nextAdded = shouldCopyScale
        ? loaded.map((item) => ({
            ...item,
            outW: clamp(Math.round(item.nw * (base.outW / base.nw)), MIN_DIM, MAX_DIM),
            outH: clamp(Math.round(item.nh * (base.outH / base.nh)), MIN_DIM, MAX_DIM),
          }))
        : loaded
      return [...prev, ...nextAdded]
    })

    setActiveId((prev) => prev ?? loaded[0].id)
    setCompareOriginal(false)
    setWDraft(null)
    setHDraft(null)
    if (skipped > 0) setError(`${skipped} file dilewati karena tidak bisa dibaca sebagai gambar.`)
  }

  function clearAll() {
    for (const item of items) URL.revokeObjectURL(item.url)
    setItems([])
    setActiveId(null)
    setWDraft(null)
    setHDraft(null)
    setCompareOriginal(false)
    setNotice('')
    setError('')
  }

  function removeItem(id: string) {
    setItems((prev) => {
      const target = prev.find((item) => item.id === id)
      if (target) URL.revokeObjectURL(target.url)
      const next = prev.filter((item) => item.id !== id)
      if (activeId === id) {
        const idx = prev.findIndex((item) => item.id === id)
        const fallback = next[Math.min(idx, next.length - 1)] ?? null
        setActiveId(fallback?.id ?? null)
      }
      return next
    })
    setWDraft(null)
    setHDraft(null)
    setCompareOriginal(false)
  }

  function selectItem(id: string) {
    setActiveId(id)
    setWDraft(null)
    setHDraft(null)
    setCompareOriginal(false)
    setNotice('')
  }

  function stepActive(delta: number) {
    if (items.length <= 1 || !active) return
    const cur = items.findIndex((item) => item.id === active.id)
    const nextIdx = (cur + delta + items.length) % items.length
    selectItem(items[nextIdx].id)
  }

  const nw = active?.nw ?? 1
  const nh = active?.nh ?? 1
  const outW = active?.outW ?? 1
  const outH = active?.outH ?? 1
  const shownW = compareOriginal ? nw : outW
  const shownH = compareOriginal ? nh : outH

  // Keep a margin around the stretched preview so all 8 drag handles stay easy to grab.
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
  const isBulk = items.length > 1
  const applyToAll = isBulk && syncMode === 'seragam'

  const activePreset: RatioId | '' = (() => {
    if (!active) return ''
    if (outW === nw && outH === nh) return 'asli'
    const actual = outW / outH
    for (const item of ratios) {
      if (item.r && Math.abs(actual - item.r) < 0.015) return item.value
    }
    return ''
  })()

  function updateByScale(scaleX: number, scaleY: number) {
    if (!active) return
    setCompareOriginal(false)
    setNotice('')
    setItems((prev) =>
      prev.map((item) => {
        if (!applyToAll && item.id !== active.id) return item
        return {
          ...item,
          outW: clamp(Math.round(item.nw * scaleX), MIN_DIM, MAX_DIM),
          outH: clamp(Math.round(item.nh * scaleY), MIN_DIM, MAX_DIM),
        }
      }),
    )
  }

  function updateExactPixels(nextW: number, nextH: number) {
    if (!active) return
    setCompareOriginal(false)
    setNotice('')
    const w = clamp(Math.round(nextW), MIN_DIM, MAX_DIM)
    const h = clamp(Math.round(nextH), MIN_DIM, MAX_DIM)
    setItems((prev) =>
      prev.map((item) => {
        if (!applyToAll && item.id !== active.id) return item
        return { ...item, outW: w, outH: h }
      }),
    )
  }

  function applyRatio(id: RatioId) {
    if (!active) return
    setCompareOriginal(false)
    setWDraft(null)
    setHDraft(null)
    setNotice('')
    if (id === 'asli') {
      setItems((prev) =>
        prev.map((item) => {
          if (!applyToAll && item.id !== active.id) return item
          return { ...item, outW: item.nw, outH: item.nh }
        }),
      )
      return
    }
    const target = ratios.find((item) => item.value === id)?.r
    if (!target) return
    setItems((prev) =>
      prev.map((item) => {
        if (!applyToAll && item.id !== active.id) return item
        const dims = computeRatioDimensions(item.nw, item.nh, target)
        return { ...item, ...dims }
      }),
    )
  }

  function swapDimensions() {
    if (!active) return
    setCompareOriginal(false)
    setWDraft(null)
    setHDraft(null)
    setNotice('')
    setItems((prev) =>
      prev.map((item) => {
        if (!applyToAll && item.id !== active.id) return item
        return { ...item, outW: item.outH, outH: item.outW }
      }),
    )
  }

  function copyActiveScaleToAll() {
    if (!active || items.length <= 1) return
    const sx = active.outW / active.nw
    const sy = active.outH / active.nh
    setItems((prev) =>
      prev.map((item) => ({
        ...item,
        outW: clamp(Math.round(item.nw * sx), MIN_DIM, MAX_DIM),
        outH: clamp(Math.round(item.nh * sy), MIN_DIM, MAX_DIM),
      })),
    )
    setNotice(`Skala ${pctX}% × ${pctY}% diterapkan ke semua ${items.length} foto.`)
  }

  function copyActivePixelsToAll() {
    if (!active || items.length <= 1) return
    setItems((prev) => prev.map((item) => ({ ...item, outW: active.outW, outH: active.outH })))
    setNotice(`Ukuran ${active.outW} × ${active.outH} px diterapkan ke semua ${items.length} foto.`)
  }

  function onHandlePointerDown(handle: Handle) {
    return (e: ReactPointerEvent<HTMLSpanElement>) => {
      if (!active) return
      e.stopPropagation()
      e.preventDefault()
      setCompareOriginal(false)
      setWDraft(null)
      setHDraft(null)
      e.currentTarget.setPointerCapture(e.pointerId)
      dragRef.current = {
        handle,
        startX: e.clientX,
        startY: e.clientY,
        startW: active.outW,
        startH: active.outH,
        scaleAtStart: fitScale,
      }
      setLockedScale(fitScale)
      setDraggingHandle(handle)
    }
  }

  function onHandlePointerMove(e: ReactPointerEvent<HTMLSpanElement>) {
    const d = dragRef.current
    if (!d || !active) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    const s = Math.max(0.0001, d.scaleAtStart)

    // Preview stays centered in the stage, so moving one edge by dx changes total width by 2 * dx.
    let nextW = d.startW
    let nextH = d.startH
    if (d.handle.includes('e')) nextW = d.startW + (2 * dx) / s
    if (d.handle.includes('w')) nextW = d.startW - (2 * dx) / s
    if (d.handle.includes('s')) nextH = d.startH + (2 * dy) / s
    if (d.handle.includes('n')) nextH = d.startH - (2 * dy) / s

    const clampedW = clamp(Math.round(nextW), MIN_DIM, MAX_DIM)
    const clampedH = clamp(Math.round(nextH), MIN_DIM, MAX_DIM)
    updateByScale(clampedW / active.nw, clampedH / active.nh)
  }

  function onHandlePointerEnd() {
    dragRef.current = null
    setDraggingHandle(null)
    setLockedScale(null)
  }

  function onStageKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!active) return
    const step = e.shiftKey ? 0.05 : 0.01
    const sx = active.outW / active.nw
    const sy = active.outH / active.nh
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      updateByScale(sx + step, sy)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      updateByScale(Math.max(0.05, sx - step), sy)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      updateByScale(sx, sy + step)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      updateByScale(sx, Math.max(0.05, sy - step))
    }
  }

  async function downloadSingle(target: StretchItem) {
    setWorking('one')
    setError('')
    try {
      const { blob, ext } = await renderItemBlob(target, format)
      deliver(blob, `${baseName(target.file.name)}-stretch-${target.outW}x${target.outH}.${ext}`)
    } catch (err) {
      console.error(err)
      setError('Gagal memproses gambar. Coba perkecil ukuran target atau pilih format lain.')
    } finally {
      setWorking(null)
    }
  }

  async function downloadAll() {
    if (!items.length) return
    if (items.length === 1) {
      await downloadSingle(items[0])
      return
    }
    setWorking('all')
    setError('')
    setNotice('')
    try {
      const zip = new JSZip()
      const usedNames = new Map<string, number>()

      for (let i = 0; i < items.length; i++) {
        setProgress(`${i + 1}/${items.length}`)
        const item = items[i]
        const { blob, ext } = await renderItemBlob(item, format)
        const rawKey = `${baseName(item.file.name)}-stretch-${item.outW}x${item.outH}`
        const count = (usedNames.get(rawKey) ?? 0) + 1
        usedNames.set(rawKey, count)
        const fileName = `${rawKey}${count > 1 ? `-${count}` : ''}.${ext}`
        zip.file(fileName, blob)
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' })
      deliver(zipBlob, 'stretch-foto.zip')
      setNotice(`${items.length} foto selesai diproses dan diunduh sebagai ZIP.`)
    } catch (err) {
      console.error(err)
      setError('Ada gambar yang gagal diproses. Coba perkecil ukuran target atau cek file fotonya.')
    } finally {
      setWorking(null)
      setProgress('')
    }
  }

  const modifiedCount = items.filter((item) => item.outW !== item.nw || item.outH !== item.nh).length

  return (
    <ToolShell
      icon="stretch-foto"
      title="Stretch Foto"
      description="Tarik satu atau banyak foto sekaligus ke atas, bawah, kiri, atau kanan untuk memperbaiki foto gepeng atau menyesuaikan rasio 4:3, 16:9, dan lainnya."
    >
      <input
        ref={addMoreRef}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple
        className="hidden"
        tabIndex={-1}
        onChange={(e) => {
          const fs = Array.from(e.target.files ?? [])
          if (fs.length) void handleFiles(fs)
          e.target.value = ''
        }}
      />

      {!hasItems && (
        <Dropzone
          accept={IMAGE_ACCEPT}
          multiple
          onFiles={(fs) => void handleFiles(fs)}
          label="Pilih satu atau banyak foto"
          hint="JPG, PNG, atau WebP · Bisa sekaligus banyak untuk diseragamkan atau diatur satu per satu"
        />
      )}

      <ErrorText>{error}</ErrorText>

      {hasItems && active && (
        <div className="space-y-5">
          {/* Top summary bar */}
          {!isBulk ? (
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <FileBar
                  name={active.file.name}
                  detail={`Asli ${nw} × ${nh} px · Hasil ${outW} × ${outH} px (${ratioLabel})`}
                  onChange={clearAll}
                />
              </div>
              <Button variant="secondary" onClick={() => addMoreRef.current?.click()} className="shrink-0">
                + Tambah foto lagi
              </Button>
            </div>
          ) : (
            <Panel className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold tabular-nums">
                    {items.length} foto dimuat
                    {modifiedCount > 0 && <span className="ml-2 font-normal text-brand-700">· {modifiedCount} diubah</span>}
                  </p>
                  <p className="text-xs text-muted">
                    {syncMode === 'seragam'
                      ? 'Mode seragam aktif: setiap tarikan atau rasio langsung diterapkan ke semua foto.'
                      : 'Mode sendiri-sendiri aktif: perubahan hanya berlaku untuk foto yang sedang dipilih.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="secondary" onClick={() => addMoreRef.current?.click()} className="!min-h-9 !px-3.5 !text-xs">
                    + Tambah foto
                  </Button>
                  <button
                    type="button"
                    onClick={clearAll}
                    className="inline-flex min-h-9 items-center rounded-full px-3 text-xs font-medium text-muted underline underline-offset-4 hover:text-ink"
                  >
                    Kosongkan
                  </button>
                </div>
              </div>

              {/* Sync mode switcher */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink/8 pt-3">
                <div role="group" aria-label="Mode pengaturan banyak foto" className="inline-flex rounded-full bg-ground p-1 ring-1 ring-ink/10">
                  <button
                    type="button"
                    onClick={() => setSyncMode('seragam')}
                    aria-pressed={syncMode === 'seragam'}
                    className={`min-h-9 rounded-full px-3.5 text-xs font-medium transition-colors ${
                      syncMode === 'seragam' ? 'bg-ink text-ground' : 'text-muted hover:text-ink'
                    }`}
                  >
                    Seragam (semua foto)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSyncMode('sendiri')}
                    aria-pressed={syncMode === 'sendiri'}
                    className={`min-h-9 rounded-full px-3.5 text-xs font-medium transition-colors ${
                      syncMode === 'sendiri' ? 'bg-ink text-ground' : 'text-muted hover:text-ink'
                    }`}
                  >
                    Atur sendiri-sendiri
                  </button>
                </div>

                {syncMode === 'sendiri' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={copyActiveScaleToAll}
                      className="inline-flex min-h-8 items-center rounded-full bg-ground px-3 text-xs font-medium ring-1 ring-ink/12 transition-colors hover:ring-brand-500"
                    >
                      Samakan skala ({pctX}%×{pctY}%) ke semua
                    </button>
                    <button
                      type="button"
                      onClick={copyActivePixelsToAll}
                      className="inline-flex min-h-8 items-center rounded-full bg-ground px-3 text-xs font-medium ring-1 ring-ink/12 transition-colors hover:ring-brand-500"
                    >
                      Samakan {outW}×{outH} px ke semua
                    </button>
                  </div>
                )}
              </div>

              {/* Photo queue strip */}
              <div className="flex gap-2.5 overflow-x-auto pb-1">
                {items.map((item, idx) => {
                  const selected = item.id === active.id
                  const changed = item.outW !== item.nw || item.outH !== item.nh
                  return (
                    <div
                      key={item.id}
                      className={`group relative flex w-34 shrink-0 items-center gap-2 rounded-xl p-1.5 transition-colors ${
                        selected ? 'bg-brand-500/10 ring-2 ring-brand-500' : 'bg-ground ring-1 ring-ink/10 hover:ring-ink/25'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => selectItem(item.id)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
                      >
                        <img
                          src={item.url}
                          alt=""
                          className="h-10 w-10 shrink-0 rounded-lg object-cover ring-1 ring-ink/10"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1">
                            <span className="truncate text-xs font-medium">{item.file.name}</span>
                            {changed && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" title="Sudah diubah" />}
                          </span>
                          <span className="block text-[10px] tabular-nums text-muted">
                            #{idx + 1} · {item.outW}×{item.outH}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        aria-label={`Hapus ${item.file.name}`}
                        title="Hapus foto"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs text-muted transition-colors hover:bg-danger/10 hover:text-danger"
                      >
                        ×
                      </button>
                    </div>
                  )
                })}
              </div>
            </Panel>
          )}

          {notice && (
            <p className="text-sm text-brand-700" role="status">
              {notice}
            </p>
          )}

          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start">
            {/* Interactive stretch stage */}
            <div>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 tabular-nums text-muted">
                  {isBulk && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 ring-1 ring-ink/10">
                      <button type="button" onClick={() => stepActive(-1)} aria-label="Foto sebelumnya" className="px-1 hover:text-ink">
                        ‹
                      </button>
                      <span className="font-medium text-ink">
                        {activeIndex + 1}/{items.length}
                      </span>
                      <button type="button" onClick={() => stepActive(1)} aria-label="Foto berikutnya" className="px-1 hover:text-ink">
                        ›
                      </button>
                    </span>
                  )}
                  <span>
                    <strong className="font-medium text-ink">
                      {shownW} × {shownH} px
                    </strong>{' '}
                    · {ratioLabel}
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
                    src={active.url}
                    alt={`Pratinjau ${active.file.name}`}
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
                      const activeHandle = draggingHandle === h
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
                              activeHandle ? 'scale-125 bg-accent-500' : 'bg-brand-500'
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
                    {outW} × {outH} px ({ratioLabel}){applyToAll ? ` · semua ${items.length} foto` : ''}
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
                  <legend className="mb-2 text-sm font-medium">
                    Template rasio{applyToAll ? ' (semua foto)' : ''}
                  </legend>
                  <div className="flex flex-wrap gap-1.5">
                    {ratios.map((item) => {
                      const isSelected = activePreset === item.value
                      return (
                        <button
                          key={item.value}
                          type="button"
                          onClick={() => applyRatio(item.value)}
                          aria-pressed={isSelected}
                          className={`inline-flex min-h-9 items-center rounded-full px-3 text-xs font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 ${
                            isSelected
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
                  Memilih rasio meregangkan foto tanpa memotong isi gambar dan menjaga ketajaman resolusi aslinya.
                </p>
              </Panel>

              <Panel className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">
                    {applyToAll ? 'Skala & ukuran (semua)' : 'Skala & ukuran foto ini'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => applyRatio('asli')}
                    className="text-xs font-medium text-muted underline underline-offset-4 hover:text-ink"
                  >
                    {applyToAll ? 'Reset semua' : 'Reset asli'}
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
                    setWDraft(null)
                    updateByScale(pct / 100, outH / nh)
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
                    setHDraft(null)
                    updateByScale(outW / nw, pct / 100)
                  }}
                />

                <div>
                  <span className="text-xs font-medium text-muted">
                    Ukuran piksel bebas{applyToAll ? ' (seragamkan semua)' : ''}
                  </span>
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
                        if (Number.isFinite(val) && val >= MIN_DIM) updateExactPixels(val, outH)
                      }}
                      onBlur={() => {
                        if (wDraft !== null) {
                          const val = Number(wDraft)
                          if (Number.isFinite(val) && val > 0) updateExactPixels(val, outH)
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
                        if (Number.isFinite(val) && val >= MIN_DIM) updateExactPixels(outW, val)
                      }}
                      onBlur={() => {
                        if (hDraft !== null) {
                          const val = Number(hDraft)
                          if (Number.isFinite(val) && val > 0) updateExactPixels(outW, val)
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
                    { value: 'asli', label: 'Sama asli' },
                    { value: 'image/jpeg', label: 'JPG' },
                    { value: 'image/png', label: 'PNG' },
                    { value: 'image/webp', label: 'WebP' },
                  ]}
                />

                <div className="space-y-2">
                  <Button onClick={downloadAll} disabled={working !== null} className="w-full">
                    {working === 'all'
                      ? `Memproses ${progress}…`
                      : working === 'one' && !isBulk
                        ? 'Memproses…'
                        : isBulk
                          ? `Download semua (${items.length} foto, .zip)`
                          : 'Download gambar'}
                  </Button>

                  {isBulk && (
                    <Button
                      variant="secondary"
                      onClick={() => void downloadSingle(active)}
                      disabled={working !== null}
                      className="w-full"
                    >
                      {working === 'one' ? 'Memproses…' : 'Download foto ini saja'}
                    </Button>
                  )}
                </div>
              </Panel>
            </div>
          </div>
        </div>
      )}
    </ToolShell>
  )
}
