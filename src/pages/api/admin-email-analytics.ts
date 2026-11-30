import type { APIRoute } from 'astro';
import { createClient } from '@supabase/supabase-js';
import { env } from 'cloudflare:workers';
import { requireAdmin } from '../../lib/requireAdmin';

export const prerender = false;

type EventRow = {
  event_type: string;
  recipient: string | null;
  bakery_id: string | null;
  campaign_id: string | null;
  clicked_url: string | null;
  email_type: string | null;
  email_variant: string | null;
  email_subject?: string | null;
};

export const GET: APIRoute = async ({ request }) => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  const auth = await requireAdmin(request);
  if (!auth.ok) return json(auth.status, { error: 'Unauthorized' });

  try {
    const serviceKey  = env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseUrl = import.meta.env.PUBLIC_SUPABASE_URL;
    if (!serviceKey) return json(500, { error: 'Server configuration error' });
    const svc = createClient(supabaseUrl, serviceKey);

    // Attributable events carry a bakery_id (episode), a campaign_id (campaign), or a
    // type=welcome tag (the automatic welcome email). The welcome tag is read straight
    // from the stored webhook payload (raw.data.tags), so no extra column is needed.
    // Welcome sends are tagged from 2026-11-12; earlier welcomes were untagged.
    let { data: events, error: evErr } = await svc
      .from('email_events')
      .select('event_type, recipient, bakery_id, campaign_id, clicked_url, email_type:raw->data->tags->>type, email_variant:raw->data->tags->>variant, email_subject:raw->data->>subject')
      .or('bakery_id.not.is.null,campaign_id.not.is.null,raw->data->tags->>type.eq.welcome');
    if (evErr) {
      // Safety net: if the JSON-path filter is ever rejected, fall back to the original
      // episode + campaign query so the Analytics page still loads (welcome row missing).
      console.error('[admin-email-analytics] welcome-aware query failed, falling back:', evErr.message);
      ({ data: events, error: evErr } = await svc
        .from('email_events')
        .select('event_type, recipient, bakery_id, campaign_id, clicked_url')
        .or('bakery_id.not.is.null,campaign_id.not.is.null') as any);
    }
    if (evErr) {
      console.error('[admin-email-analytics] events load failed:', evErr.message);
      return json(500, { error: 'Failed to load events' });
    }

    const rows = (events ?? []) as EventRow[];

    // ── Aggregate in JS. Each broadcast is keyed by kind+id so episodes and campaigns
    //    never collide even in the unlikely event of a shared UUID. ──────────────────
    type Agg = {
      kind: 'episode' | 'campaign' | 'welcome';
      id: string;
      sent: number;
      delivered: number;
      bounced: number;
      clicked_total: number;
      clickedRecipients: Set<string>;
      linkCounts: Map<string, number>;
      // Subject line as Resend recorded it. Kept so a broadcast whose campaign or
      // bakery has since been deleted can still be shown by name.
      subject: string | null;
    };
    const byBroadcast = new Map<string, Agg>();

    for (const r of rows) {
      const kind: 'episode' | 'campaign' | 'welcome' =
        r.bakery_id ? 'episode' : r.campaign_id ? 'campaign' : 'welcome';
      const id = kind === 'welcome'
        ? `welcome-${r.email_variant === 'full' ? 'full' : 'prelaunch'}`
        : (r.bakery_id ?? r.campaign_id) as string | null;
      if (!id) continue;
      const key = `${kind}:${id}`;
      let a = byBroadcast.get(key);
      if (!a) {
        a = { kind, id, sent: 0, delivered: 0, bounced: 0, clicked_total: 0, clickedRecipients: new Set(), linkCounts: new Map(), subject: null };
        byBroadcast.set(key, a);
      }
      if (!a.subject && r.email_subject) a.subject = r.email_subject;
      switch (r.event_type) {
        case 'sent':      a.sent++; break;
        case 'delivered': a.delivered++; break;
        case 'bounced':   a.bounced++; break;
        case 'clicked':
          a.clicked_total++;
          if (r.recipient) a.clickedRecipients.add(r.recipient);
          if (r.clicked_url) a.linkCounts.set(r.clicked_url, (a.linkCounts.get(r.clicked_url) ?? 0) + 1);
          break;
      }
    }

    // ── Join to bakeries_cms (episode name + number) and campaigns (subject) ──
    const aggs = [...byBroadcast.values()];
    const bakeryIds   = aggs.filter(a => a.kind === 'episode').map(a => a.id);
    const campaignIds = aggs.filter(a => a.kind === 'campaign').map(a => a.id);

    const bakeryMeta = new Map<string, { name: string | null; episode_number: number | null }>();
    if (bakeryIds.length > 0) {
      const { data: bakeries, error: bErr } = await svc
        .from('bakeries_cms')
        .select('id, name, episode_number')
        .in('id', bakeryIds);
      if (bErr) {
        console.error('[admin-email-analytics] bakery meta load failed:', bErr.message);
        return json(500, { error: 'Failed to load bakery metadata' });
      }
      for (const b of (bakeries ?? []) as any[]) bakeryMeta.set(b.id as string, { name: b.name ?? null, episode_number: b.episode_number ?? null });
    }

    const campaignMeta = new Map<string, { subject: string | null }>();
    if (campaignIds.length > 0) {
      const { data: camps, error: cErr } = await svc
        .from('campaigns')
        .select('id, subject')
        .in('id', campaignIds);
      if (cErr) {
        console.error('[admin-email-analytics] campaign meta load failed:', cErr.message);
        return json(500, { error: 'Failed to load campaign metadata' });
      }
      for (const c of (camps ?? []) as any[]) campaignMeta.set(c.id as string, { subject: c.subject ?? null });
    }

    const broadcasts = aggs.map((a) => {
      const clicked_unique = a.clickedRecipients.size;
      const links = [...a.linkCounts.entries()]
        .map(([url, count]) => ({ url, count }))
        .sort((x, y) => y.count - x.count);
      // "deleted" = the campaign or bakery this was sent for no longer exists. Its name
      // then comes from the subject line stored with the send, when there is one.
      const deleted = a.kind === 'episode' ? !bakeryMeta.has(a.id)
        : a.kind === 'campaign' ? !campaignMeta.has(a.id)
        : false;
      const name = a.kind === 'episode'
        ? (bakeryMeta.get(a.id)?.name ?? a.subject ?? null)
        : a.kind === 'welcome'
          ? (a.id === 'welcome-full' ? 'Welcome email (automatic)' : 'Welcome email, pre-launch (automatic)')
          : (campaignMeta.get(a.id)?.subject ?? a.subject ?? null);
      const episode_number = a.kind === 'episode' ? (bakeryMeta.get(a.id)?.episode_number ?? null) : null;
      return {
        kind:               a.kind,
        id:                 a.id,
        name,
        deleted,
        episode_number,
        sent:               a.sent,
        delivered:          a.delivered,
        bounced:            a.bounced,
        clicked_unique,
        clicked_total:      a.clicked_total,
        click_through_rate: a.delivered > 0 ? clicked_unique / a.delivered : 0,
        links,
      };
    });

    return json(200, { broadcasts });
  } catch (err) {
    console.error('[admin-email-analytics] threw:', err instanceof Error ? err.message : String(err));
    return json(500, { error: 'Internal server error' });
  }
};
