import { z } from 'zod';

const metric = z.number().finite().nullish();
const report = z.object({
  resolved_date_range: z.object({ start: z.string().date(), end: z.string().date() }),
  summary: z.object({
    complete: z.literal(true),
    groups: z.array(
      z.object({
        currency: z.string().regex(/^[A-Z]{3}$/),
        metrics: z.object({ spend: metric, conversions: metric, roas: metric }),
      }),
    ),
  }),
  truncated: z.literal(false).optional(),
  warnings: z.array(z.unknown()).max(0),
  errors: z.array(z.unknown()).max(0),
});

export function summary(input: unknown) {
  const data = report.parse(input);
  return {
    ...data.resolved_date_range,
    rows: data.summary.groups.map(({ currency, metrics }) => ({ currency, ...metrics })),
  };
}
