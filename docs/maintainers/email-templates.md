# Adport email templates

Supabase Auth renders the customer-facing account emails. The dashboard and
website support forms send internal notifications through Resend using the
same layout in `apps/cloud/lib/email/layout.ts`. [Alerts and scheduled
reports](../cloud/alerts-and-reports.md) use it too, with their copy in
`apps/cloud/lib/monitoring/messages.ts`.

`EMAIL_FROM` sets the sender for all mail sent through Resend. Its domain must
be verified in Resend. Without it, support notifications fall back to Resend's
test sender, which only reaches the owner of the Resend account, and alerts and
scheduled reports are not sent. Supabase Auth has its own sender settings.

## Edit and verify

Edit Auth copy in `scripts/email/build-auth-templates.mjs` and subjects in
`supabase/config.toml`. Regenerate the standalone templates and commit the
resulting HTML. `pnpm check:email` checks for drift.

```sh
node --experimental-strip-types scripts/email/build-auth-templates.mjs
pnpm check:email
```

An invitation to an existing user passes through the magic-link template.
Its subject and body recognize the pending invitation callback URL. The
Supabase Auth Site URL should match the app's origin, without a trailing slash.

## Hosted Auth

Update the hosted Auth templates separately from the cloud app deploy. Generate
the Management API payload and apply it to the intended project using an
authorized access token. The payload includes only template bodies and subjects.

```sh
adport_email_payload=$(mktemp)
node --experimental-strip-types scripts/email/build-auth-templates.mjs --payload > "$adport_email_payload" &&
  curl --fail --silent --show-error --request PATCH \
    --header "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN:?}" \
    --header 'Content-Type: application/json' \
    --data-binary "@$adport_email_payload" \
    --output /dev/null \
    "https://api.supabase.com/v1/projects/${PROJECT_REF:?}/config/auth" &&
  curl --fail --silent --show-error \
    --header "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN:?}" \
    "https://api.supabase.com/v1/projects/${PROJECT_REF:?}/config/auth" |
    jq -e --slurpfile expected "$adport_email_payload" \
      'with_entries(select(.key as $key | $expected[0] | has($key))) == $expected[0]'
rm "$adport_email_payload"
```
