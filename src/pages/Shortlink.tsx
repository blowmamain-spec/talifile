import { useEffect, useState } from 'react'
import ToolShell from '../components/ToolShell'
import { Button, ErrorText, Panel } from '../components/ui'
import { deliver } from '../lib/handoff'

type SavedLink = {
  slug: string
  targetUrl: string
  editToken: string
  clicks: number
  createdAt: string
  updatedAt: string
}

type ApiLink = {
  slug: string
  targetUrl: string
  clicks: number
  createdAt: string
  updatedAt: string
  editToken?: string
  error?: string
}

type Mode = 'buat' | 'impor'

const STORAGE_KEY = 'talifile:shortlinks:v1'

function loadSavedLinks(): SavedLink[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (x): x is SavedLink =>
        typeof x === 'object' &&
        x !== null &&
        typeof (x as SavedLink).slug === 'string' &&
        typeof (x as SavedLink).targetUrl === 'string' &&
        typeof (x as SavedLink).editToken === 'string',
    )
  } catch {
    return []
  }
}

function saveLinks(links: SavedLink[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(links))
  } catch {
    // ignore quota errors
  }
}

function extractSlug(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  const match = trimmed.match(/\/s\/([a-zA-Z0-9_-]+)/)
  if (match) return match[1].toLowerCase()
  return trimmed.replace(/^\/+/, '').toLowerCase()
}

function formatDateId(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }).format(d)
}

function shortUrlFor(slug: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://talifile.nfab.my.id'
  return `${origin}/s/${slug}`
}

