import { z } from 'zod';
import { clientAddress, readLimited } from '@/lib/http';
import { enforceRateLimit } from '@/lib/repository';
import { allowedOrigin, respond } from '@/lib/support/public-form';
import { notifyWebsiteSupportMessage } from '@/lib/support/support';

export const runtime = 'nodejs';
export { OPTIONS } from '@/lib/support/public-form';

const inputSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).email(),
  kind: z.enum(['support', 'feedback', 'bug']),
  message: z.string().trim().min(10).max(5000),
  pagePath: z.string().regex(/^\/(?!\/)[^?#\r\n]*$/).max(500).optional(),
  website: z.string().max(200).default(''),
}).strict();

export async function POST(request: Request): Promise<Response> {
  if (!allowedOrigin(request)) return respond(request, { error: 'Origin not allowed.' }, 403);
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') return respond(request, { error: 'JSON required.' }, 415);
  if (!request.body) return respond(request, { error: 'Invalid message.' }, 400);
  let input;
  try {
    const bytes = await readLimited(request.body, 32768);
    if (!bytes) return respond(request, { error: 'Message too large.' }, 413);
    input = inputSchema.safeParse(JSON.parse(bytes.toString('utf8')));
  }
  catch { return respond(request, { error: 'Invalid message.' }, 400); }
  if (!input.success) return respond(request, { error: 'Enter a valid email and a message between 10 and 5,000 characters.' }, 400);
  if (input.data.website) return respond(request, { ok: true });
  try {
    if (!await enforceRateLimit(`website-support:ip:${clientAddress(request)}`, 5)
      || !await enforceRateLimit('website-support:global', 50)) return respond(request, { error: 'Too many messages. Please wait a minute and try again.' }, 429);
    await notifyWebsiteSupportMessage(input.data);
    return respond(request, { ok: true });
  } catch {
    console.error('Website support delivery failed.');
    return respond(request, { error: 'Your message could not be sent. Please try again or email yannick@adport.dev.' }, 503);
  }
}
