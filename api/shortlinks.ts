import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

type ShortLinkRow = {
  slug: string
  target_url: string
  edit_token_hash: string
  clicks: number
  created_at: string
  updated_at: string
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,59}$/
const RANDOM_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
const MAX_URL_LEN = 2048
const RATE_LIMIT_PER_HOUR = 25

const RESERVED_SLUGS = new Set([
  'api',
  'admin',
  'auth',
  'login',
  'logout',
  'register',
  's',
  'go',
  'shortlink',
  'privasi',
  'tentang',
  'share',
  'assets',
  'robots',
  'sitemap',
  'manifest',
  'konversi',
  'compress',
  'qr-code',
  'pas-foto',
  'pasang-twibbon',
  'stretch-foto',
  'remove-background',
  'organize-pdf',
  'merge-pdf',
  'sign-pdf',
])

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' }

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE },
  })
}

function getEnv() {
  const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '')
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return null
  return { url, key }
}

function sbHeaders(key: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: key,
    'Content-Type': 'application/json',
    ...extra,
  }
  // Legacy JWT keys require Authorization: Bearer; new Supabase sb_secret_ keys fail if sent as Bearer JWT.
  if (!key.startsWith('sb_')) {
    headers.Authorization = `Bearer ${key}`
  }
  return headers
}

function diagnoseSupabaseError(status: number, bodyText: string): string {
  if (status === 401 || /invalid.*jwt|invalid api key/i.test(bodyText)) {
    return 'API key Supabase tidak valid. Pastikan pakai Secret key (sb_secret_...) atau legacy service_role key.'
  }
  if (status === 403 || /42501|row-level security/i.test(bodyText)) {
    return 'Akses ditolak RLS Supabase. Pastikan memakai Secret / service_role key (bukan publishable / anon key).'
  }
  if (status === 404 || /PGRST205|42P01|Could not find the table/i.test(bodyText)) {
    return 'Tabel short_links belum ditemukan di Supabase. Jalankan dulu sql/short_links.sql di SQL Editor.'
  }
  return `Gagal menyimpan shortlink ke database (Supabase HTTP ${status}).`
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function tokenMatches(rawToken: string, storedHash: string): boolean {
  if (!rawToken || storedHash.length !== 64) return false
  const a = Buffer.from(sha256(rawToken.trim()), 'hex')
  const b = Buffer.from(storedHash, 'hex')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function randomSlug(len = 6): string {
  const bytes = randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i++) {
    out += RANDOM_ALPHABET[bytes[i] % RANDOM_ALPHABET.length]
  }
  return out
}

function normalizeUrl(raw: unknown): { url?: string; error?: string } {
  if (typeof raw !== 'string') return { error: 'URL tujuan wajib diisi.' }
  let trimmed = raw.trim()
  if (!trimmed) return { error: 'URL tujuan wajib diisi.' }
  if (trimmed.length > MAX_URL_LEN) return { error: `URL terlalu panjang (maksimal ${MAX_URL_LEN} karakter).` }

  // Allow users to paste domain links like "forms.gle/abc" without typing https://
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    trimmed = `https://${trimmed}`
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { error: 'Format URL tidak valid. Contoh: https://contoh.com/halaman' }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: 'Hanya link http:// dan https:// yang diperbolehkan.' }
  }

  const host = parsed.hostname.toLowerCase()
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.local') || /^(127\.|10\.|0\.0\.0\.0|192\.168\.)/.test(host)) {
    return { error: 'Alamat URL lokal atau tidak valid tidak dapat diperpendek.' }
  }

  if (host === 'talifile.nfab.my.id' && parsed.pathname.startsWith('/s/')) {
    return { error: 'Tidak bisa memperpendek link pendek TaliFile sendiri.' }
  }

  return { url: parsed.toString() }
}

function normalizeSlug(raw: unknown): { slug?: string; error?: string } {
  if (raw === undefined || raw === null || raw === '') return { slug: undefined }
  if (typeof raw !== 'string') return { error: 'Format slug tidak valid.' }
  const cleaned = raw.trim().toLowerCase()
  if (!cleaned) return { slug: undefined }
  if (!SLUG_RE.test(cleaned)) {
    return { error: 'Slug harus 2 sampai 60 karakter, hanya huruf kecil, angka, tanda hubung (-), atau garis bawah (_).' }
  }
  if (RESERVED_SLUGS.has(cleaned)) {
    return { error: `Slug "${cleaned}" dicadangkan oleh sistem. Gunakan nama lain.` }
  }
  return { slug: cleaned }
}

function clientIpHash(request: Request): string {
  const fwd = request.headers.get('x-forwarded-for') ?? request.headers.get('x-real-ip') ?? 'unknown'
  const ip = fwd.split(',')[0]?.trim() || 'unknown'
  const salt = process.env.SHORTLINK_SALT ?? 'talifile-shortlink-v1'
  return sha256(`${ip}:${salt}`)
}

