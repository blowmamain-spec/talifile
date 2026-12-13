const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,59}$/

function notFoundHtml(slug: string) {
  const safeSlug = slug.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
  return `<!doctype html>
<html lang="id">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Link tidak ditemukan · TaliFile</title>
    <style>
      body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#faf8f5;color:#16140f;display:grid;place-items:center;min-height:100vh;padding:24px}
      @media(prefers-color-scheme:dark){body{background:#141311;color:#f1eee7}.card{background:#1d1c19;border-color:rgba(255,255,255,.12)}}
      .card{max-width:420px;width:100%;background:#fff;border:1px solid rgba(22,20,15,.12);border-radius:18px;padding:28px;text-align:center}
      h1{margin:0 0 8px;font-size:20px}
      p{margin:0 0 20px;font-size:14px;opacity:.72;line-height:1.5}
      code{font-family:ui-monospace,monospace;font-size:13px}
      a{display:inline-flex;align-items:center;justify-content:center;padding:10px 18px;border-radius:999px;background:#227a45;color:#fff;text-decoration:none;font-size:14px;font-weight:500}
    </style>
  </head>
  <body>
    <main class="card">
      <h1>Link pendek tidak ditemukan</h1>
      <p>Slug <code>/s/${safeSlug}</code> belum dibuat atau sudah dihapus oleh pembuatnya.</p>
      <a href="/shortlink">Buat shortlink di TaliFile</a>
    </main>
  </body>
</html>`
}

/** GET /api/go?slug=xxx (rewritten from /s/:slug) -> 302 redirect (no-store so edits take effect immediately) */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const slug = (url.searchParams.get('slug') ?? '').trim().toLowerCase()

  if (!SLUG_RE.test(slug)) {
    return new Response(notFoundHtml(slug || '?'), {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  }

  const sbUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '')
  const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!sbUrl || !sbKey) {
    return new Response('Shortlink service is not configured.', { status: 503 })
  }

  const headers: Record<string, string> = {
    apikey: sbKey,
    'Content-Type': 'application/json',
  }
  if (!sbKey.startsWith('sb_')) {
    headers.Authorization = `Bearer ${sbKey}`
  }

  try {
    const res = await fetch(
      `${sbUrl}/rest/v1/short_links?slug=eq.${encodeURIComponent(slug)}&select=target_url&limit=1`,
      { headers },
    )
    if (!res.ok) return new Response('Failed to look up shortlink.', { status: 502 })

    const rows = (await res.json()) as { target_url: string }[]
    const target = rows[0]?.target_url
    if (!target || !/^https?:\/\//i.test(target)) {
      return new Response(notFoundHtml(slug), {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      })
    }

    // Best-effort atomic click increment; do not fail redirect if analytics update errors.
    await fetch(`${sbUrl}/rest/v1/rpc/increment_short_link_click`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ p_slug: slug }),
    }).catch(() => {})

    return new Response(null, {
      status: 302,
      headers: {
        Location: target,
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    })
  } catch (err) {
    console.error('[go GET]', err)
    return new Response('Terjadi kesalahan saat membuka link.', { status: 500 })
  }
}
