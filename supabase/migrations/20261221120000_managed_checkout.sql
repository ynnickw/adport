-- Only an operator may enable a checkout or change its terms. Existing
-- contracts continue to use send_invoice, even when the link expires.
alter table private.annual_contracts
  add column checkout_digest text unique check (checkout_digest ~ '^[a-f0-9]{64}$'),
  add column checkout_until timestamptz,
  add column checkout_session text unique check (checkout_session ~ '^cs_[a-zA-Z0-9_]+$'),
  add constraint managed_checkout_fields check (
    (checkout_digest is null and checkout_until is null and checkout_session is null)
    or (checkout_digest is not null and checkout_until is not null)
  );

grant update (checkout_session) on private.annual_contracts to adport_backend;
create policy annual_checkout_session on private.annual_contracts for update to adport_backend
  using (checkout_digest is not null) with check (checkout_digest is not null);
