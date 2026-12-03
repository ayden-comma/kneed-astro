/*
 * Cloudinary delivery transforms.
 *
 * Every CMS image URL should pass through cld() at render time so visitors
 * get an auto-format (AVIF/WebP), auto-quality file resized for its slot,
 * instead of the raw uploaded master.
 *
 * - Non-Cloudinary URLs (Unsplash placeholders, /images/*, YouTube thumbs)
 *   pass through untouched.
 * - Already-transformed Cloudinary URLs pass through untouched, so calling
 *   cld() twice is safe.
 * - c_limit never upscales: if the master is smaller than the slot width,
 *   the master's own size is served.
 * - An optional third argument takes a Cloudinary transform that runs BEFORE
 *   the delivery one, for the rare image that needs cropping or repositioning
 *   in its slot. It goes through here rather than being hand-written into the
 *   URL, so every image on the site is still a plain Cloudinary URL plus one
 *   cld() call, and there is one place to change how delivery works.
 *
 * Slot widths (retina-aware: ~2x the largest CSS rendering width):
 *   HERO  2560  full-bleed hero backgrounds / video posters
 *   BODY  2000  article & bakery body/gallery images
 *   CARD   960  film/bakery/story cards
 *   OG    1200  Open Graph / Twitter share image
 *   THUMB  400  map popups & sidebar thumbnails
 */

export const W = { HERO: 2560, BODY: 2000, CARD: 960, OG: 1200, THUMB: 400 };

const MARKER = '/image/upload/';

/**
 * @template {string | null | undefined} T
 * @param {T} url
 * @param {number} width one of the W slot widths (or any pixel width)
 * @param {string} [crop] optional Cloudinary transform applied before delivery,
 *   e.g. 'c_crop,x_0.02,y_0.40,w_0.76,h_0.60' to pull in on part of the frame
 * @returns {T} transformed URL, or the input untouched
 */
export function cld(url, width, crop) {
  if (!url || typeof url !== 'string') return url;
  if (url.indexOf('res.cloudinary.com') === -1) return url;
  const i = url.indexOf(MARKER);
  if (i === -1) return url;
  const rest = url.slice(i + MARKER.length);
  // Already carries a transform segment (e.g. "f_auto,..." or "c_fill,...")
  // — leave it alone. Version segments ("v12345/") are not transforms.
  const firstSeg = rest.split('/')[0];
  if (/^[a-z]+_/.test(firstSeg)) return url;
  const delivery = 'f_auto,q_auto,c_limit,w_' + width;
  const tx = crop ? crop + '/' + delivery : delivery;
  return /** @type {T} */ (url.slice(0, i + MARKER.length) + tx + '/' + rest);
}

const VIDEO_MARKER = '/video/upload/';

/**
 * First frame of a Cloudinary-hosted video, as a still image URL.
 *
 * Used as the hold image behind a hero loop video, so the still a visitor sees
 * while the video loads is exactly the frame the video starts on (no jump when
 * playback begins). Returns null for anything that is not a plain Cloudinary
 * video URL, so callers can fall back to the uploaded hero image.
 *
 * @param {string | null | undefined} url
 * @param {number} width one of the W slot widths
 * @returns {string | null}
 */
export function videoPoster(url, width) {
  if (!url || typeof url !== 'string') return null;
  if (url.indexOf('res.cloudinary.com') === -1) return null;
  const i = url.indexOf(VIDEO_MARKER);
  if (i === -1) return null;
  const rest = url.slice(i + VIDEO_MARKER.length).split('?')[0];
  // Leave already-transformed URLs alone rather than guess how to combine them.
  if (/^[a-z]+_/.test(rest.split('/')[0])) return null;
  if (!/\.(mp4|mov|webm)$/i.test(rest)) return null;
  const still = rest.replace(/\.(mp4|mov|webm)$/i, '.jpg');
  return url.slice(0, i + VIDEO_MARKER.length) + 'so_0,f_auto,q_auto,c_limit,w_' + width + '/' + still;
}
