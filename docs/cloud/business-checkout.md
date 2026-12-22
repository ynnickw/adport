# Self-service company billing

Pro, Growth and Business share one Checkout flow. Use the authenticated billing page with `?plan=premium&billing=annual` for annual Growth. New subscriptions are charged when the buyer confirms payment in Stripe. Existing trial end dates stay unchanged. The [managed annual contract](annual-billing.md) flow grants Enterprise entitlements and must stay separate.

## Before rollout

- Confirm one German EU VAT ID is present on the live Adport Stripe account and the API key can list account tax IDs. The checkout attaches that ID to subscription invoices.
- Verify the hourly reconciliation job, support notification address and email delivery. Search logs for `Stripe VAT review needed` as a fallback. Test with a sandbox customer and check the finalized PDF for both IDs, company name, address, amount and applicable wording.
- Expire any outstanding pre-change checkout links before handing a customer a replacement. Check for a completed payment or subscription first.

## Automatic EU VAT verification

Owners can select **Add an EU VAT ID** and enter their registered business name, address and VAT ID. The VAT prefix determines the billing country. Adport stores these details on the Stripe customer before creating a payment session. The form checks again every five seconds for up to two minutes while [Stripe verifies the ID](https://docs.stripe.com/billing/customer/tax-ids). If verification takes longer, the buyer can retry.

For a verified EU business outside Germany, Adport compares the submitted legal name and address with the registry fields returned by Stripe. It ignores case, punctuation differences and the order of street, city and postal code. A match automatically sets reverse charge, preserves other invoice footer text, adds the reverse-charge wording and checks the saved Stripe settings before payment. German IDs do not trigger reverse charge. Existing approved reverse-charge profiles retain their invoice details.

Payment stays blocked when an ID fails verification, the registry omits required identity information, the submitted details conflict with the registration or the invoice settings cannot be confirmed. A buyer can correct the submitted name and address and retry with the same ID. Escalate missing registry data or a saved ID that needs replacement to support. Unchecking the box does not bypass a saved VAT ID.

Hourly reconciliation flags subsequent problems on active subscriptions. It does not change finalized invoices.
