import type { APIRoute } from 'astro';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { env } from 'cloudflare:workers';
import { renderWelcomeEmail, renderWelcomeText, WELCOME_SUBJECT, WELCOME_FROM, WELCOME_REPLY_TO } from '../../emails/welcome';
import { GATE_ENABLED } from '../../config/features';
import { SITE_URL } from '../../lib/structuredData';

export const prerender = false;

const ALLOWED_FIELDS = new Set(['email', 'consent_source']);
const MAX_EMAIL = 254;
// 'episode_page' (EpisodeSignup.astro) needs the DB CHECK widened first:
// docs/migrations/2026-11-20-consent-source-episode-page.sql
const CONSENT_SOURCES = new Set(['homepage_form', 'signup_prompt', 'signup_form', 'episode_page']);

function isEmailish(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

type UpsertResult =
  | { status: 'inserted' | 'resurrected' | 'already'; unsubscribeToken: string | null }
  | { status: 'error'; message: string };

// Insert-then-resurrect against the lower(email) unique index. email must already
// be lowercased by the caller so the collision lookup (.eq) matches the stored row.
async function upsertSubscriber(
  svc: SupabaseClient,
  opts: { email: string; consentSource: string; ip: string | null; userId: string | null },
): Promise<UpsertResult> {
  const nowIso = new Date().toISOString();
  const base = {
    email:          opts.email,
    status:         'subscribed',
    consent_source: opts.consentSource,
    consent_at:     nowIso,
    ip_address:     opts.ip,
    user_id:        null as string | null,
  };

  let { data: insData, error: insErr } = await svc
    .from('email_subscribers')
    .insert({ ...base, user_id: opts.userId })
    .select('unsubscribe_token')
    .single();

  // Profile row may not exist yet (e.g. unconfirmed signup) → FK violation.
  // Retry without user_id so consent is still recorded; link can be backfilled later.
  if (insErr && insErr.code === '23503' && opts.userId) {
    console.warn('[newsletter-signup] user_id FK violation — retrying without it');
    ({ data: insData, error: insErr } = await svc
      .from('email_subscribers')
      .insert(base)
      .select('unsubscribe_token')
      .single());
  }

  if (!insErr) {
    return { status: 'inserted', unsubscribeToken: (insData as { unsubscribe_token?: string } | null)?.unsubscribe_token ?? null };
  }

  if (insErr.code === '23505') {
    // Already on the list. Resurrect only if unsubscribed; otherwise leave untouched.
    const { data: existing, error: selErr } = await svc
      .from('email_subscribers')
      .select('id, status, user_id, unsubscribe_token')
      .eq('email', opts.email)
      .maybeSingle();

    if (selErr || !existing) {
      console.error('[newsletter-signup] conflict but no row found:', selErr?.message);
      return { status: 'error', message: selErr?.message ?? 'Row not found after conflict' };
    }

    if (existing.status === 'unsubscribed') {
      const { error: updErr } = await svc
        .from('email_subscribers')
        .update({ status: 'subscribed', unsubscribed_at: null, consent_at: nowIso })
        .eq('id', existing.id);
      if (updErr) {
        console.error('[newsletter-signup] resurrect update failed:', updErr.message);
        return { status: 'error', message: updErr.message };
      }
      return { status: 'resurrected', unsubscribeToken: (existing as { unsubscribe_token?: string }).unsubscribe_token ?? null };
    }

    // Already subscribed. Narrow backfill only: if the row has no user_id and this
    // request carries a verified token, link the account. This is a link, not fresh
    // consent — status/consent_source/consent_at are untouched.
    if (opts.userId && !existing.user_id) {
      const { error: linkErr } = await svc
        .from('email_subscribers')
        .update({ user_id: opts.userId })
        .eq('id', existing.id);
      if (linkErr) console.error('[newsletter-signup] user_id backfill failed:', linkErr.message);
    }

    return { status: 'already', unsubscribeToken: null };
  }

  console.error('[newsletter-signup] insert failed:', insErr.message);
  return { status: 'error', message: insErr.message };
}

// Fire-and-forget welcome email via Resend — same pattern as submit-bakery.ts.
// Guarded on the API key; a failed or slow send is logged and never propagates.
async function sendWelcomeEmail(toEmail: string, unsubscribeUrl: string, oneClickUrl: string): Promise<void> {
  const resendKey = env.RESEND_API_KEY;
  if (!resendKey) {
    console.warn('[newsletter-signup] RESEND_API_KEY not set — welcome email skipped');
    return;
  }
  try {
    const emailRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from:     WELCOME_FROM,
        to:       toEmail,
        reply_to: WELCOME_REPLY_TO,
        subject:  WELCOME_SUBJECT,
        html:     renderWelcomeEmail(unsubscribeUrl),
        text:     renderWelcomeText(unsubscribeUrl),
        // One-click unsubscribe (RFC 8058), same as episode and campaign sends.
        headers: {
          'List-Unsubscribe':      `<${oneClickUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        // Click attribution in Admin, Analytics (read from the webhook payload's tags).
        tags: [
          { name: 'type',    value: 'welcome' },
          { name: 'variant', value: GATE_ENABLED ? 'prelaunch' : 'full' },
        ],
      }),
    });
    if (!emailRes.ok) {
      const errText = await emailRes.text();
      console.error('[newsletter-signup] Resend error', emailRes.status, errText);
    }
  } catch (emailErr) {
    console.error('[newsletter-signup] Resend threw:', emailErr instanceof Error ? emailErr.message : String(emailErr));
  }
}

export const POST: APIRoute = async ({ request }) => {
  const json = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  try {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';

    let body: Record<string, unknown>;
    try {
      body = await request.json() as Record<string, unknown>;
    } catch {
      return json(400, { error: 'Invalid JSON' });
    }

    // Reject unexpected fields
    const unexpected = Object.keys(body).filter(k => !ALLOWED_FIELDS.has(k));
    if (unexpected.length) {
      return json(400, { error: `Unexpected fields: ${unexpected.join(', ')}` });
    }

    const email = str(body.email).toLowerCase();
    const consentSource = str(body.consent_source) || 'homepage_form';

    if (!email) return json(400, { error: 'email is required' });
    if (email.length > MAX_EMAIL) return json(400, { error: `email must be ${MAX_EMAIL} characters or fewer` });
    if (!isEmailish(email)) return json(400, { error: 'Invalid email address' });
    if (!CONSENT_SOURCES.has(consentSource)) {
      return json(400, { error: 'Invalid consent_source' });
    }

    const serviceKey  = env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseUrl = import.meta.env.PUBLIC_SUPABASE_URL;
    if (!serviceKey) {
      console.error('[newsletter-signup] SUPABASE_SERVICE_ROLE_KEY not configured');
      return json(500, { error: 'Server configuration error' });
    }

    const serviceSupabase = createClient(supabaseUrl, serviceKey);

    // Optional bearer token → server-derived user_id. Never trust a browser-supplied
    // id. At email-confirmation signup there is no session yet, so this is often null;
    // the subscription is still recorded by email and the link backfilled later.
    let userId: string | null = null;
    const authHeader = request.headers.get('Authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (token) {
      const anonClient = createClient(
        import.meta.env.PUBLIC_SUPABASE_URL as string,
        import.meta.env.PUBLIC_SUPABASE_ANON_KEY as string,
      );
      const { data: { user } } = await anonClient.auth.getUser(token);
      if (user) userId = user.id;
    }

    // Rate limit: max 3 per IP per hour for anonymous requests, counted against
    // email_subscribers.ip_address. Skipped for authenticated (token-verified) opt-ins.
    // Fail open if the column/table is missing (countError non-null).
    if (!userId && ip !== 'unknown') {
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const { count, error: countError } = await serviceSupabase
        .from('email_subscribers')
        .select('id', { count: 'exact', head: true })
        .eq('ip_address', ip)
        .gte('created_at', oneHourAgo);

      if (!countError && count !== null && count >= 3) {
        return json(429, { error: 'Too many signups. Please try again in an hour.' });
      }
    }

    const result = await upsertSubscriber(serviceSupabase, {
      email,
      consentSource,
      ip: ip !== 'unknown' ? ip : null,
      userId,
    });

    if (result.status === 'error') {
      return json(500, { error: 'Failed to save signup. Please try again.' });
    }

    // Welcome email — only when the subscriber becomes newly active (fresh insert,
    // FK-retry insert, or resurrect). Never on the already-subscribed no-op or the
    // user_id-only backfill. Fire-and-forget: mirrors submit-bakery — a failed or slow
    // send is logged and never fails or blocks this response.
    if ((result.status === 'inserted' || result.status === 'resurrected') && result.unsubscribeToken) {
      // Canonical origin — matches the hardcoded kneed.tv CTAs inside welcome.ts,
      // so the unsubscribe link no longer points at a different host than the rest
      // of the email. See admin-campaign-send.ts for the cutover rationale.
      const origin = SITE_URL;
      const unsubscribeUrl = `${origin}/unsubscribe?token=${result.unsubscribeToken}`;
      const oneClickUrl = `${origin}/api/unsubscribe?token=${result.unsubscribeToken}`;
      await sendWelcomeEmail(email, unsubscribeUrl, oneClickUrl);
    }

    return json(200, { ok: true, already: result.status === 'already', resurrected: result.status === 'resurrected' });
  } catch (err) {
    console.error('[newsletter-signup] threw:', err instanceof Error ? err.message : String(err));
    return json(500, { error: 'Internal server error' });
  }
};
