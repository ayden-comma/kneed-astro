// One YouTube video's ID, from whatever was pasted into the admin's video box.
//
// Accepts a bare 11-character ID or any normal link to a single video
// (watch?v=, youtu.be/, /embed/, /shorts/, /live/). Returns null for anything
// else, including a channel link such as youtube.com/@kneedtv.
//
// Why it exists: the video box used to be trusted as-is, so a channel link saved
// there produced a Watch button that opened a broken player and wrote nonsense
// into the page's structured data. Every page that reads video_id goes through
// this, so a bad value now simply means "no video".
export function youtubeId(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  const ID = /^[A-Za-z0-9_-]{11}$/;
  if (ID.test(v)) return v;
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(v) ? v : 'https://' + v); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\./, '').toLowerCase();
  let id = '';
  if (host === 'youtu.be') {
    id = u.pathname.split('/')[1] ?? '';
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'music.youtube.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v') ?? '';
    else {
      const m = u.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/);
      id = m ? m[1] : '';
    }
  }
  return ID.test(id) ? id : null;
}
