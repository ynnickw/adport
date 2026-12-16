# Managed annual subscriptions

An operator arranges a single annual Stripe Billing subscription per organization. The customer receives the finalized invoice and its hosted payment page directly from Stripe. A reusable Payment Link can create additional subscriptions and does not bind an existing organization. A one-off invoice does not renew. Keep both out of this workflow.

## Before collecting money

1. Confirm the signed order, contracting entity, registered address, finance contact, PO reference, currency, VAT treatment, net fee, start date, renewal, payment deadline and capacity. Verify the seller account in the Stripe Dashboard. Check the seller ID and address on a draft PDF, validate the buyer’s tax information, and review each invoice’s tax calculation. Displaying a VAT number does not calculate tax.
2. Apply the managed annual contracts migration before releasing the application. Rehearse all steps with sandbox Stripe objects and an isolated organization. Verify the webhook URL, signing secret and hourly reconciliation. Test with a failed payment, repeated event, missed webhook, renewal and cancellation. Confirm recovery from backup separately.
3. Create or select one dedicated Stripe Customer. Check for prior subscriptions, payment links, quotes and open checkouts. Create a fixed, annually recurring price for the signed fee, quantity one. Keep the agreed currency and amount on the order. Avoid price reuse across unrelated agreements.
4. Verify the organization group UUID, default project, enabled account count and editing members with a second check. The billing UUID is the group ID, even if the default project changed. As a database operator, bind the empty customer and agreed limits in one transaction. The application role cannot register contracts.

```sql
-- psql variables, populated from the signed order and verified Stripe account
begin;
select private.register_annual_contract(
  :'organization_id'::uuid, :'stripe_customer', :'annual_price',
  :'account_limit'::integer, :'editor_limit'::integer
);
commit;
```

5. Immediately create the subscription for that customer. Set subscription metadata `organizationId` to the exact group UUID. Use the approved price, annual interval, quantity one and Email invoice to customer (`send_invoice`). Match the signed terms. Enable only agreed payment methods. Check the draft invoice, PO, due date, relevant taxes, PDF, payment page, and customer email before confirming. Creating a live subscription schedules a real email and payment request.
6. Verify subscription ID, event delivery, dashboard limits across projects, member access and enabled account counts. Confirm the invoice amount and delivery in Stripe. Record settlement only after the invoice shows paid and the payment or credit is reconciled. Stripe may mark invoiced subscriptions active before settlement. Access starts on agreed credit terms.

## Exceptions

- An unmatched price, quantity, customer, subscription, or interval requires operator review. Investigate discrepancies before retrying the signed event. Do not silently change the mapping or create a replacement subscription. A missing subscription after registration raises a reconciliation error. Finish setup within the same session.
- If setup is abandoned before subscription creation, verify there are no pending sessions, schedules, quotes or subscriptions. Under the organization lock remove only the matching contract and clear its reserved customer ID in one transaction, preserving the original plan. Record the reason. Keep the database migration during code rollback.
- For an overdue invoice check delivery and PO details on the due date and follow up after seven days. Escalate to the account owner after 14 days. Access continues while past due. Suspension requires human review and the agreed notice. Never mark an invoice paid to restore access.
- At renewal, compare the new invoice to the agreement. For cancellation, confirm dates, export needs and downstream effects before scheduling in Stripe. When access ends, Free limits can disable accounts and shorten audit retention. Campaigns continue on provider platforms. Keep the managed lock until billing, retention and offboarding are reviewed.

See [subscription invoices](https://docs.stripe.com/billing/invoices/subscription), [hosted invoice pages](https://docs.stripe.com/invoicing/hosted-invoice-page) and [bank transfer subscriptions](https://docs.stripe.com/billing/subscriptions/bank-transfer).
