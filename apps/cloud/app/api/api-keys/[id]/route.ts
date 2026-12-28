import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { revokeApiKey } from '@/lib/repository';
import { apiError, HttpError, noStoreJson, parseInput } from '@/lib/http';

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const organizationId = parseInput(z.string().uuid().optional(), new URL(request.url).searchParams.get('organization_id') ?? undefined);
    const principal = await sessionPrincipal(organizationId);
    if (!['owner', 'admin'].includes(principal.role ?? '')) throw new HttpError('Owner or admin access is required.', 403);
    const id = parseInput(z.string().uuid(), (await params).id);
    const revoked = await revokeApiKey(principal, id);
    return noStoreJson({ revoked });
  } catch (error) {
    return apiError(error);
  }
}
