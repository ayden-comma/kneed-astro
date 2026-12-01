// Day-one launch scope. Flip a flag to false to make that section public again;
// its route, nav link and homepage block all return together.
export const HIDE_ARTICLES = true; // (K)NEED to Know
export const HIDE_MAP = true;      // Find Good Bread map

// Newsletter sign-up block at the end of each bakery story (EpisodeSignup.astro).
// OFF until Ayden approves the look and copy. Before setting true, run
// docs/migrations/2026-11-20-consent-source-episode-page.sql in Supabase.
export const SHOW_EPISODE_SIGNUP = false;

// Holding page. Set false at launch to retire the gate. Also switches the
// welcome email from the pre-launch version back to the full-site version.
export const GATE_ENABLED = false; // launched 1 December 2026
