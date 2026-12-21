# Self-service company billing

Pro, Growth and Business share one Checkout flow. Use the authenticated billing page with `?plan=premium&billing=annual` for annual Growth. Eligible Free accounts receive seven trial days. Confirm timing before sharing the link if the buyer requests an immediate charge. The [managed annual contract](annual-billing.md) flow grants Enterprise entitlements and must stay separate.

## Before rollout

- Confirm one German EU VAT ID is present on the live Adport Stripe account and the API key can list account tax IDs. The checkout attaches that ID to subscription invoices.
- Verify the hourly reconciliation job, support notification address and email delivery. Search logs for `Stripe VAT review needed` as a fallback. Test with a sandbox customer and check the finalized PDF for both IDs, company name, address, amount and applicable wording.
- Expire any outstanding pre-change checkout links before handing a customer a replacement. Check for a completed payment or subscription first.

## Reviewing an EU VAT ID

Stripe [validates EU IDs asynchronously](https://docs.stripe.com/tax/checkout/tax-ids). Reconciliation checks active and trialing customers and flags outstanding decisions for support. It does not apply tax exemptions or delay Stripe invoice finalization. For immediate billing, review the customer before payment. For a trial, finish review before the first charge.

1. Match the billing organization to its existing Stripe customer. Check the legal name, billing address, country and current verification status. Resolve mismatches and pending or unavailable results before approving reverse charge.
2. Confirm the applicable tax treatment. For an eligible cross-border sale, set the customer’s reverse-charge status and invoice footer, including “Steuerschuldnerschaft des Leistungsempfängers (Reverse charge)”. Preserve other required invoice text. Review existing subscriptions and any open sessions before changing customer-wide settings.
3. Check the next invoice preview and finalized invoice PDF. Recheck tax treatment when the company changes details or removes an ID. Escalate an already finalized incorrect invoice for correction.