async function fetchRowBySlug(env: { url: string; key: string }, slug: string): Promise<ShortLinkRow | null> {
  const res = await fetch(
    `${env.url}/rest/v1/short_links?slug=eq.${encodeURIComponent(slug)}&select=slug,target_url,edit_token_hash,clicks,created_at,updated_at&limit=1`,
    { headers: sbHeaders(env.key) },
  )
  if (!res.ok) throw new Error(`Supabase read error (${res.status})`)
  const rows = (await res.json()) as ShortLinkRow[]
  return rows[0] ?? null
}

async function isRateLimited(env: { url: string; key: string }, ipHash: string): Promise<boolean> {
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const res = await fetch(
    `${env.url}/rest/v1/short_links?creator_ip_hash=eq.${encodeURIComponent(ipHash)}&created_at=gte.${encodeURIComponent(since)}&select=slug`,
    { method: 'HEAD', headers: sbHeaders(env.key, { Prefer: 'count=exact' }) },
  )
  if (!res.ok) return false
  const range = res.headers.get('content-range') ?? ''
  const total = Number(range.split('/')[1])
  return Number.isFinite(total) && total >= RATE_LIMIT_PER_HOUR
}

/** GET /api/shortlinks?slug=xxx (optional header x-edit-token to verify ownership) */
export async function GET(request: Request): Promise<Response> {
  const env = getEnv()
  if (!env) return json({ error: 'Server shortlink belum dikonfigurasi.' }, 503)

  const url = new URL(request.url)
  const slugCheck = normalizeSlug(url.searchParams.get('slug') ?? '')
  if (slugCheck.error || !slugCheck.slug) {
    return json({ error: slugCheck.error ?? 'Parameter slug wajib diisi.' }, 400)
  }

  try {
    const row = await fetchRowBySlug(env, slugCheck.slug)
    if (!row) return json({ error: 'Shortlink tidak ditemukan.' }, 404)

    const token = request.headers.get('x-edit-token')
    if (token !== null) {
      if (!tokenMatches(token, row.edit_token_hash)) {
        return json({ error: 'Kode edit tidak cocok untuk link ini.' }, 403)
      }
    }

    return json({
      slug: row.slug,
      targetUrl: row.target_url,
      clicks: row.clicks,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })
  } catch (err) {
    console.error('[shortlinks GET]', err)
    return json({ error: 'Gagal mengambil data shortlink.' }, 500)
  }
}

/** POST /api/shortlinks -> create a new editable short link */
export async function POST(request: Request): Promise<Response> {
  const env = getEnv()
  if (!env) return json({ error: 'Server shortlink belum dikonfigurasi (env Supabase belum diisi).' }, 503)

  let body: { url?: unknown; slug?: unknown }
  try {
    body = (await request.json()) as { url?: unknown; slug?: unknown }
  } catch {
    return json({ error: 'Body permintaan tidak valid.' }, 400)
  }

  const urlCheck = normalizeUrl(body.url)
  if (urlCheck.error || !urlCheck.url) return json({ error: urlCheck.error }, 400)

  const slugCheck = normalizeSlug(body.slug)
  if (slugCheck.error) return json({ error: slugCheck.error }, 400)

  try {
    const ipHash = clientIpHash(request)
    if (await isRateLimited(env, ipHash)) {
      return json({ error: 'Terlalu banyak pembuatan link dalam 1 jam terakhir. Coba lagi nanti.' }, 429)
    }

    const editToken = randomBytes(12).toString('base64url')
    const editTokenHash = sha256(editToken)
    const customSlug = slugCheck.slug
    const attempts = customSlug ? 1 : 5

    for (let i = 0; i < attempts; i++) {
      const candidate = customSlug ?? randomSlug(6)
      const res = await fetch(`${env.url}/rest/v1/short_links`, {
        method: 'POST',
        headers: sbHeaders(env.key, { Prefer: 'return=representation' }),
        body: JSON.stringify({
          slug: candidate,
          target_url: urlCheck.url,
          edit_token_hash: editTokenHash,
          creator_ip_hash: ipHash,
        }),
      })

      if (res.status === 409) {
        if (customSlug) return json({ error: `Slug "${customSlug}" sudah dipakai orang lain. Coba nama lain.` }, 409)
        continue
      }

      if (!res.ok) {
        const text = await res.text()
        if (res.status === 400 && /duplicate key|23505/i.test(text)) {
          if (customSlug) return json({ error: `Slug "${customSlug}" sudah dipakai orang lain. Coba nama lain.` }, 409)
          continue
        }
        console.error('[shortlinks POST]', res.status, text)
        return json({ error: diagnoseSupabaseError(res.status, text) }, 500)
      }

      const created = ((await res.json()) as ShortLinkRow[])[0]
      return json(
        {
          slug: created.slug,
          targetUrl: created.target_url,
          clicks: created.clicks,
          createdAt: created.created_at,
          updatedAt: created.updated_at,
          editToken,
        },
        201,
      )
    }

    return json({ error: 'Gagal membuat slug unik, silakan coba lagi.' }, 500)
  } catch (err) {
    console.error('[shortlinks POST]', err)
    return json({ error: 'Terjadi kesalahan saat membuat shortlink.' }, 500)
  }
}

