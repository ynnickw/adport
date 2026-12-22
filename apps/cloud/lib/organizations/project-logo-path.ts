import { z } from 'zod';

/** Service-role reads must stay inside the authorized project's upload folder. */
export function isProjectLogoPath(id: string, path: string | null): path is string {
  const parts = path?.split('/');
  return parts?.length === 3 && parts[0] === 'project' && parts[1] === id
    && parts[2]!.endsWith('.png') && z.uuid().safeParse(parts[2]!.slice(0, -4)).success;
}
