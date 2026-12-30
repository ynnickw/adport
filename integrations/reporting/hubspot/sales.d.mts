export function sales(
  range: { start: string; end: string },
  env: Record<string, string>,
): Promise<Array<{ currency?: string; amount?: string | number | null }>>;
