import type { APIRoute } from 'astro';
import { supabase } from '../lib/supabase';
import { SITE_URL } from '../lib/structuredData';
import { HIDE_ARTICLES, HIDE_MAP } from '../config/features';

export const prerender = false;

// Dynamic sitemap. The site is server-rendered on Cloudflare, so the
// @astrojs/sitemap integration (build-time, prerendered routes only) cannot
// see the bakery and article slugs that live in Supabase. This endpoint
// queries them at request time instead.
//
// Launch behaviour needs no extra wiring: the coming-soon middleware 503s
// this route while the gate is on, and the HIDE_ARTICLES / HIDE_MAP flags
// below are the same ones that gate the routes themselves, so the sitemap
// can never list a URL that redirects.

const STATIC_ROUTES = [
  '/',
  '/bakeries',
  '/kneed-to-know',
  '/map',
  '/about',
  '/contact',
];

// Stamped when the site is built (astro.config.mjs). Static pages only change with
// a deploy, so the build date is their honest "last modified".
const BUILD_DATE: string = typeof __BUILD_DATE__ === 'string' ? __BUILD_DATE__ : '';

function urlTag(path: string, lastmod?: string | null): string {
  const loc = new URL(path, SITE_URL).href;
  const t = lastmod ? new Date(lastmod) : null;
  const mod = t && !Number.isNaN(t.getTime()) ? `<lastmod>${t.toISOString().slice(0, 10)}</lastmod>` : '';
  return `<url><loc>${loc}</loc>${mod}</url>`;
}

export const GET: APIRoute = async () => {
  const staticRoutes = STATIC_ROUTES.filter((p) => {
    if (HIDE_ARTICLES && p === '/kneed-to-know') return false;
    if (HIDE_MAP && p === '/map') return false;
    return true;
  });

  // Published bakeries with their last-edited time. If the timestamp columns are
  // ever unreadable the query is retried with slug alone, so the sitemap still
  // lists every episode (lastmod is optional in the protocol).
  type BakeryRow = { slug: string; updated_at?: string | null; published_at?: string | null };
  let bakeries: BakeryRow[] | null = null;
  {
    const full = await supabase
      .from('bakeries_cms')
      .select('slug, updated_at, published_at')
      .eq('published', true)
      .order('name');
    if (!full.error) bakeries = full.data as BakeryRow[] | null;
    else {
      const slim = await supabase.from('bakeries_cms').select('slug').eq('published', true).order('name');
      bakeries = slim.data as BakeryRow[] | null;
    }
  }
  // The newest episode edit also dates the pages that list episodes.
  const newestBakery = (bakeries ?? [])
    .map((b) => b.updated_at || b.published_at || '')
    .filter(Boolean)
    .sort()
    .pop() || null;
  const later = (a: string | null, b: string | null) => {
    const x = a ? new Date(a).toISOString().slice(0, 10) : '';
    const y = b ? new Date(b).toISOString().slice(0, 10) : '';
    return (x > y ? x : y) || null;
  };

  // Published articles, which do carry updated_at.
  const { data: articles } = HIDE_ARTICLES
    ? { data: [] as { slug: string; updated_at: string | null }[] }
    : await supabase
        .from('articles_cms')
        .select('slug, updated_at')
        .eq('published', true)
        .order('updated_at', { ascending: false });

  const entries = [
    ...staticRoutes.map((p) =>
      urlTag(p, p === '/' || p === '/bakeries' ? later(BUILD_DATE || null, newestBakery) : BUILD_DATE || null)
    ),
    ...(bakeries ?? []).map((b) => urlTag(`/bakeries/${b.slug}`, b.updated_at || b.published_at || null)),
    ...(articles ?? []).map((a: { slug: string; updated_at: string | null }) =>
      urlTag(`/kneed-to-know/${a.slug}`, a.updated_at)
    ),
  ];

  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    entries.join('') +
    '</urlset>';

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      // Regenerated at most hourly; bakery launches do not need to be
      // reflected within minutes.
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
