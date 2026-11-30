import type { APIRoute } from 'astro';
import { createClient } from '@supabase/supabase-js';
import { env } from 'cloudflare:workers';
import { requireAdmin } from '../../lib/requireAdmin';
import { SITE_URL } from '../../lib/structuredData';
import { loadRecipients } from '../../lib/subscribers';
import {
  renderEpisodeEmail,
  renderEpisodeText,
  EPISODE_FROM,
  EPISODE_REPLY_TO,
  type EpisodeEmailData,
} from '../../emails/episode-alert';

export const prerender = false;

// audience 'new' = the catch-up send: only people who joined after this episode last
// went out. mode 'mark' records an episode as sent without emailing anyone (for when
// it went out another way, such as the launch-day campaign).
// mode 'history' returns the announce_log rows for one episode.
type Body = { bakeryId?: string; mode?: 'test' | 'live' | 'count' | 'preview' | 'mark' | 'history'; force?: boolean; audience?: 'all' | 'new' };

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const RESEND_BATCH_ENDPOINT = 'https://api.resend.com/emails/batch';
const BATCH_SIZE = 100;

// Optimise a Cloudinary delivery URL for email: always impose a 16:9 smart crop, stripping
// any existing leading transform (but preserving a v123 version segment and the public ID).
function emailImage(url: string): string {
  if (!url) return '';
  const TX = 'c_fill,g_auto,w_1200,h_675,q_auto,f_jpg';
  const marker = '/image/upload/';
  const i = url.indexOf(marker);
  if (i !== -1) {
    let after = url.slice(i + marker.length);
    // If a transform segment is already present, strip it (but never strip a version segment like v123).
    const firstSlash = after.indexOf('/');
    if (firstSlash !== -1) {
      const firstSeg = after.slice(0, firstSlash);
      const looksLikeTransform = /(^|,)(c|w|h|g|q|f|t|e|ar|dpr|b|bo|r|o|a|fl|l|u|x|y|z|co|pg)_/.test(firstSeg);
      const isVersion = /^v\d+$/.test(firstSeg);
      if (looksLikeTransform && !isVersion) {
        after = after.slice(firstSlash + 1);
      }
    }
    return url.slice(0, i + marker.length) + TX + '/' + after;
  }
  // Non-Cloudinary URL (e.g. an Unsplash/Pexels placeholder hotlink).
  // Cloudinary fetch delivery is restricted on this account, so a fetch-wrapped
  // URL would 401 and render as a broken image. Return the URL as-is instead:
  // uncropped but visible. Real images are uploaded to Cloudinary and are cropped
  // by the /image/upload/ branch above.
  if (/^https?:\/\//.test(url)) {
    return url;
  }
  return url;
}

