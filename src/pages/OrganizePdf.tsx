import { useEffect, useMemo, useRef, useState } from 'react'
import { PDFDocument, degrees } from 'pdf-lib'
import JSZip from 'jszip'
import { deliver as saveAs } from '../lib/handoff'
import ToolShell from '../components/ToolShell'
import Dropzone from '../components/Dropzone'
import { SortableList, DragHandle } from '../components/SortableList'
import { Button, ErrorText, FileBar, Panel, baseName } from '../components/ui'
import { loadPdfDocument, renderPageToCanvas } from '../lib/pdfjs'
import { toBlob } from '../lib/format'
import { friendlyPdfError } from '../lib/pdfErrors'

type PageItem = {
  id: string
  /** Zero-based page index in the source PDF. */
  originalIndex: number
  thumb: string
  rotation: 0 | 90 | 180 | 270
  selected: boolean
}

type ViewMode = 'semua' | 'terpilih'

/**
 * Parses page specifications such as "40, 70", "1-5, 40, 70", or "70, 40".
 * Preserves the order typed by the user and removes duplicate page numbers.
 */
function parsePageSpec(raw: string, totalPages: number): { pages: number[]; error: string } {
  const cleaned = raw.trim()
  if (!cleaned) return { pages: [], error: 'Masukkan minimal satu nomor halaman, misalnya 40, 70 atau 1-5.' }

  // Normalize "1 - 5" into "1-5" so spaces can also act as separators.
  const normalized = cleaned.replace(/\s*-\s*/g, '-').replace(/[;,\s]+/g, ',')
  const tokens = normalized.split(',').filter(Boolean)

  const seen = new Set<number>()
  const result: number[] = []

  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      const n = Number(token)
      if (n < 1 || n > totalPages) {
        return { pages: [], error: `Halaman ${n} di luar rentang (PDF ini punya ${totalPages} halaman).` }
      }
      if (!seen.has(n)) {
        seen.add(n)
        result.push(n)
      }
      continue
    }

    const range = token.match(/^(\d+)-(\d+)$/)
    if (range) {
      const start = Number(range[1])
      const end = Number(range[2])
      if (start < 1 || start > totalPages || end < 1 || end > totalPages) {
        return { pages: [], error: `Rentang ${start}-${end} di luar jumlah halaman (1 sampai ${totalPages}).` }
      }
      const step = start <= end ? 1 : -1
      for (let n = start; step > 0 ? n <= end : n >= end; n += step) {
        if (!seen.has(n)) {
          seen.add(n)
          result.push(n)
        }
      }
      continue
    }

    return { pages: [], error: `Format "${token}" tidak dikenali. Gunakan angka atau rentang, misalnya 1-5, 40, 70.` }
  }

  return { pages: result, error: '' }
}

/** Formats selected 1-based page numbers into a compact summary like "1-3, 40, 70". */
function summarizePageNumbers(nums: number[]): string {
  if (!nums.length) return ''
  const parts: string[] = []
  let start = nums[0]
  let prev = nums[0]
  for (let i = 1; i < nums.length; i++) {
    const cur = nums[i]
    if (cur === prev + 1) {
      prev = cur
    } else {
      parts.push(start === prev ? `${start}` : `${start}-${prev}`)
      start = cur
      prev = cur
    }
  }
  parts.push(start === prev ? `${start}` : `${start}-${prev}`)
  return parts.join(', ')
}

