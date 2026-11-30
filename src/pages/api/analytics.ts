import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { requireAdmin } from '../../lib/requireAdmin';

export const prerender = false;

async function getAccessToken(clientId: string, clientSecret: string, refreshToken: string): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) {
    throw new Error(`Token exchange failed: ${res.status}`);
  }
  const { access_token } = await res.json() as { access_token: string };
  return access_token;
}

async function runReport(propertyId: string, token: string, body: object) {
  const res = await fetch(
    `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GA API error ${res.status}: ${text}`);
  }
  return res.json();
}

export const GET: APIRoute = async ({ request }) => {
  const auth = await requireAdmin(request);
  if (!auth.ok) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: auth.status });

  const clientId     = env.GA_CLIENT_ID;
  const clientSecret = env.GA_CLIENT_SECRET;
  const refreshToken = env.GA_REFRESH_TOKEN;
  const propertyId   = env.GA_PROPERTY_ID;

  if (!clientId || !clientSecret || !refreshToken || !propertyId) {
    return new Response(JSON.stringify({ error: 'GA env vars not configured' }), { status: 500 });
  }

  let token: string;
  try {
    token = await getAccessToken(clientId, clientSecret, refreshToken);
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500 });
  }

  try {
    const [pageviews, topPages] = await Promise.all([
      runReport(propertyId, token, {
        dateRanges: [{ startDate: '28daysAgo', endDate: 'today' }],
        dimensions: [{ name: 'date' }],
        metrics: [{ name: 'screenPageViews' }],
        orderBys: [{ dimension: { dimensionName: 'date' } }],
      }),
      runReport(propertyId, token, {
        dateRanges: [{ startDate: '28daysAgo', endDate: 'today' }],
        dimensions: [{ name: 'pagePath' }],
        metrics: [{ name: 'screenPageViews' }, { name: 'averageSessionDuration' }],
        orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }],
        limit: 10,
      }),
    ]);

    // Extra reports for the admin Analytics page (added 2026-11-30). Each is optional:
    // if one fails it comes back as null and the page shows that panel as unavailable,
    // so a problem here can never take the page-view chart down with it.
    const range = [{ startDate: '28daysAgo', endDate: 'today' }];
    const optional = async (body: object) => {
      try { return await runReport(propertyId, token, body); }
      catch (e) { console.error('[analytics] optional report failed:', (e as Error).message); return null; }
    };
    const [totals, sources, films, signups] = await Promise.all([
      // Headline numbers.
      optional({ dateRanges: range, metrics: [{ name: 'activeUsers' }, { name: 'sessions' }, { name: 'screenPageViews' }] }),
      // Where visits came from, e.g. "instagram / social", "bakery / qr".
      optional({
        dateRanges: range,
        dimensions: [{ name: 'sessionSourceMedium' }],
        metrics: [{ name: 'sessions' }, { name: 'activeUsers' }],
        orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
        limit: 10,
      }),
      // Episode plays and completions, per page (events from src/scripts/filmAnalytics.ts).
      optional({
        dateRanges: range,
        dimensions: [{ name: 'pagePath' }, { name: 'eventName' }],
        metrics: [{ name: 'eventCount' }],
        dimensionFilter: { filter: { fieldName: 'eventName', inListFilter: { values: ['film_play', 'film_complete'] } } },
        limit: 200,
      }),
      // Newsletter sign-ups recorded by GA (only visitors who accepted cookies).
      optional({
        dateRanges: range,
        metrics: [{ name: 'eventCount' }],
        dimensionFilter: { filter: { fieldName: 'eventName', stringFilter: { value: 'newsletter_signup' } } },
      }),
    ]);

    return new Response(
      JSON.stringify({ pageviews, topPages, totals, sources, films, signups }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500 });
  }
};
