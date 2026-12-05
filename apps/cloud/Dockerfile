# Public build inputs only. All server credentials are injected at runtime.
FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
WORKDIR /workspace
ENV NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_SUPABASE_URL=${NEXT_PUBLIC_SUPABASE_URL}
ENV NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY}
RUN test -n "$NEXT_PUBLIC_SUPABASE_URL" && test -n "$NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY" \
    && pnpm build:oss && pnpm --filter @adport/cloud build:standalone

FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 ADPORT_DEPLOYMENT_MODE=self-managed
COPY --from=build --chown=node:node /workspace/apps/cloud/.next/standalone/ ./
COPY --from=build /workspace/apps/cloud/LICENSE /workspace/apps/cloud/LICENSE-APACHE-2.0 /workspace/apps/cloud/NOTICE /app/licenses/
COPY --from=build /workspace/apps/cloud/app/fonts/OFL.txt /app/licenses/Overpass-OFL.txt
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:3000/source',{redirect:'manual'}).then(r=>process.exit(r.status===307?0:1),()=>process.exit(1))"
CMD ["node", "apps/cloud/server.js"]
