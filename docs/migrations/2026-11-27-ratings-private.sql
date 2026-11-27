-- Ratings: stop the public reading who rated what.
-- Before: anyone could read every row of ratings (user_id, bakery_slug, rating).
-- After: a member can read only their own ratings; everyone gets totals through
-- rating_summary(slug), which returns an average and a count and nothing else.
-- Safe to run more than once. Run AFTER the matching code is live.

create or replace function public.rating_summary(p_slug text)
returns table (average numeric, rating_count bigint)
language sql
stable
security definer
set search_path = public
as $$
  select round(avg(rating)::numeric, 2), count(*)
  from public.ratings
  where bakery_slug = p_slug;
$$;

revoke all on function public.rating_summary(text) from public;
grant execute on function public.rating_summary(text) to anon, authenticated;

-- Replace every existing read rule on ratings with "own rows only".
do $$
declare p record;
begin
  for p in select policyname from pg_policies
           where schemaname = 'public' and tablename = 'ratings' and cmd = 'SELECT'
  loop
    execute format('drop policy %I on public.ratings', p.policyname);
  end loop;
end $$;

create policy "ratings: read own" on public.ratings
  for select to authenticated
  using (auth.uid() = user_id);

revoke select on public.ratings from anon;

-- Check: should list one SELECT rule ("ratings: read own") plus the existing write rules.
select policyname, cmd, roles from pg_policies
where schemaname = 'public' and tablename = 'ratings' order by cmd;
