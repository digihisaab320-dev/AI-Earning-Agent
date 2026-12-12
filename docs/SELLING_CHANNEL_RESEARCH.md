# MyEarning AI — First Sales Channel Research

Research date: 2026-12-09

## Recommendation: start with Payhip Free, subject to account eligibility and payout setup

Why it is the best first candidate for a zero-monthly-budget experiment:
- Payhip currently advertises a Free Forever plan at $0/month with a 5% platform transaction fee. Payment processor fees still apply. Pricing: https://payhip.com/pricing
- Payhip supports downloadable digital products such as ebooks, templates and printables: https://payhip.com/features/sell-online
- Payhip webhooks support `paid` and `refunded` events and include transaction ID, currency, price, processor fee, Payhip fee and event timestamp. Amounts are in minor currency units (cents/pennies): https://help.payhip.com/article/115-webhooks
- The webhook documentation says the signature field is SHA-256 of the seller's API key. It is a static credential-derived value, not a payload HMAC. A future integration must also use a high-entropy per-account webhook URL token, constant-time comparison, duplicate-event protection and strict data minimization. Never store buyer email, IP address, license keys or other unnecessary personal data.
- Payhip's currently documented public API supports coupons and license-key operations; it does not document product creation/upload endpoints. Product upload and listing setup therefore cannot honestly be advertised as fully automated through this API today: https://payhip.com/api-reference

## Alternatives and constraints

### Etsy
- Etsy Open API v3 supports creating digital-download draft listings and uploading listing files, using OAuth with the `listings_w` scope: https://developers.etsy.com/documentation/tutorials/listings/
- Seller App access is intended for a seller's own active shop in good standing and is limited to that shop; broader commercial use requires a different access path: https://developers.etsy.com/
- Do not choose Etsy as the first connector until the owner has an eligible shop and app access. Listing creation and publication are distinct; publishing requires explicit approval.

### Gumroad
- Gumroad currently lists a 10% + $0.50 platform fee on direct website sales, plus card processing and possible PayPal fees; marketplace discovery sales have a 30% fee: https://gumroad.com/help/article/66-gumroads-fees
- This makes it a less attractive first zero-budget test than Payhip Free, though channel reach and payout eligibility should be compared before final selection.

## Implementation sequence

1. Finish and review the account-scoped actual-sales ledger (PR #5). It records actual sales, refunds, fees and expenses per account and currency; it does not invent estimates.
2. Add Payhip webhook onboarding: create a per-user unguessable endpoint token, securely store only the required verification hash, verify event signatures, deduplicate transaction events, and store only transaction identifiers, product label, amount, currency, fees and timestamps.
3. Add an Android connection/status screen that shows the exact webhook URL and setup instructions without exposing API keys. User must paste the URL and select events in Payhip's Developer settings.
4. Generate product packages and listing copy in MyEarning AI. Until Payhip exposes product-upload endpoints, clearly label the upload/publish step as manual and approval-controlled.
5. Add sales dashboard with gross sales, refunds, platform/payment fees and net totals by currency. Never equate gross sales with withdrawable profit.
6. Before enabling any connector in production, test signature validation, replay/duplicate handling, partial refunds, malformed payloads, account isolation and webhook delivery retries.

## Non-negotiable rules

- No paid plan, paid API, ad spend or purchase without explicit approval.
- Never store or process buyer card data.
- Do not retain buyer email/IP/license keys in the sales ledger.
- No automatic refunds, payouts, withdrawals, price changes or public publishing.
- Report only verified platform events as actual sales; label forecasts separately.
