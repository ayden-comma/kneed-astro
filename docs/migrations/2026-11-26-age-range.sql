-- 2026-11-26  Age range replaces date of birth in optional member demographics.
--
-- WHY: the Edit Profile form asked for a full date of birth. Analytics only needs a
-- bracket, and a bracket is far less sensitive to hold. The form now offers an age
-- range (and a fixed gender list). See src/lib/ageRange.ts for how a stored bracket
-- "ages" over time.
--
-- RUN: Supabase > SQL Editor. Any time; the site works before and after:
--   before: the Age dropdown is hidden on Edit Profile, everything else works.
--   after:  the Age dropdown appears.
-- Safe to run twice.
--
-- WHAT IT DOES
--   1. Adds profiles.age_range and profiles.age_range_set_at.
--   2. Lets signed-in members update those two columns on their own row. (Since the
--      October security fix members can only update a named list of columns.)
--   3. Converts any existing date of birth (only where the member gave consent) to
--      the matching bracket.
--   4. DELETES every stored date of birth. This cannot be undone. That is the point:
--      the privacy policy now says we do not hold dates of birth.

-- 1 ──────────────────────────────────────────────────────────────────────────────
alter table public.profiles add column if not exists age_range text;
alter table public.profiles add column if not exists age_range_set_at timestamptz;

alter table public.profiles drop constraint if exists profiles_age_range_check;
alter table public.profiles add constraint profiles_age_range_check
  check (age_range is null or age_range in ('under-18','18-24','25-34','35-44','45-54','55-64','65+'));

-- 2 ──────────────────────────────────────────────────────────────────────────────
grant update (age_range, age_range_set_at) on public.profiles to authenticated;

-- 3 ──────────────────────────────────────────────────────────────────────────────
-- age_range_set_at is back-dated so the bracket ages from the member's real age,
-- not from the middle of the bracket: set_at = the day they were at the bracket's
-- midpoint. (lib/ageRange.ts adds the years since set_at to the midpoint.)
with ages as (
  select id, extract(epoch from age(now(), date_of_birth::timestamptz)) / 31556952.0 as yrs
  from public.profiles
  where date_of_birth is not null and demographics_consent is true and age_range is null
), bracket as (
  select id, yrs,
    case when yrs < 18 then 'under-18' when yrs < 25 then '18-24' when yrs < 35 then '25-34'
         when yrs < 45 then '35-44'    when yrs < 55 then '45-54' when yrs < 65 then '55-64' else '65+' end as r,
    case when yrs < 18 then 15.5 when yrs < 25 then 21.5 when yrs < 35 then 30 when yrs < 45 then 40
         when yrs < 55 then 50   when yrs < 65 then 60   else null end as mid
  from ages
)
update public.profiles p
set age_range = b.r,
    age_range_set_at = case when b.mid is null then now()
                            else now() - make_interval(secs => ((b.yrs - b.mid) * 31556952.0)) end
from bracket b
where p.id = b.id;

-- 4 ──────────────────────────────────────────────────────────────────────────────
update public.profiles set date_of_birth = null where date_of_birth is not null;

-- CHECKS
-- Both new columns exist, and members can update them:
select column_name from information_schema.column_privileges
where table_name = 'profiles' and grantee = 'authenticated' and privilege_type = 'UPDATE'
  and column_name in ('age_range', 'age_range_set_at') order by 1;          -- expect 2 rows
-- No dates of birth left:
select count(*) as dates_of_birth_left from public.profiles where date_of_birth is not null;  -- expect 0
-- What was converted:
select age_range, count(*) from public.profiles where age_range is not null group by 1 order by 1;
