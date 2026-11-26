// Age range for optional member demographics. Replaces date of birth (2026-11-26):
// we only ever need a bracket, and a bracket is far less sensitive to hold.
//
// What is stored (profiles.age_range, profiles.age_range_set_at): the bracket the
// member picked and when they picked it. Nothing else.
//
// AGEING. A stored bracket would go stale, so the CURRENT bracket is worked out when
// it is read: assume the member was at the middle of their bracket on the day they
// chose it, add the years since, and see which bracket that age falls in.
//   "25 to 34" chosen today  -> treated as 30 -> becomes "35 to 44" in five years.
// The middle is used, not the bottom, because it is right on average: someone who
// picks "25 to 34" is as likely to be 33 as 26. Starting everyone at the bottom would
// keep them in their old bracket for a full ten years and always run behind.
// This is an estimate by design. It is for audience totals, not for individuals.

export const AGE_RANGES = ['under-18', '18-24', '25-34', '35-44', '45-54', '55-64', '65+'] as const;
export type AgeRange = typeof AGE_RANGES[number];

export const AGE_RANGE_LABELS: Record<AgeRange, string> = {
  'under-18': 'Under 18',
  '18-24': '18 to 24',
  '25-34': '25 to 34',
  '35-44': '35 to 44',
  '45-54': '45 to 54',
  '55-64': '55 to 64',
  '65+': '65 or over',
};

// [first age in the bracket, first age NOT in it]. Accounts are 13+ (terms of use).
const BOUNDS: Record<AgeRange, [number, number]> = {
  'under-18': [13, 18],
  '18-24': [18, 25],
  '25-34': [25, 35],
  '35-44': [35, 45],
  '45-54': [45, 55],
  '55-64': [55, 65],
  '65+': [65, 200],
};

const YEAR_MS = 365.2425 * 24 * 60 * 60 * 1000;

export function isAgeRange(v: unknown): v is AgeRange {
  return typeof v === 'string' && (AGE_RANGES as readonly string[]).includes(v);
}

function rangeForAge(age: number): AgeRange {
  for (const r of AGE_RANGES) if (age < BOUNDS[r][1]) return r;
  return '65+';
}

/** The bracket the member is most likely in now, given what they chose and when. */
export function currentAgeRange(chosen: unknown, setAt: string | null | undefined, now: Date = new Date()): AgeRange | null {
  if (!isAgeRange(chosen)) return null;
  if (chosen === '65+') return '65+';
  const set = setAt ? new Date(setAt).getTime() : NaN;
  if (!isFinite(set)) return chosen; // no date on record: nothing to age from
  const years = Math.max(0, (now.getTime() - set) / YEAR_MS);
  const [lo, hi] = BOUNDS[chosen];
  return rangeForAge((lo + hi) / 2 + years);
}

export const GENDER_OPTIONS = ['Female', 'Male', 'Non-binary', 'I use a different term'] as const;