function shortHostPrefix(): string {
  const host = typeof window !== 'undefined' ? window.location.host : 'talifile.nfab.my.id'
  return `${host}/s/`
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

function InlineQr({ slug }: { slug: string }) {
  const [dataUrl, setDataUrl] = useState('')
  const url = shortUrlFor(slug)

  useEffect(() => {
    const alive = { current: true }
    ;(async () => {
      const QRCode = (await import('qrcode')).default
      const img = await QRCode.toDataURL(url, { width: 512, margin: 2, color: { dark: '#16140f', light: '#ffffff' } })
      if (alive.current) setDataUrl(img)
    })().catch(() => {})
    return () => {
      alive.current = false
    }
  }, [url])

  async function downloadQr() {
    const QRCode = (await import('qrcode')).default
    const canvas = document.createElement('canvas')
    await QRCode.toCanvas(canvas, url, { width: 720, margin: 2, color: { dark: '#16140f', light: '#ffffff' } })
    canvas.toBlob((blob) => {
      if (blob) deliver(blob, `qr-${slug}.png`)
    }, 'image/png')
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-4 rounded-xl bg-ground p-3.5 ring-1 ring-ink/8">
      {dataUrl ? (
        <img src={dataUrl} alt={`QR Code untuk ${url}`} className="h-28 w-28 rounded-lg bg-white p-1.5 ring-1 ring-ink/10" />
      ) : (
        <div className="flex h-28 w-28 items-center justify-center rounded-lg bg-surface text-xs text-muted ring-1 ring-ink/10">
          Memuat QR…
        </div>
      )}
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-xs font-medium">QR Code Shortlink</p>
        <p className="break-all text-xs text-muted">{url}</p>
        <Button variant="secondary" onClick={() => void downloadQr()} className="!min-h-9 !px-3.5 !text-xs">
          Download QR (.png)
        </Button>
      </div>
    </div>
  )
}

export default function Shortlink() {
  const [mode, setMode] = useState<Mode>('buat')
  const [links, setLinks] = useState<SavedLink[]>(() => loadSavedLinks())

  // Create form
  const [targetUrl, setTargetUrl] = useState('')
  const [customSlug, setCustomSlug] = useState('')
  const [creating, setCreating] = useState(false)
  const [justCreated, setJustCreated] = useState<SavedLink | null>(null)

  // Import / edit from another device form
  const [importSlug, setImportSlug] = useState('')
  const [importToken, setImportToken] = useState('')
  const [importing, setImporting] = useState(false)

  // Per-item editing & UI state
  const [editingSlug, setEditingSlug] = useState<string | null>(null)
  const [editUrl, setEditUrl] = useState('')
  const [editNewSlug, setEditNewSlug] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [confirmDeleteSlug, setConfirmDeleteSlug] = useState<string | null>(null)
  const [deletingSlug, setDeletingSlug] = useState<string | null>(null)
  const [refreshingSlug, setRefreshingSlug] = useState<string | null>(null)
  const [qrSlug, setQrSlug] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState('')
  const [error, setError] = useState('')
  const [statusMsg, setStatusMsg] = useState('')

  useEffect(() => {
    saveLinks(links)
  }, [links])

  function flashCopied(key: string) {
    setCopiedKey(key)
    window.setTimeout(() => {
      setCopiedKey((cur) => (cur === key ? '' : cur))
    }, 1800)
  }

  async function handleCopy(text: string, key: string) {
    const ok = await copyText(text)
    if (ok) flashCopied(key)
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!targetUrl.trim()) return
    setCreating(true)
    setError('')
    setStatusMsg('')
    setJustCreated(null)

    try {
      const res = await fetch('/api/shortlinks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: targetUrl.trim(),
          slug: customSlug.trim() || undefined,
        }),
      })
      const data = (await res.json()) as ApiLink
      if (!res.ok) {
        setError(data.error ?? 'Gagal membuat shortlink.')
        return
      }
      const saved: SavedLink = {
        slug: data.slug,
        targetUrl: data.targetUrl,
        editToken: data.editToken ?? '',
        clicks: data.clicks ?? 0,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
      }
      setLinks((prev) => [saved, ...prev.filter((item) => item.slug !== saved.slug)])
      setJustCreated(saved)
      setTargetUrl('')
      setCustomSlug('')
    } catch {
      setError('Tidak bisa terhubung ke server shortlink. Pastikan koneksi internet aktif.')
    } finally {
      setCreating(false)
    }
  }

  async function handleImport(e: React.FormEvent) {
    e.preventDefault()
    const slug = extractSlug(importSlug)
    const token = importToken.trim()
    if (!slug || !token) {
      setError('Masukkan slug (atau link pendeknya) dan kode edit.')
      return
    }
    setImporting(true)
    setError('')
    setStatusMsg('')

    try {
      const res = await fetch(`/api/shortlinks?slug=${encodeURIComponent(slug)}`, {
        headers: { 'x-edit-token': token },
      })
      const data = (await res.json()) as ApiLink
      if (!res.ok) {
        setError(data.error ?? 'Gagal memverifikasi link dan kode edit.')
        return
      }
      const imported: SavedLink = {
        slug: data.slug,
        targetUrl: data.targetUrl,
        editToken: token,
        clicks: data.clicks ?? 0,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
      }
      setLinks((prev) => [imported, ...prev.filter((item) => item.slug !== imported.slug)])
      setImportSlug('')
      setImportToken('')
      setEditingSlug(imported.slug)
      setEditUrl(imported.targetUrl)
      setEditNewSlug(imported.slug)
      setStatusMsg(`Link /s/${imported.slug} berhasil dibuka. Kamu bisa langsung mengeditnya di bawah.`)
    } catch {
      setError('Tidak bisa terhubung ke server shortlink.')
    } finally {
      setImporting(false)
    }
  }

  function startEdit(item: SavedLink) {
    setError('')
    setStatusMsg('')
    setConfirmDeleteSlug(null)
    setEditingSlug(item.slug)
    setEditUrl(item.targetUrl)
    setEditNewSlug(item.slug)
  }

  async function saveEdit(item: SavedLink) {
    setSavingEdit(true)
    setError('')
    setStatusMsg('')
    try {
      const res = await fetch('/api/shortlinks', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: item.slug,
          editToken: item.editToken,
          newUrl: editUrl.trim(),
          newSlug: editNewSlug.trim() || item.slug,
        }),
      })
      const data = (await res.json()) as ApiLink
      if (!res.ok) {
        setError(data.error ?? 'Gagal menyimpan perubahan.')
        return
      }
      const updated: SavedLink = {
        ...item,
        slug: data.slug,
        targetUrl: data.targetUrl,
        clicks: data.clicks ?? item.clicks,
        updatedAt: data.updatedAt,
      }
      setLinks((prev) => prev.map((x) => (x.slug === item.slug ? updated : x)))
      if (justCreated?.slug === item.slug) setJustCreated(updated)
      if (qrSlug === item.slug) setQrSlug(updated.slug)
      setEditingSlug(null)
      setStatusMsg(`Perubahan pada /s/${updated.slug} tersimpan dan langsung aktif.`)
    } catch {
      setError('Gagal terhubung ke server saat menyimpan perubahan.')
    } finally {
      setSavingEdit(false)
    }
  }

  async function refreshStats(item: SavedLink) {
    setRefreshingSlug(item.slug)
    setError('')
    try {
      const res = await fetch(`/api/shortlinks?slug=${encodeURIComponent(item.slug)}`)
      const data = (await res.json()) as ApiLink
      if (!res.ok) {
        setError(data.error ?? 'Link ini tidak ditemukan di server.')
        return
      }
      setLinks((prev) =>
        prev.map((x) =>
          x.slug === item.slug
            ? { ...x, targetUrl: data.targetUrl, clicks: data.clicks, updatedAt: data.updatedAt }
            : x,
        ),
      )
    } catch {
      setError('Gagal menyegarkan statistik klik.')
    } finally {
      setRefreshingSlug(null)
    }
  }

  async function deleteLink(item: SavedLink) {
    setDeletingSlug(item.slug)
    setError('')
    setStatusMsg('')
    try {
      const res = await fetch('/api/shortlinks', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: item.slug, editToken: item.editToken }),
      })
      const data = (await res.json()) as { error?: string }
      if (!res.ok && res.status !== 404) {
        setError(data.error ?? 'Gagal menghapus link.')
        return
      }
      setLinks((prev) => prev.filter((x) => x.slug !== item.slug))
      if (justCreated?.slug === item.slug) setJustCreated(null)
      if (editingSlug === item.slug) setEditingSlug(null)
      if (qrSlug === item.slug) setQrSlug(null)
      setConfirmDeleteSlug(null)
      setStatusMsg(`Link /s/${item.slug} sudah dihapus.`)
    } catch {
      setError('Gagal terhubung ke server saat menghapus link.')
    } finally {
      setDeletingSlug(null)
    }
  }

  const prefix = shortHostPrefix()

  return (
    <ToolShell
      icon="shortlink"
      title="Shortlink"
      description="Perpendek link dengan custom slug dan edit tujuan link kapan saja tanpa akun, seperti Bitly."
    >
      <div className="space-y-6">
        <Panel className="border-l-4 border-l-brand-500 text-xs leading-relaxed text-muted sm:text-sm">
          <strong className="font-medium text-ink">Catatan privasi:</strong> Khusus tool Shortlink, URL tujuan dan slug disimpan di server database agar link pendek bisa dibuka orang lain dan diedit kapan saja. Kode edit disimpan lokal di browser ini.
        </Panel>

        {/* Mode tabs: Create vs Edit from another device */}
        <div role="tablist" aria-label="Mode shortlink" className="inline-flex rounded-full bg-surface p-1 ring-1 ring-ink/10">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'buat'}
            onClick={() => {
              setMode('buat')
              setError('')
            }}
            className={`min-h-10 rounded-full px-4 text-sm font-medium transition-colors ${
              mode === 'buat' ? 'bg-ink text-ground' : 'text-muted hover:text-ink'
            }`}
          >
            Buat link baru
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'impor'}
            onClick={() => {
              setMode('impor')
              setError('')
            }}
            className={`min-h-10 rounded-full px-4 text-sm font-medium transition-colors ${
              mode === 'impor' ? 'bg-ink text-ground' : 'text-muted hover:text-ink'
            }`}
          >
            Edit dari perangkat lain
          </button>
        </div>

        {/* Form panel */}
        {mode === 'buat' ? (
          <Panel>
            <form onSubmit={handleCreate} className="space-y-4">
              <label className="block">
                <span className="text-sm font-medium">URL tujuan</span>
                <input
                  type="text"
                  inputMode="url"
                  required
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="https://docs.google.com/forms/..."
                  autoComplete="off"
                  className="mt-1.5 min-h-11 w-full rounded-xl bg-ground px-3.5 text-sm outline-none ring-1 ring-ink/15 focus-visible:ring-2 focus-visible:ring-brand-500"
                />
              </label>

              <label className="block">
                <span className="text-sm font-medium">
                  Custom slug <span className="font-normal text-muted">(opsional)</span>
                </span>
                <div className="mt-1.5 flex items-stretch overflow-hidden rounded-xl bg-ground ring-1 ring-ink/15 focus-within:ring-2 focus-within:ring-brand-500">
                  <span className="flex shrink-0 items-center border-r border-ink/10 bg-ink/[0.04] px-3 text-xs font-medium text-muted sm:text-sm">
                    {prefix}
                  </span>
                  <input
                    type="text"
                    value={customSlug}
                    onChange={(e) => setCustomSlug(e.target.value.replace(/\s+/g, '-'))}
                    placeholder="daftar-panitia (kosongkan = acak)"
                    maxLength={60}
                    autoComplete="off"
                    className="min-h-11 min-w-0 flex-1 bg-transparent px-3 text-sm outline-none"
                  />
                </div>
                <span className="mt-1 block text-xs text-muted">
                  Gunakan huruf kecil, angka, tanda hubung (-), atau garis bawah (_).
                </span>
              </label>

              <Button type="submit" disabled={creating || !targetUrl.trim()}>
                {creating ? 'Membuat link…' : 'Buat shortlink'}
              </Button>
            </form>
          </Panel>
        ) : (
          <Panel>
            <form onSubmit={handleImport} className="space-y-4">
              <p className="text-sm text-muted">
                Punya shortlink yang dibuat di HP atau laptop lain? Masukkan link pendek (atau slug-nya) dan kode edit untuk mengelolanya di sini.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className="text-sm font-medium">Link pendek atau slug</span>
                  <input
                    type="text"
                    required
                    value={importSlug}
                    onChange={(e) => setImportSlug(e.target.value)}
                    placeholder="daftar-panitia atau https://.../s/daftar-panitia"
                    autoComplete="off"
                    className="mt-1.5 min-h-11 w-full rounded-xl bg-ground px-3.5 text-sm outline-none ring-1 ring-ink/15 focus-visible:ring-2 focus-visible:ring-brand-500"
                  />
                </label>
                <label className="block">
                  <span className="text-sm font-medium">Kode edit</span>
                  <input
                    type="text"
                    required
                    value={importToken}
                    onChange={(e) => setImportToken(e.target.value)}
                    placeholder="Tempel kode edit rahasia"
                    autoComplete="off"
                    className="mt-1.5 min-h-11 w-full rounded-xl bg-ground px-3.5 font-mono text-sm outline-none ring-1 ring-ink/15 focus-visible:ring-2 focus-visible:ring-brand-500"
                  />
                </label>
              </div>
              <Button type="submit" disabled={importing || !importSlug.trim() || !importToken.trim()}>
                {importing ? 'Memeriksa…' : 'Buka & edit link'}
              </Button>
            </form>
          </Panel>
        )}

        <ErrorText>{error}</ErrorText>
        {statusMsg && (
          <p className="text-sm text-brand-700" role="status">
            {statusMsg}
          </p>
        )}

        {/* Highlight card for newly created shortlink */}
        {justCreated && (
          <Panel className="space-y-3 ring-2 ring-brand-500">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="rounded-full bg-brand-500/14 px-2.5 py-0.5 text-xs font-semibold text-brand-700">
                Shortlink siap dipakai
              </span>
              <button
                type="button"
                onClick={() => setJustCreated(null)}
                className="text-xs text-muted hover:text-ink"
              >
                Tutup
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-ground px-3.5 py-3 ring-1 ring-ink/10">
              <a
                href={shortUrlFor(justCreated.slug)}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all font-display text-base font-semibold text-brand-700 underline decoration-brand-500/40 underline-offset-4 hover:decoration-brand-600"
              >
                {shortUrlFor(justCreated.slug)}
              </a>
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => void handleCopy(shortUrlFor(justCreated.slug), `new-url-${justCreated.slug}`)}
                  className="!min-h-9 !px-3.5 !text-xs"
                >
                  {copiedKey === `new-url-${justCreated.slug}` ? 'Tersalin!' : 'Salin link'}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setQrSlug(qrSlug === justCreated.slug ? null : justCreated.slug)}
                  className="!min-h-9 !px-3.5 !text-xs"
                >
                  {qrSlug === justCreated.slug ? 'Tutup QR' : 'QR Code'}
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-ground/70 px-3.5 py-2.5 text-xs ring-1 ring-ink/8">
              <div className="min-w-0">
                <span className="text-muted">Kode edit rahasia: </span>
                <code className="break-all font-mono font-semibold text-ink">{justCreated.editToken}</code>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy(justCreated.editToken, `new-tok-${justCreated.slug}`)}
                className="shrink-0 font-medium text-brand-700 underline underline-offset-4 hover:text-ink"
              >
                {copiedKey === `new-tok-${justCreated.slug}` ? 'Kode tersalin!' : 'Salin kode edit'}
              </button>
            </div>
            <p className="text-xs text-muted">
              Simpan kode edit di atas kalau nanti ingin mengedit link ini dari HP atau laptop lain. Di browser ini, kode sudah tersimpan otomatis di daftar bawah.
            </p>
          </Panel>
        )}

        {/* Saved links list */}
        <section aria-labelledby="judul-daftar-link" className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="judul-daftar-link" className="text-base font-semibold tracking-tight">
              Link buatanmu di perangkat ini ({links.length})
            </h2>
          </div>

          {links.length === 0 ? (
            <Panel className="py-8 text-center text-sm text-muted">
              Belum ada shortlink yang disimpan di browser ini. Buat link baru di atas atau impor dengan kode edit.
            </Panel>
          ) : (
            <ul className="space-y-3">
              {links.map((item) => {
                const url = shortUrlFor(item.slug)
                const isEditing = editingSlug === item.slug
                const isConfirmDelete = confirmDeleteSlug === item.slug
                return (
                  <li key={item.slug} className="rounded-2xl bg-surface p-4 ring-1 ring-ink/10">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="break-all font-display text-base font-semibold text-ink underline decoration-brand-500/50 underline-offset-4 hover:text-brand-700"
                        >
                          {prefix}
                          {item.slug}
                        </a>
                        <p className="mt-1 truncate text-xs text-muted" title={item.targetUrl}>
                          → {item.targetUrl}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted">
                          <span>{item.clicks} klik</span>
                          {item.updatedAt && <span>Diperbarui {formatDateId(item.updatedAt)}</span>}
                          <button
                            type="button"
                            disabled={refreshingSlug === item.slug}
                            onClick={() => void refreshStats(item)}
                            className="underline underline-offset-4 hover:text-ink disabled:opacity-50"
                          >
                            {refreshingSlug === item.slug ? 'Menyegarkan…' : 'Segarkan klik'}
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          variant="secondary"
                          onClick={() => void handleCopy(url, `url-${item.slug}`)}
                          className="!min-h-9 !px-3 !text-xs"
                        >
                          {copiedKey === `url-${item.slug}` ? 'Tersalin!' : 'Salin'}
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() => (isEditing ? setEditingSlug(null) : startEdit(item))}
                          className="!min-h-9 !px-3 !text-xs"
                        >
                          {isEditing ? 'Tutup' : 'Edit'}
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() => setQrSlug(qrSlug === item.slug ? null : item.slug)}
                          className="!min-h-9 !px-3 !text-xs"
                        >
                          QR
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() => void handleCopy(item.editToken, `tok-${item.slug}`)}
                          className="!min-h-9 !px-3 !text-xs"
                        >
                          {copiedKey === `tok-${item.slug}` ? 'Kode tersalin!' : 'Kode edit'}
                        </Button>
                        {isConfirmDelete ? (
                          <Button
                            variant="danger"
                            disabled={deletingSlug === item.slug}
                            onClick={() => void deleteLink(item)}
                            className="!min-h-9 !px-3 !text-xs"
                          >
                            {deletingSlug === item.slug ? 'Menghapus…' : 'Yakin hapus?'}
                          </Button>
                        ) : (
                          <Button
                            variant="danger"
                            onClick={() => setConfirmDeleteSlug(item.slug)}
                            className="!min-h-9 !px-3 !text-xs"
                          >
                            Hapus
                          </Button>
                        )}
                      </div>
                    </div>

                    {qrSlug === item.slug && <InlineQr slug={item.slug} />}

                    {isEditing && (
                      <div className="mt-4 space-y-3 border-t border-ink/10 pt-4">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <label className="block">
                            <span className="text-xs font-medium text-muted">URL tujuan baru</span>
                            <input
                              type="text"
                              inputMode="url"
                              value={editUrl}
                              onChange={(e) => setEditUrl(e.target.value)}
                              className="mt-1 min-h-10 w-full rounded-xl bg-ground px-3 text-sm outline-none ring-1 ring-ink/15 focus-visible:ring-2 focus-visible:ring-brand-500"
                            />
                          </label>
                          <label className="block">
                            <span className="text-xs font-medium text-muted">Slug baru</span>
                            <div className="mt-1 flex items-stretch overflow-hidden rounded-xl bg-ground ring-1 ring-ink/15 focus-within:ring-2 focus-within:ring-brand-500">
                              <span className="flex shrink-0 items-center border-r border-ink/10 bg-ink/[0.04] px-2.5 text-xs text-muted">
                                /s/
                              </span>
                              <input
                                type="text"
                                value={editNewSlug}
                                onChange={(e) => setEditNewSlug(e.target.value.replace(/\s+/g, '-'))}
                                maxLength={60}
                                className="min-h-10 min-w-0 flex-1 bg-transparent px-2.5 text-sm outline-none"
                              />
                            </div>
                          </label>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            disabled={savingEdit || !editUrl.trim()}
                            onClick={() => void saveEdit(item)}
                            className="!min-h-9 !px-4 !text-xs"
                          >
                            {savingEdit ? 'Menyimpan…' : 'Simpan perubahan'}
                          </Button>
                          <Button
                            variant="secondary"
                            onClick={() => setEditingSlug(null)}
                            className="!min-h-9 !px-4 !text-xs"
                          >
                            Batal
                          </Button>
                          <span className="text-xs text-muted">Perubahan langsung aktif di link pendeknya.</span>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </div>
    </ToolShell>
  )
}
