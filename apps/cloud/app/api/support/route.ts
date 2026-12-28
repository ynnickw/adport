import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { createFeedbackMessage, deliverSupportMessage } from '@/lib/support/support';
import { db } from '@/lib/db';
import { apiError, HttpError, noStoreJson, readInput } from '@/lib/http';
import { createClient } from '@/lib/supabase/server';
import { verifiedUser } from '@/lib/auth/saml';

const inputSchema = z.object({
  kind: z.enum(['support', 'feedback', 'bug']),
  subject: z.string().trim().min(3).max(160),
  message: z.string().trim().min(10).max(5000),
  pagePath: z.string().startsWith('/').max(500).optional(),
  website: z.string().max(0).optional(),
});

export async function POST(request: Request) {
  try {
    const input = await readInput(request, inputSchema, 'Enter a message of at least 10 characters.');
    const principal = await sessionPrincipal();
    const supabase = await createClient();
    const { data: auth } = await verifiedUser(supabase);
    if (!auth.user?.email) throw new HttpError('Authentication required.', 401);
    const organizationRows = await db()<Array<{ name: string }>>`
      select name from public.organizations where id = ${principal.organizationId} limit 1
    `;
    const feedback = await createFeedbackMessage({ principal, ...input });
    const delivered = await deliverSupportMessage({
      feedback,
      organizationName: organizationRows[0]?.name ?? 'Adport workspace',
      senderName: String(auth.user.user_metadata?.full_name ?? auth.user.email.split('@')[0]),
      senderEmail: auth.user.email,
    });
    return noStoreJson({ id: feedback.id, notificationDelayed: !delivered }, 201);
  } catch (error) {
    return apiError(error);
  }
}