export default function OrganizePdf() {
  const [file, setFile] = useState<File | null>(null)
  const [pages, setPages] = useState<PageItem[]>([])
  const [pageInput, setPageInput] = useState('')
  const [inputError, setInputError] = useState('')
  const [inputHint, setInputHint] = useState('')
  const [view, setView] = useState<ViewMode>('semua')
  const [loading, setLoading] = useState(false)
  const [renderedCount, setRenderedCount] = useState(0)
  const [working, setWorking] = useState<'pdf' | 'zip' | null>(null)
  const [error, setError] = useState('')
  const loadTokenRef = useRef(0)

  useEffect(() => {
    const token = loadTokenRef
    return () => {
      token.current++
    }
  }, [])

  const selectedPages = useMemo(() => pages.filter((p) => p.selected), [pages])
  const visiblePages = view === 'terpilih' ? selectedPages : pages

  async function handleFiles(files: File[]) {
    const f = files[0]
    if (!f) return
    const token = ++loadTokenRef.current
    setFile(f)
    setPages([])
    setPageInput('')
    setInputError('')
    setInputHint('')
    setView('semua')
    setRenderedCount(0)
    setError('')
    setLoading(true)

    try {
      const pdfDoc = await loadPdfDocument(f)
      if (token !== loadTokenRef.current) return

      const total = pdfDoc.numPages
      // Populate all page slots immediately so page-number selection works right away even on 100+ page PDFs.
      const initial: PageItem[] = Array.from({ length: total }, (_, i) => ({
        id: `p${i + 1}`,
        originalIndex: i,
        thumb: '',
        rotation: 0,
        selected: true,
      }))
      setPages(initial)
      setLoading(false)

      // Render thumbnails progressively in small batches without blocking interactions.
      const batch = new Map<number, string>()
      for (let i = 1; i <= total; i++) {
        if (token !== loadTokenRef.current) return
        const page = await pdfDoc.getPage(i)
        const canvas = await renderPageToCanvas(page, total > 40 ? 0.25 : 0.35)
        batch.set(i - 1, canvas.toDataURL('image/jpeg', 0.68))

        if (batch.size >= 4 || i === total) {
          const snapshot = new Map(batch)
          batch.clear()
          setRenderedCount(i)
          setPages((prev) =>
            prev.map((item) => {
              const thumb = snapshot.get(item.originalIndex)
              return thumb ? { ...item, thumb } : item
            }),
          )
        }
      }
    } catch (err) {
      if (token !== loadTokenRef.current) return
      console.error(err)
      setError(friendlyPdfError(err, 'Gagal membuka PDF. Pastikan file tidak rusak.'))
      setLoading(false)
    }
  }

  function resetFile() {
    loadTokenRef.current++
    setFile(null)
    setPages([])
    setPageInput('')
    setInputError('')
    setInputHint('')
    setError('')
    setLoading(false)
    setRenderedCount(0)
  }

  function toggleSelect(id: string) {
    setPages((prev) => prev.map((p) => (p.id === id ? { ...p, selected: !p.selected } : p)))
    setInputHint('')
  }

  function rotate(id: string) {
    setPages((prev) =>
      prev.map((p) => (p.id === id ? { ...p, rotation: ((p.rotation + 90) % 360) as PageItem['rotation'] } : p)),
    )
  }

  function rotateAllSelected() {
    setPages((prev) =>
      prev.map((p) => (p.selected ? { ...p, rotation: ((p.rotation + 90) % 360) as PageItem['rotation'] } : p)),
    )
  }

  function selectAll(selected: boolean) {
    setPages((prev) => prev.map((p) => ({ ...p, selected })))
    setInputError('')
    setInputHint('')
    if (!selected) setView('semua')
  }

  function selectParity(parity: 'ganjil' | 'genap') {
    const targetMod = parity === 'ganjil' ? 1 : 0
    setPages((prev) => prev.map((p) => ({ ...p, selected: (p.originalIndex + 1) % 2 === targetMod })))
    setInputError('')
    setInputHint(`Halaman ${parity} dipilih.`)
  }

  function reverseOrder() {
    setPages((prev) => [...prev].reverse())
    setInputHint('Urutan halaman dibalik.')
  }

  function resetOrder() {
    setPages((prev) => [...prev].sort((a, b) => a.originalIndex - b.originalIndex))
    setInputHint('Urutan dikembalikan ke posisi asli.')
  }

  function applyPageSpec(e?: React.FormEvent) {
    if (e) e.preventDefault()
    if (!pages.length) return
    const { pages: picked, error: parseErr } = parsePageSpec(pageInput, pages.length)
    if (parseErr) {
      setInputError(parseErr)
      setInputHint('')
      return
    }

    const pickedSet = new Set(picked.map((n) => n - 1))
    setPages((prev) => {
      const byIndex = new Map(prev.map((p) => [p.originalIndex, p]))
      // Put picked pages in the exact order typed by the user, followed by the unselected pages.
      const chosen = picked
        .map((n) => byIndex.get(n - 1))
        .filter((p): p is PageItem => Boolean(p))
        .map((p) => ({ ...p, selected: true }))
      const rest = prev
        .filter((p) => !pickedSet.has(p.originalIndex))
        .sort((a, b) => a.originalIndex - b.originalIndex)
        .map((p) => ({ ...p, selected: false }))
      return [...chosen, ...rest]
    })

    setInputError('')
    setInputHint(`${picked.length} halaman dipilih sesuai urutan (${summarizePageNumbers(picked)}).`)
    // For larger PDFs, focus straight on the selected pages so the user can reorder/rotate them without scrolling.
    if (pages.length > 12 && picked.length < pages.length) {
      setView('terpilih')
    }
  }

  /** Reorders either the whole list or just the selected subset while keeping unselected items intact. */
  function handleReorder(nextVisible: PageItem[]) {
    if (view === 'semua') {
      setPages(nextVisible)
      return
    }
    setPages((prev) => {
      const unselected = prev.filter((p) => !p.selected)
      return [...nextVisible, ...unselected]
    })
  }

  async function downloadSinglePdf() {
    if (!file || !selectedPages.length) return
    setWorking('pdf')
    setError('')
    try {
      const srcBytes = await file.arrayBuffer()
      const src = await PDFDocument.load(srcBytes)
      const out = await PDFDocument.create()
      const copied = await out.copyPages(
        src,
        selectedPages.map((p) => p.originalIndex),
      )
      copied.forEach((page, i) => {
        const extra = selectedPages[i].rotation
        if (extra) {
          const current = page.getRotation().angle
          page.setRotation(degrees((current + extra) % 360))
        }
        out.addPage(page)
      })
      const bytes = await out.save()
      const suffix = selectedPages.length === pages.length ? 'atur' : 'pilihan'
      saveAs(toBlob(bytes, 'application/pdf'), `${baseName(file.name)}-${suffix}.pdf`)
    } catch (err) {
      console.error(err)
      setError(friendlyPdfError(err, 'Gagal menyimpan PDF.'))
    } finally {
      setWorking(null)
    }
  }

  async function downloadSplitZip() {
    if (!file || !selectedPages.length) return
    setWorking('zip')
    setError('')
    try {
      const srcBytes = await file.arrayBuffer()
      const src = await PDFDocument.load(srcBytes)
      const zip = new JSZip()
      const stem = baseName(file.name)

      for (let i = 0; i < selectedPages.length; i++) {
        const item = selectedPages[i]
        const out = await PDFDocument.create()
        const [page] = await out.copyPages(src, [item.originalIndex])
        if (item.rotation) {
          const current = page.getRotation().angle
          page.setRotation(degrees((current + item.rotation) % 360))
        }
        out.addPage(page)
        const bytes = await out.save()
        zip.file(`${stem}-hal-${item.originalIndex + 1}.pdf`, bytes)
      }

      const blob = await zip.generateAsync({ type: 'blob' })
      saveAs(blob, `${stem}-pisah.zip`)
    } catch (err) {
      console.error(err)
      setError(friendlyPdfError(err, 'Gagal memisahkan halaman PDF.'))
    } finally {
      setWorking(null)
    }
  }

  const orderMap = useMemo(() => {
    const map = new Map<string, number>()
    selectedPages.forEach((p, idx) => map.set(p.id, idx + 1))
    return map
  }, [selectedPages])

  return (
    <ToolShell
      icon="organize-pdf"
      title="Atur & Pisah PDF"
      description="Pilih halaman tertentu dengan ketik nomor atau klik, atur urutan, putar, lalu simpan jadi 1 PDF atau pisah per halaman (.zip)."
    >
      {!file && (
        <Dropzone
          accept="application/pdf"
          onFiles={handleFiles}
          label="Klik atau drop file PDF di sini"
          hint="Cocok untuk ambil halaman tertentu, pisah halaman, putar, atau susun ulang"
        />
      )}

      {loading && <p className="mt-4 text-sm text-muted">Membuka PDF…</p>}
      <ErrorText>{error}</ErrorText>

      {file && pages.length > 0 && (
        <div className="space-y-5">
          <FileBar
            name={file.name}
            detail={
              renderedCount < pages.length
                ? `${pages.length} halaman · memuat pratinjau ${renderedCount}/${pages.length}`
                : `${pages.length} halaman · ${selectedPages.length} terpilih`
            }
            onChange={resetFile}
          />

          {/* Quick page-number selector */}
          <Panel className="space-y-3">
            <form onSubmit={applyPageSpec} className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
              <label className="block flex-1">
                <span className="text-sm font-medium">Pilih cepat dengan nomor halaman</span>
                <input
                  type="text"
                  value={pageInput}
                  onChange={(e) => {
                    setPageInput(e.target.value)
                    if (inputError) setInputError('')
                  }}
                  placeholder={`mis. 40, 70 atau 1-5, 12 (maks. ${pages.length})`}
                  autoComplete="off"
                  className="mt-1.5 min-h-11 w-full rounded-xl bg-ground px-3.5 text-sm outline-none ring-1 ring-ink/15 focus-visible:ring-2 focus-visible:ring-brand-500"
                />
              </label>
              <Button type="submit" disabled={!pageInput.trim()} className="shrink-0">
                Terapkan pilihan
              </Button>
            </form>

            {inputError ? (
              <p className="text-xs text-danger" role="alert">
                {inputError}
              </p>
            ) : inputHint ? (
              <p className="text-xs text-brand-700" role="status">
                {inputHint}
              </p>
            ) : (
              <p className="text-xs text-muted">
                Pisahkan dengan koma atau rentang tanda hubung. Urutan ketikan ikut dipakai (misalnya <code className="font-mono">70, 40</code> akan menaruh halaman 70 dulu, lalu 40).
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
              <button
                type="button"
                onClick={() => selectAll(true)}
                className="inline-flex min-h-8 items-center rounded-full bg-ground px-3 font-medium text-ink/80 ring-1 ring-ink/10 transition-colors hover:text-ink hover:ring-brand-500"
              >
                Pilih semua
              </button>
              <button
                type="button"
                onClick={() => selectAll(false)}
                className="inline-flex min-h-8 items-center rounded-full bg-ground px-3 font-medium text-ink/80 ring-1 ring-ink/10 transition-colors hover:text-ink hover:ring-brand-500"
              >
                Kosongkan
              </button>
              <button
                type="button"
                onClick={() => selectParity('ganjil')}
                className="inline-flex min-h-8 items-center rounded-full bg-ground px-3 font-medium text-ink/80 ring-1 ring-ink/10 transition-colors hover:text-ink hover:ring-brand-500"
              >
                Ganjil
              </button>
              <button
                type="button"
                onClick={() => selectParity('genap')}
                className="inline-flex min-h-8 items-center rounded-full bg-ground px-3 font-medium text-ink/80 ring-1 ring-ink/10 transition-colors hover:text-ink hover:ring-brand-500"
              >
                Genap
              </button>
              <button
                type="button"
                onClick={reverseOrder}
                className="inline-flex min-h-8 items-center rounded-full bg-ground px-3 font-medium text-ink/80 ring-1 ring-ink/10 transition-colors hover:text-ink hover:ring-brand-500"
              >
                Balik urutan
              </button>
              <button
                type="button"
                onClick={resetOrder}
                className="inline-flex min-h-8 items-center rounded-full bg-ground px-3 font-medium text-ink/80 ring-1 ring-ink/10 transition-colors hover:text-ink hover:ring-brand-500"
              >
                Urutan asli
              </button>
              <button
                type="button"
                disabled={!selectedPages.length}
                onClick={rotateAllSelected}
                className="inline-flex min-h-8 items-center rounded-full bg-ground px-3 font-medium text-ink/80 ring-1 ring-ink/10 transition-colors hover:text-ink hover:ring-brand-500 disabled:opacity-40"
              >
                Putar terpilih 90°
              </button>
            </div>
          </Panel>

          {/* Sticky action bar & view filter */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label="Filter tampilan halaman" className="inline-flex rounded-full bg-surface p-1 ring-1 ring-ink/10">
              <button
                type="button"
                onClick={() => setView('semua')}
                aria-pressed={view === 'semua'}
                className={`min-h-9 rounded-full px-3.5 text-xs font-medium tabular-nums transition-colors ${
                  view === 'semua' ? 'bg-ink text-ground' : 'text-muted hover:text-ink'
                }`}
              >
                Semua ({pages.length})
              </button>
              <button
                type="button"
                onClick={() => setView('terpilih')}
                aria-pressed={view === 'terpilih'}
                className={`min-h-9 rounded-full px-3.5 text-xs font-medium tabular-nums transition-colors ${
                  view === 'terpilih' ? 'bg-ink text-ground' : 'text-muted hover:text-ink'
                }`}
              >
                Terpilih ({selectedPages.length})
              </button>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <Button onClick={downloadSinglePdf} disabled={working !== null || !selectedPages.length}>
                {working === 'pdf' ? 'Menyimpan…' : `Simpan ${selectedPages.length} halaman (1 PDF)`}
              </Button>
              <Button
                variant="secondary"
                onClick={downloadSplitZip}
                disabled={working !== null || !selectedPages.length}
              >
                {working === 'zip' ? 'Memisahkan…' : `Pisah jadi ${selectedPages.length} file (.zip)`}
              </Button>
            </div>
          </div>

          {/* Pages grid */}
          {visiblePages.length === 0 ? (
            <Panel className="py-10 text-center">
              <p className="text-sm font-medium">Belum ada halaman yang dipilih.</p>
              <p className="mt-1 text-xs text-muted">Ketik nomor halaman di atas atau kembali ke tampilan semua halaman untuk memilih manual.</p>
              <Button variant="secondary" onClick={() => setView('semua')} className="mt-4">
                Tampilkan semua halaman
              </Button>
            </Panel>
          ) : (
            <div>
              <p className="mb-3 text-xs text-muted">
                Klik kartu untuk pilih atau batal pilih, seret ikon titik untuk ubah urutan, atau klik ikon putar di kanan bawah.
              </p>

              <SortableList
                items={visiblePages}
                onReorder={handleReorder}
                strategy="grid"
                className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-5"
                renderItem={(p, dragHandleProps) => {
                  const outputPos = orderMap.get(p.id)
                  return (
                    <div
                      className={`group relative overflow-hidden rounded-xl bg-surface transition-all ${
                        p.selected
                          ? 'ring-2 ring-brand-500'
                          : 'opacity-50 ring-1 ring-ink/10 hover:opacity-80'
                      }`}
                    >
                      <div className="absolute left-1.5 top-1.5 z-10">
                        <DragHandle {...dragHandleProps} />
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleSelect(p.id)}
                        aria-pressed={p.selected}
                        aria-label={`Halaman ${p.originalIndex + 1}${p.selected ? ', terpilih' : ', tidak dipilih'}`}
                        className={`absolute right-1.5 top-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-500 ${
                          p.selected
                            ? 'bg-brand-500 text-on-brand'
                            : 'bg-surface/90 text-muted ring-1 ring-ink/20 hover:ring-brand-500'
                        }`}
                      >
                        {p.selected ? '✓' : ''}
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleSelect(p.id)}
                        className="flex w-full items-center justify-center overflow-hidden bg-ink/[0.02] px-3 pb-3 pt-9 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-500"
                      >
                        {p.thumb ? (
                          <img
                            src={p.thumb}
                            alt={`Pratinjau halaman ${p.originalIndex + 1}`}
                            style={{ transform: `rotate(${p.rotation}deg)` }}
                            className="h-32 max-w-full rounded-sm object-contain shadow-xs transition-transform"
                          />
                        ) : (
                          <div className="flex h-32 w-24 items-center justify-center rounded-sm bg-ink/5 text-xs tabular-nums text-muted">
                            Hal. {p.originalIndex + 1}
                          </div>
                        )}
                      </button>

                      <div className="flex items-center justify-between gap-1 bg-ink/[0.04] px-2.5 py-1.5">
                        <div className="min-w-0 text-xs tabular-nums">
                          <span className="font-medium text-ink">Hal. {p.originalIndex + 1}</span>
                          {outputPos && outputPos !== p.originalIndex + 1 && (
                            <span className="ml-1 text-[11px] text-brand-700">(#{outputPos})</span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => rotate(p.id)}
                          aria-label={`Putar halaman ${p.originalIndex + 1} 90 derajat`}
                          title="Putar 90°"
                          className="rounded-full bg-surface/80 p-1 text-muted ring-1 ring-ink/10 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-500"
                        >
                          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-3.5 w-3.5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M13 7.5A5 5 0 1 1 10.5 3" />
                            <path strokeLinecap="round" strokeLinejoin="round" d="M13 3v4h-4" />
                          </svg>
                        </button>
                      </div>
                    </div>
                  )
                }}
              />
            </div>
          )}
        </div>
      )}
    </ToolShell>
  )
}
