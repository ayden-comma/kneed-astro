-- 2026-11-20  Allow 'episode_page' as a newsletter sign-up source.
--
-- WHY: the new sign-up block at the end of each bakery story (EpisodeSignup.astro,
-- switched by SHOW_EPISODE_SIGNUP) records where the sign-up came from as
-- 'episode_page'. email_subscribers.consent_source has a CHECK constraint that only
-- allows the existing sources, so without this every sign-up from that block fails.
--
-- RUN: Supabase > SQL Editor, BEFORE setting SHOW_EPISODE_SIGNUP = true.
-- Safe to run twice. Changes no rows. Nothing else depends on it.
--
-- The existing constraint's name isn't recorded in the repo, so this finds any CHECK
-- on consent_source, drops it, and adds one named constraint. NOT VALID means old
-- rows aren't re-checked (new and changed rows are), so a legacy value in an old row
-- can't make this fail.

do $$
declare c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.email_subscribers'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%consent_source%'
  loop
    execute format('alter table public.email_subscribers drop constraint %I', c.conname);
  end loop;

  alter table public.email_subscribers
    add constraint email_subscribers_consent_source_check
    check (consent_source in ('homepage_form', 'signup_prompt', 'signup_form', 'episode_page'))
    not valid;
end $$;

-- Check: should list the one constraint, with episode_page in it.
select conname, pg_get_constraintdef(oid)
from pg_constraint
where conrelid = 'public.email_subscribers'::regclass and contype = 'c';

-- Optional: confirm no old row holds a value outside the list (expect 0 rows).
select consent_source, count(*)
from public.email_subscribers
where consent_source not in ('homepage_form', 'signup_prompt', 'signup_form', 'episode_page')
group by 1;
