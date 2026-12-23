# Self-service company billing

Pro, Growth and Business share one Checkout flow. Use the authenticated billing page with `?plan=growth&billing=annual` for annual Growth. New subscriptions are charged when the buyer confirms payment in Stripe. Existing trial end dates stay unchanged. Managed annual contracts use a separate Enterprise link and entitlement flow. New sessions use the same seller VAT ID and Stripe Tax settings as self-service checkout. Enterprise requires a business name and a tax ID where supported when collecting a new billing identity.

## Before rollout

- Confirm one German EU VAT ID is present on the live Adport Stripe account and the API key can list account tax IDs. The checkout attaches that ID to subscription invoices.
- Check Stripe Tax head office, product codes, price tax behavior and registrations against the business’s actual registrations. Enabling automatic tax alone does not register the business or guarantee collection.
- Verify the hourly reconciliation job, support notification address and email delivery. Search logs for `Stripe VAT review needed` as a fallback. Test with a sandbox customer and check the finalized PDF for both IDs, company name, address, amount and applicable wording.
- Expire any outstanding pre-change checkout links before handing a customer a replacement. Check for a completed payment or subscription first.

## Stripe-hosted business details

Owners choose a plan and billing interval in Adport. Stripe Checkout collects the billing address, optional business name and optional tax ID where supported. Stripe saves these details on the customer. Stripe hides the tax ID field when the customer already has an ID.

New self-service checkouts use Stripe Tax. [Stripe checks ID formatting at checkout](https://docs.stripe.com/tax/checkout/tax-ids) and can apply reverse charge before government verification finishes. Stripe adds the applicable invoice wording automatically. A customer can therefore have a reverse-charge invoice without a manual exemption or customer footer.

Customers with a saved EU VAT ID keep their invoice details. Conflicting, pending or invalid saved IDs block a new session until resolved. Customers already configured for manual reverse charge retain their existing exemption and invoice footer. Existing subscriptions are unchanged.

Hourly reconciliation checks active subscriptions for VAT verification issues and billing country mismatches. It alerts support without changing access or finalized invoices. Review any flagged invoice and arrange corrections where necessary.
