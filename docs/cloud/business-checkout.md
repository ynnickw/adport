# Self-service company billing

Pro, Growth and Business share one Checkout flow. Use the authenticated billing page with `?plan=premium&billing=annual` for annual Growth. New subscriptions are charged when the buyer confirms payment in Stripe. Existing trial end dates stay unchanged. The [managed annual contract](annual-billing.md) flow grants Enterprise entitlements and must stay separate.

## Before rollout

- Confirm one German EU VAT ID is present on the live Adport Stripe account and the API key can list account tax IDs. The checkout attaches that ID to subscription invoices.
- Verify the hourly reconciliation job, support notification address and email delivery. Search logs for `Stripe VAT review needed` as a fallback. Test with a sandbox customer and check the finalized PDF for both IDs, company name, address, amount and applicable wording.
- Expire any outstanding pre-change checkout links before handing a customer a replacement. Check for a completed payment or subscription first.

## Reviewing an EU VAT ID

An owner can select **Add an EU VAT ID** before opening Stripe. Enter the registered business name and address, including the country prefix on the VAT ID. Adport saves this information to the organization’s Stripe customer. Checkout stays blocked for pending or failed verification, mismatches, and outstanding reverse-charge review, even if the owner later unchecks the box. Buyers with approved details can continue without re-entering them. Stripe Checkout does not accept new VAT IDs at payment time.

Stripe [validates EU IDs asynchronously](https://docs.stripe.com/tax/checkout/tax-ids). Reconciliation checks active and trialing customers and flags outstanding decisions for support. It does not apply tax exemptions or delay Stripe invoice finalization. New submissions trigger an internal review notification. Review the saved customer in Stripe before payment and ask the owner to retry after approval. If the ID is incorrect, correct it in Stripe and recheck the identity before retrying.

1. Match the billing organization to its existing Stripe customer. Check the legal name, billing address, country and current verification status. Resolve mismatches and pending or unavailable results before approving reverse charge.
2. Confirm the applicable tax treatment. For an eligible cross-border sale, set the customer’s reverse-charge status and invoice footer, including “Steuerschuldnerschaft des Leistungsempfängers (Reverse charge)”. Preserve other required invoice text. Review existing subscriptions and any open sessions before changing customer-wide settings.
3. Check the next invoice preview and finalized invoice PDF. Recheck tax treatment when the company changes details or removes an ID. Escalate an already finalized incorrect invoice for correction.
