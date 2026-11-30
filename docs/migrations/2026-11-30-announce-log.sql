-- Announce history: one row each time an episode email goes out from Admin > Announce
-- (to everyone, to new subscribers, or sent again) and each time an episode is
-- marked as sent without an email. Read and written only by the site's server code
-- (service role); row level security is on with no policies, so the public key and
-- logged-in members cannot read it.
-- Safe to run more than once.

create table if not exists public.announce_log (
  id              bigint generated always as identity primary key,
  bakery_id       uuid not null references public.bakeries_cms(id) on delete cascade,
  kind            text not null check (kind in ('all', 'again', 'new', 'mark')),
  recipient_count integer not null default 0,
  failed_batches  integer not null default 0,
  sent_by         text,
  created_at      timestamptz not null default now()
);

create index if not exists announce_log_bakery_idx on public.announce_log (bakery_id, created_at desc);

alter table public.announce_log enable row level security;
revoke all on public.announce_log from anon, authenticated;

-- Check: should return one row, with rls_on = true.
select relname as table_name, relrowsecurity as rls_on
from pg_class where oid = 'public.announce_log'::regclass;
