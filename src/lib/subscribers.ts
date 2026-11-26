// Who a broadcast goes to. Shared by the episode announcement and campaign sends.
//
// Two things this exists for:
//  1. Supabase returns at most 1,000 rows per request. The sends used to load
//     subscribers in one request, so past 1,000 subscribers the rest would silently
//     have been skipped. Everything here pages.
//  2. The "Subscribed, not members" audience (the join invite), matched the same way
//     as the admin Subscribers page: by the subscriber's user_id, or by email against
//     the login email of a current account.
//
// Server-only: needs the service-role client.
import type { SupabaseClient } from '@supabase/supabase-js';

export type Audience = 'all' | 'non_members';
export type Recipient = { email: string; unsubscribe_token: string };
type SubRow = Recipient & { user_id: string | null };

const PAGE = 1000;

export function parseAudience(v: unknown): Audience {
  return v === 'non_members' ? 'non_members' : 'all';
}

export async function loadRecipients(
  svc: SupabaseClient,
  audience: Audience = 'all',
): Promise<{ recipients: Recipient[]; error: string | null }> {
  const subs: SubRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await svc
      .from('email_subscribers')
      .select('email, unsubscribe_token, user_id')
      .eq('status', 'subscribed')
      .order('email', { ascending: true }) // stable order so pages never overlap or skip
      .range(from, from + PAGE - 1);
    if (error) return { recipients: [], error: error.message };
    subs.push(...((data ?? []) as SubRow[]));
    if (!data || data.length < PAGE) break;
  }

  const strip = (rows: SubRow[]): Recipient[] => rows.map(({ email, unsubscribe_token }) => ({ email, unsubscribe_token }));
  if (audience === 'all') return { recipients: strip(subs), error: null };

  // non_members. Fails CLOSED: if the member lookup errors we return an error rather
  // than fall back to everyone, so a join invite can never reach existing members.
  const memberIds = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await svc
      .from('profiles')
      .select('id')
      .is('deleted_at', null) // deleted accounts are anonymised in place; they are not members
      .range(from, from + PAGE - 1);
    if (error) return { recipients: [], error: 'member lookup failed: ' + error.message };
    for (const p of data ?? []) memberIds.add((p as { id: string }).id);
    if (!data || data.length < PAGE) break;
  }
  const memberEmails = new Set<string>();
  for (let page = 1; ; page++) {
    const { data, error } = await svc.auth.admin.listUsers({ page, perPage: PAGE });
    if (error) return { recipients: [], error: 'member lookup failed: ' + error.message };
    const users = data?.users ?? [];
    for (const u of users) if (u.email && memberIds.has(u.id)) memberEmails.add(u.email.toLowerCase());
    if (users.length < PAGE) break;
  }

  const nonMembers = subs.filter(s =>
    !(s.user_id && memberIds.has(s.user_id)) && !memberEmails.has(s.email.toLowerCase()));
  return { recipients: strip(nonMembers), error: null };
}
