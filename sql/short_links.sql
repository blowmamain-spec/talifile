-- Skema Shortlink TaliFile untuk Supabase PostgreSQL
-- Jalankan sekali di Supabase Dashboard -> SQL Editor.

create table if not exists public.short_links (
  slug text primary key check (slug ~ '^[a-z0-9][a-z0-9_-]{1,59}$'),
  target_url text not null check (target_url ~ '^https?://'),
  edit_token_hash text not null check (length(edit_token_hash) = 64),
  clicks integer not null default 0 check (clicks >= 0),
  creator_ip_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_short_links_rate_limit
  on public.short_links (creator_ip_hash, created_at desc);

-- Kunci penuh dari akses anon/publik; semua akses melewati Vercel Serverless Functions (service_role).
alter table public.short_links enable row level security;

-- Atomic click counter untuk redirect /s/:slug
create or replace function public.increment_short_link_click(p_slug text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.short_links
  set clicks = clicks + 1
  where slug = p_slug;
$$;

revoke all on function public.increment_short_link_click(text) from public;
grant execute on function public.increment_short_link_click(text) to service_role;
