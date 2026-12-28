import { z } from 'zod';
import { clientAddress, readLimited } from '@/lib/http';
import { enforceRateLimit } from '@/lib/repository';
import { allowedOrigin, respond } from '@/lib/support/public-form';
import { joinCloudWaitlist } from '@/lib/support/waitlist';

export const runtime = 'nodejs';
export { OPTIONS } from '@/lib/support/public-form';

const payloadSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).email(),
  consent: z.literal(true),
  website: z.string().max(200).default(''),
}).strict();

export async function POST(request: Request): Promise<Response> {
  if (!allowedOrigin(request)) return respond(request, { error: 'Origin not allowed.' }, 403);
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    return respond(request, { error: 'JSON required.' }, 415);
  }
  if (!request.body) return respond(request, { error: 'Invalid signup.' }, 400);
  let payload;
  try {
    const bytes = await readLimited(request.body, 2048);
    if (!bytes) return respond(request, { error: 'Request too large.' }, 413);
    payload = payloadSchema.safeParse(JSON.parse(bytes.toString('utf8')));
  } catch {
    return respond(request, { error: 'Invalid signup.' }, 400);
  }
  if (!payload.success) return respond(request, { error: 'Enter a valid email and agree to the early-access email.' }, 400);
  if (payload.data.website) return respond(request, { ok: true });
  try {
    if (!await enforceRateLimit(`waitlist:ip:${clientAddress(request)}`, 5)
      || !await enforceRateLimit('waitlist:global', 100)) {
      return respond(request, { error: 'Too many attempts.' }, 429);
    }
    await joinCloudWaitlist(payload.data.email);
    return respond(request, { ok: true });
  } catch {
    // Never log the database exception: it can contain the submitted email.
    console.error('Cloud waitlist signup failed.');
    return respond(request, { error: 'Could not join. Please try again later.' }, 503);
  }
}
