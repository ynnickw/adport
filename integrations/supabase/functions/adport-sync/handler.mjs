import { timingSafeEqual } from "node:crypto";
import { syncDaily } from "../../daily.mjs";

const encode = (text) => new TextEncoder().encode(text);

export async function handleSync(request, env) {
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });

  // A valid user JWT alone must never authorize a service-role sync.
  const secret = env.get("ADPORT_CRON_SECRET");
  if (!secret || secret.length < 32) return new Response(null, { status: 503 });
  const token = encode(request.headers.get("x-adport-cron") || "");
  const expected = encode(secret);
  if (token.length !== expected.length || !timingSafeEqual(token, expected))
    return new Response(null, { status: 403 });

  try {
    const days = await syncDaily({
      ADPORT_API_KEY: env.get("ADPORT_API_KEY"),
      ADPORT_SOURCE: env.get("ADPORT_SOURCE"),
      SUPABASE_URL: env.get("SUPABASE_URL"),
      SUPABASE_SECRET_KEYS: env.get("SUPABASE_SECRET_KEYS"),
      SUPABASE_SERVICE_ROLE_KEY: env.get("SUPABASE_SERVICE_ROLE_KEY"),
    });
    return Response.json({ days });
  } catch {
    // Never echo platform errors, report contents or credentials to the caller.
    return Response.json({ error: "Daily sync failed" }, { status: 502 });
  }
}
