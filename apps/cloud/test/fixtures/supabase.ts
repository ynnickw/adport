import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { describe } from 'vitest';
import { db } from '@/lib/db';

export const describeDatabase = process.env.ADPORT_RUN_DATABASE_TESTS === '1' ? describe : describe.skip;

export const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });

export async function createTestUser(label: string) {
  const email = `${label}-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: 'Local-Test-Passw0rd!', email_confirm: true });
  if (error || !data.user) throw error ?? new Error('Could not create local test user');
  return { id: data.user.id, email };
}

/** Deletes the users and all their projects. An organization's default project has to go last. */
export async function deleteTestUsers(users: string[]) {
  if (!users.length) return;
  await db()`delete from public.organizations where created_by in ${db()(users)} and id <> organization_group_id`;
  await db()`delete from public.organizations where created_by in ${db()(users)}`;
  for (const user of users) await admin.auth.admin.deleteUser(user);
}
