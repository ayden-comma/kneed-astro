// Where to send someone after sign-in, taken from the ?next= part of the address.
// It must be a page on THIS site. Anyone can put anything in that part of a link,
// so a sign-in link could otherwise be used to bounce a visitor to another site
// straight after they log in (phishing).
//
// "Starts with / but not //" is not enough: browsers read "/\evil.com" the same as
// "//evil.com". So backslashes and control characters are refused outright, and the
// result is resolved against this site and must still be on it.
export function safeNext(raw: string | null | undefined): string {
  const v = raw || '/';
  if (!v.startsWith('/') || v.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(v)) return '/';
  try {
    const u = new URL(v, window.location.origin);
    return u.origin === window.location.origin ? u.pathname + u.search + u.hash : '/';
  } catch {
    return '/';
  }
}