/** PATCH /api/shortlinks -> edit target URL and/or custom slug using the edit token */
export async function PATCH(request: Request): Promise<Response> {
  const env = getEnv()
  if (!env) return json({ error: 'Server shortlink belum dikonfigurasi.' }, 503)

  let body: { slug?: unknown; editToken?: unknown; newUrl?: unknown; newSlug?: unknown }
  try {
    body = (await request.json()) as { slug?: unknown; editToken?: unknown; newUrl?: unknown; newSlug?: unknown }
  } catch {
    return json({ error: 'Body permintaan tidak valid.' }, 400)
  }

  const slugCheck = normalizeSlug(body.slug)
  if (slugCheck.error || !slugCheck.slug) return json({ error: slugCheck.error ?? 'Slug asal wajib diisi.' }, 400)

  if (typeof body.editToken !== 'string' || !body.editToken.trim()) {
    return json({ error: 'Kode edit wajib diisi.' }, 400)
  }

  const urlCheck = body.newUrl !== undefined ? normalizeUrl(body.newUrl) : null
  if (urlCheck?.error) return json({ error: urlCheck.error }, 400)

  const newSlugCheck = body.newSlug !== undefined ? normalizeSlug(body.newSlug) : null
  if (newSlugCheck?.error) return json({ error: newSlugCheck.error }, 400)

  try {
    const existing = await fetchRowBySlug(env, slugCheck.slug)
    if (!existing) return json({ error: 'Shortlink tidak ditemukan.' }, 404)

    if (!tokenMatches(body.editToken, existing.edit_token_hash)) {
      return json({ error: 'Kode edit tidak valid.' }, 403)
    }

    const patch: Record<string, string> = { updated_at: new Date().toISOString() }
    if (urlCheck?.url) patch.target_url = urlCheck.url
    if (newSlugCheck?.slug && newSlugCheck.slug !== existing.slug) patch.slug = newSlugCheck.slug

    const res = await fetch(`${env.url}/rest/v1/short_links?slug=eq.${encodeURIComponent(existing.slug)}`, {
      method: 'PATCH',
      headers: sbHeaders(env.key, { Prefer: 'return=representation' }),
      body: JSON.stringify(patch),
    })

    if (res.status === 409) {
      return json({ error: `Slug "${patch.slug}" sudah dipakai orang lain.` }, 409)
    }
    if (!res.ok) {
      const text = await res.text()
      if (/duplicate key|23505/i.test(text)) {
        return json({ error: `Slug "${patch.slug}" sudah dipakai orang lain.` }, 409)
      }
      console.error('[shortlinks PATCH]', res.status, text)
      return json({ error: 'Gagal menyimpan perubahan shortlink.' }, 500)
    }

    const updated = ((await res.json()) as ShortLinkRow[])[0]
    return json({
      slug: updated.slug,
      targetUrl: updated.target_url,
      clicks: updated.clicks,
      createdAt: updated.created_at,
      updatedAt: updated.updated_at,
    })
  } catch (err) {
    console.error('[shortlinks PATCH]', err)
    return json({ error: 'Terjadi kesalahan saat mengedit shortlink.' }, 500)
  }
}

/** DELETE /api/shortlinks -> delete a short link using the edit token */
export async function DELETE(request: Request): Promise<Response> {
  const env = getEnv()
  if (!env) return json({ error: 'Server shortlink belum dikonfigurasi.' }, 503)

  let body: { slug?: unknown; editToken?: unknown }
  try {
    body = (await request.json()) as { slug?: unknown; editToken?: unknown }
  } catch {
    return json({ error: 'Body permintaan tidak valid.' }, 400)
  }

  const slugCheck = normalizeSlug(body.slug)
  if (slugCheck.error || !slugCheck.slug) return json({ error: slugCheck.error ?? 'Slug wajib diisi.' }, 400)
  if (typeof body.editToken !== 'string' || !body.editToken.trim()) {
    return json({ error: 'Kode edit wajib diisi.' }, 400)
  }

  try {
    const existing = await fetchRowBySlug(env, slugCheck.slug)
    if (!existing) return json({ error: 'Shortlink tidak ditemukan.' }, 404)

    if (!tokenMatches(body.editToken, existing.edit_token_hash)) {
      return json({ error: 'Kode edit tidak valid.' }, 403)
    }

    const res = await fetch(`${env.url}/rest/v1/short_links?slug=eq.${encodeURIComponent(existing.slug)}`, {
      method: 'DELETE',
      headers: sbHeaders(env.key),
    })
    if (!res.ok) {
      console.error('[shortlinks DELETE]', res.status, await res.text())
      return json({ error: 'Gagal menghapus shortlink.' }, 500)
    }

    return json({ deleted: true, slug: existing.slug })
  } catch (err) {
    console.error('[shortlinks DELETE]', err)
    return json({ error: 'Terjadi kesalahan saat menghapus shortlink.' }, 500)
  }
}