export const POST: APIRoute = async ({ request }) => {
  const json = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  const auth = await requireAdmin(request);
  if (!auth.ok) return json(auth.status, { error: 'Unauthorized' });

  try {
    // ── Validate body ──────────────────────────────────────────────
    let body: Body;
    try {
      body = await request.json() as Body;
    } catch {
      return json(400, { error: 'Invalid JSON' });
    }
    const bakeryId = typeof body.bakeryId === 'string' ? body.bakeryId.trim() : '';
    const mode = body.mode;
    const force = body.force === true;
    const audience: 'all' | 'new' = body.audience === 'new' ? 'new' : 'all';
    if (mode !== 'test' && mode !== 'live' && mode !== 'count' && mode !== 'preview' && mode !== 'mark' && mode !== 'history') {
      return json(400, { error: "mode must be 'test', 'live', 'count', 'preview', 'mark' or 'history'" });
    }
    if ((mode === 'test' || mode === 'live' || mode === 'preview' || mode === 'mark' || mode === 'history') && !bakeryId) return json(400, { error: 'Missing bakeryId' });
    if (mode === 'count' && audience === 'new' && !bakeryId) return json(400, { error: 'Missing bakeryId' });

    // ── Config ─────────────────────────────────────────────────────
    const serviceKey  = env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseUrl = import.meta.env.PUBLIC_SUPABASE_URL;
    const resendKey   = env.RESEND_API_KEY;
    if (!serviceKey || !supabaseUrl || !resendKey) {
      console.error('[admin-send-announcement] missing config (service key / supabase url / resend key)');
      return json(500, { error: 'Server configuration error' });
    }

    const svc = createClient(supabaseUrl, serviceKey);

    // ── Fire-and-log Resend POST helper (single or batch); never throws ──
    async function resendPost(url: string, payload: unknown): Promise<boolean> {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errText = await res.text();
          console.error('[admin-send-announcement] Resend error', res.status, errText);
          return false;
        }
        return true;
      } catch (e) {
        console.error('[admin-send-announcement] Resend threw:', e instanceof Error ? e.message : String(e));
        return false;
      }
    }

    // ── History log (docs/migrations/2026-11-30-announce-log.sql) ───
    // Best-effort: a failed log write must never block or fail a send that has
    // already gone out, so it is logged to the console and swallowed.
    async function logSend(kind: 'all' | 'again' | 'new' | 'mark', recipientCount: number, failedBatches: number) {
      try {
        const { error } = await svc.from('announce_log').insert({
          bakery_id: bakeryId, kind, recipient_count: recipientCount, failed_batches: failedBatches,
          sent_by: auth.ok ? (auth.user.email ?? null) : null,
        });
        if (error) console.error('[admin-send-announcement] history log failed:', error.message);
      } catch (e) {
        console.error('[admin-send-announcement] history log threw:', e instanceof Error ? e.message : String(e));
      }
    }

    // ── HISTORY: the log for one episode, newest first ─────────────
    if (mode === 'history') {
      const { data: rows, error: histErr } = await svc
        .from('announce_log')
        .select('kind, recipient_count, failed_batches, sent_by, created_at')
        .eq('bakery_id', bakeryId)
        .order('created_at', { ascending: false })
        .limit(100);
      if (histErr) {
        console.error('[admin-send-announcement] history read failed:', histErr.message);
        return json(200, { ok: false, error: 'History is not available yet' });
      }
      return json(200, { ok: true, mode: 'history', history: rows ?? [] });
    }

    // ── Catch-up audience ──────────────────────────────────────────
    // Subscribed people who joined AFTER this episode last went out, minus anyone
    // Resend has already recorded a send to for this episode. The date rule does the
    // work; the send-record rule is a second guard against emailing someone twice.
    // Fails closed: any lookup error returns an error, never a wider list.
    type NewRecipient = { email: string; unsubscribe_token: string };
    async function loadNewRecipients(since: string): Promise<{ recipients: NewRecipient[]; error: string | null }> {
      const PAGE = 1000;
      const subs: NewRecipient[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await svc
          .from('email_subscribers')
          .select('email, unsubscribe_token')
          .eq('status', 'subscribed')
          .gt('created_at', since)
          .order('email', { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) return { recipients: [], error: error.message };
        subs.push(...((data ?? []) as NewRecipient[]));
        if (!data || data.length < PAGE) break;
      }
      if (subs.length === 0) return { recipients: [], error: null };
      const already = new Set<string>();
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await svc
          .from('email_events')
          .select('recipient')
          .eq('bakery_id', bakeryId)
          .in('event_type', ['sent', 'delivered'])
          .order('recipient', { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) return { recipients: [], error: 'send record lookup failed: ' + error.message };
        for (const r of data ?? []) already.add(String((r as { recipient: string | null }).recipient ?? '').toLowerCase());
        if (!data || data.length < PAGE) break;
      }
      return { recipients: subs.filter(s => !already.has(s.email.toLowerCase())), error: null };
    }

    // ── COUNT: subscriber count only (no send) ─────────────────────
    if (mode === 'count' && audience === 'new') {
      const { data: b, error: bErr } = await svc.from('bakeries_cms').select('announced_at').eq('id', bakeryId).single();
      if (bErr || !b) return json(404, { error: 'Episode not found' });
      if (!b.announced_at) return json(200, { ok: false, error: 'This episode has not been sent yet' });
      const { recipients: fresh, error: freshErr } = await loadNewRecipients(b.announced_at);
      if (freshErr) { console.error('[admin-send-announcement] catch-up count failed:', freshErr); return json(500, { ok: false, error: 'Failed to load subscribers' }); }
      return json(200, { ok: true, mode: 'count', subscriberCount: fresh.length, since: b.announced_at });
    }
    if (mode === 'count') {
      const { count } = await svc
        .from('email_subscribers')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'subscribed');
      return json(200, { ok: true, mode: 'count', subscriberCount: count ?? 0 });
    }

    // ── Load the bakery ────────────────────────────────────────────
    const { data: bakery, error: bakeryErr } = await svc
      .from('bakeries_cms')
      .select('name, slug, description, thumbnail, email_image_url, episode_number, published, announced_at')
      .eq('id', bakeryId)
      .single();

    if (bakeryErr) {
      console.error('[admin-send-announcement] bakery lookup failed:', bakeryErr.message);
      return json(404, { error: 'Episode not found' });
    }
    if (!bakery) return json(404, { error: 'Episode not found' });
    if (!bakery.published) return json(200, { ok: false, error: 'Episode is not published' });

    // Canonical origin, never request origin — see admin-campaign-send.ts.
    const origin = SITE_URL;
    const watchUrl = `${origin}/bakeries/${bakery.slug}`;
    const subject = `New episode: ${bakery.name}`;
    const baseData: Omit<EpisodeEmailData, 'unsubscribeUrl'> = {
      episodeNumber: bakery.episode_number ?? null,
      title:         bakery.name,
      blurb:         bakery.description ?? '',
      thumbnailUrl:  emailImage(bakery.email_image_url || bakery.thumbnail || ''),
      watchUrl,
    };

    // ── MARK: record the episode as sent without emailing anyone ───
    if (mode === 'mark') {
      if (bakery.announced_at) return json(200, { ok: false, alreadyAnnounced: true, announcedAt: bakery.announced_at });
      const { error: markErr } = await svc.from('bakeries_cms').update({ announced_at: new Date().toISOString() }).eq('id', bakeryId);
      if (markErr) { console.error('[admin-send-announcement] mark failed:', markErr.message); return json(500, { ok: false, error: 'Could not mark as sent' }); }
      await logSend('mark', 0, 0);
      return json(200, { ok: true, mode: 'mark' });
    }

    // ── PREVIEW: return rendered HTML only; sends nothing, touches nothing ──
    if (mode === 'preview') {
      return json(200, {
        ok: true,
        mode: 'preview',
        html: renderEpisodeEmail({ ...baseData, unsubscribeUrl: `${origin}/unsubscribe?token=preview` }),
      });
    }

    // ── TEST: one email to the acting admin ────────────────────────
    if (mode === 'test') {
      const to = auth.user.email;
      if (!to) return json(400, { ok: false, error: 'Your admin account has no email address for a test send' });
      const html = renderEpisodeEmail({ ...baseData, unsubscribeUrl: `${origin}/unsubscribe?token=preview` });
      const text = renderEpisodeText({ ...baseData, unsubscribeUrl: `${origin}/unsubscribe?token=preview` });
      const sent = await resendPost(RESEND_ENDPOINT, {
        from:     EPISODE_FROM,
        to,
        reply_to: EPISODE_REPLY_TO,
        subject,
        html,
        text,
        tags: [{ name: 'type', value: 'episode' }, { name: 'bakery_id', value: bakeryId }],
      });
      if (!sent) return json(502, { ok: false, mode: 'test', error: 'Test send failed' });
      return json(200, { ok: true, mode: 'test', sentTo: to });
    }

    // ── LIVE: broadcast ────────────────────────────────────────────
    // audience 'new' is the catch-up send and is only valid once the episode has gone
    // out; audience 'all' keeps the double-send guard.
    if (audience === 'new' && !bakery.announced_at) {
      return json(200, { ok: false, error: 'This episode has not been sent yet' });
    }
    if (audience === 'all' && bakery.announced_at && !force) {
      return json(200, { ok: false, alreadyAnnounced: true, announcedAt: bakery.announced_at });
    }

    // Paged loaders: a single request stops at 1,000 rows, which would have silently
    // skipped everyone past the first thousand subscribers.
    const { recipients, error: subsErr } = audience === 'new'
      ? await loadNewRecipients(bakery.announced_at as string)
      : await loadRecipients(svc, 'all');
    if (subsErr) {
      console.error('[admin-send-announcement] subscriber load failed:', subsErr);
      return json(500, { ok: false, error: 'Failed to load subscribers' });
    }

    const emailObjects = recipients.map((sub) => {
      // Visible in-email link → confirm page. One-click header → API endpoint (RFC 8058).
      const unsubscribeUrl = `${origin}/unsubscribe?token=${sub.unsubscribe_token}`;
      const oneClickUrl = `${origin}/api/unsubscribe?token=${sub.unsubscribe_token}`;
      return {
        from:     EPISODE_FROM,
        to:       sub.email,
        reply_to: EPISODE_REPLY_TO,
        subject,
        html:     renderEpisodeEmail({ ...baseData, unsubscribeUrl }),
        text:     renderEpisodeText({ ...baseData, unsubscribeUrl }),
        headers: {
          'List-Unsubscribe':      `<${oneClickUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        tags: [{ name: 'type', value: 'episode' }, { name: 'bakery_id', value: bakeryId }],
      };
    });

    if (emailObjects.length === 0) {
      return json(200, { ok: true, mode: 'live', recipientCount: 0, chunks: 0, failedChunks: 0 });
    }

    let chunks = 0;
    let failedChunks = 0;
    for (let i = 0; i < emailObjects.length; i += BATCH_SIZE) {
      const chunk = emailObjects.slice(i, i + BATCH_SIZE);
      chunks += 1;
      const ok = await resendPost(RESEND_BATCH_ENDPOINT, chunk);
      if (!ok) failedChunks += 1;
    }

    // Mark announced regardless of individual chunk outcomes so we don't re-blast.
    const { error: updErr } = await svc
      .from('bakeries_cms')
      .update({ announced_at: new Date().toISOString() })
      .eq('id', bakeryId);
    if (updErr) console.error('[admin-send-announcement] announced_at update failed:', updErr.message);

    await logSend(audience === 'new' ? 'new' : (bakery.announced_at ? 'again' : 'all'), recipients.length, failedChunks);

    return json(200, {
      ok: true,
      mode: 'live',
      recipientCount: recipients.length,
      chunks,
      failedChunks,
    });
  } catch (err) {
    console.error('[admin-send-announcement] threw:', err instanceof Error ? err.message : String(err));
    return json(500, { error: 'Internal server error' });
  }
};
