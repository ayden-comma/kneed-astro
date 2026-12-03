import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { requireAdmin } from '../../lib/requireAdmin';

export const prerender = false;

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB
// Hero loop videos: short, silent, already compressed for the web. The cap keeps a
// camera master (hundreds of MB) from ever becoming a home page background.
const MAX_VIDEO_BYTES = 12 * 1024 * 1024; // 12 MB

async function cloudinarySign(params: Record<string, string>, apiSecret: string): Promise<string> {
  const sorted = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&');
  const message = sorted + apiSecret;
  const encoded = new TextEncoder().encode(message);
  const hashBuf = await crypto.subtle.digest('SHA-1', encoded);
  return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export const POST: APIRoute = async ({ request }) => {
  const json = (body: object, status: number) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  // ── Auth ─────────────────────────────────────────────────────
  // Admins only. Every caller is an admin screen (bakeries, articles, campaigns);
  // this used to accept any signed-in member, which let anyone with an account
  // upload unlimited images into the kneed Cloudinary folder.
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.status === 401 ? 'Unauthorized' : 'Forbidden' }, auth.status);

  // ── Parse form ───────────────────────────────────────────────
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return json({ error: 'Invalid request body' }, 400);
  }

  // Field 'image' (the default) or 'video' (hero loop clips, MP4 only).
  const videoEntry = formData.get('video');
  const isVideo = videoEntry instanceof File;
  const entry = isVideo ? videoEntry : formData.get('image');
  if (!entry || !(entry instanceof File)) return json({ error: 'No file provided' }, 400);

  // ── Validate ─────────────────────────────────────────────────
  if (isVideo) {
    if (entry.type !== 'video/mp4') return json({ error: 'Only MP4 video files are allowed' }, 400);
    if (entry.size > MAX_VIDEO_BYTES) return json({ error: 'Video too large (max 12 MB). Export a short web loop, not the master.' }, 400);
  } else {
    if (!entry.type.startsWith('image/')) return json({ error: 'Only image files are allowed' }, 400);
    if (entry.size > MAX_BYTES) return json({ error: 'File too large (max 10 MB)' }, 400);
  }

  // ── Upload via Cloudinary REST API ───────────────────────────
  const cloudName = env.CLOUDINARY_CLOUD_NAME;
  const apiKey    = env.CLOUDINARY_API_KEY;
  const apiSecret = env.CLOUDINARY_API_SECRET;

  try {
    const timestamp = String(Math.floor(Date.now() / 1000));
    // use_filename keeps the uploaded file's (sanitised) name in the public ID
    // so naming conventions survive into delivery URLs; unique_filename appends
    // a short random suffix to avoid collisions between re-exports.
    const signParams = { folder: 'kneed', timestamp, unique_filename: 'true', use_filename: 'true' };
    const signature  = await cloudinarySign(signParams, apiSecret);

    const body = new FormData();
    body.append('file', entry);
    body.append('api_key', apiKey);
    body.append('timestamp', timestamp);
    body.append('folder', 'kneed');
    body.append('use_filename', 'true');
    body.append('unique_filename', 'true');
    body.append('signature', signature);

    const res = await fetch(
      `https://api.cloudinary.com/v1_1/${cloudName}/${isVideo ? 'video' : 'image'}/upload`,
      { method: 'POST', body },
    );

    if (!res.ok) {
      const err = await res.text();
      return json({ error: `Cloudinary error: ${err}` }, 502);
    }

    const data = await res.json() as { secure_url: string };
    return json({ url: data.secure_url }, 200);
  } catch {
    return json({ error: 'Upload failed' }, 500);
  }
};
