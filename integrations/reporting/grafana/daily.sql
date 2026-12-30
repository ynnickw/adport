CREATE OR REPLACE VIEW public.adport_grafana AS
SELECT day::timestamp AT TIME ZONE 'UTC' AS "time",
       source || ' · ' || (g->>'currency') AS metric,
       (g->'metrics'->>'spend')::numeric AS spend,
       (g->'metrics'->>'conversions')::numeric AS conversions,
       (g->'metrics'->>'roas')::numeric AS roas
FROM public.adport_daily
CROSS JOIN LATERAL jsonb_array_elements(report->'summary'->'groups') g
WHERE (report->'summary'->>'complete')::boolean
ORDER BY 1;
REVOKE ALL ON public.adport_grafana FROM PUBLIC, anon, authenticated;
