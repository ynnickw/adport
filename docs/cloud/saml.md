# Company single sign-on

Business and Enterprise include optional SAML 2.0 sign-in with assisted setup.
Owners and admins can open **Organization → Set up SAML**, choose their identity
provider, copy the service details and request domain verification. Once connected,
enter your work email at **Sign in** to go directly to your company’s sign-in page.
For a separate password account, choose **Other sign-in options → Use password**.

## Joining a team

Open the invitation email and choose **Accept with company SSO instead** before
accepting the role. Return from the provider and review the invitation.
The invitation must match your verified address and organization. Signing in
with a company address alone grants no team or project access.

Supabase assigns a separate account ID to SAML users. Existing members should
coordinate a new invitation with their admin. Keep an alternate owner signed
in, record project roles, remove the old membership, then invite the member
again. Verify the new access and reconnect personal assistants. Email sign-in
does not inherit the SAML membership. Never remove the only owner.

## Operator setup

1. Apply the managed SAML connections migration before deploying Cloud. Enable
   SAML for the Supabase project and allow the Cloud auth callback URL with
   query parameters. Use [Supabase's SAML guide](https://supabase.com/docs/guides/auth/enterprise-sso/auth-sso-saml)
   to exchange metadata. Keep service credentials and signing keys private.
2. Confirm the requester is an owner, verify DNS control of the exact work
   domain, confirm Business or Enterprise billing and check the organization
   group UUID. Never register shared email domains. Require a persistent
   NameID and a verified email attribute from the identity provider.
3. Register the provider using the Supabase dashboard or CLI. Use one
   connection per domain. Verify the provider UUID and configure the entity ID
   and ACS URL shown for that connection at the identity provider.
4. As a privileged operator, bind the connection using the following
   parameterized statement. The app role only has read access.

```sql
insert into private.saml_connections (domain, provider_id, organization_group_id)
values ($1, $2, $3);
```

5. Test in a separate browser with a viewer invitation. Verify role, project,
   sign-out and sign-in. Confirm another domain cannot use this connection.
   Use Adport-initiated sign-in for the PKCE flow.

## Offboarding and rollback

Remove the member in Adport and revoke relevant keys and assistant grants.
Disabling a user at the identity provider alone does not invalidate existing
sessions or tokens. This feature does not enforce SSO or implement SCIM.

Before downgrading or disconnecting, verify a non-SSO owner has working access.
Remove the domain binding and disable the provider in Supabase. Adport checks
the current binding and plan on browser requests. Independent API keys and
OAuth grants follow their own revocation rules.
