# MyEarning AI — Publishing integration plan

## Confirmed product choices
- YouTube: create a new channel, then connect it to the signed-in MyEarning AI account.
- Digital products: Gumroad.
- eBooks: Amazon KDP plus Google Play Books as the first alternative.
- Accounts: owner and two friends; each account connects its own platform accounts and owns its own credentials and publish history.
- Mandatory approval: approving a draft in Approval Center is not permission to publish. A second, platform-specific Publish now confirmation is required.

## Architecture
- Cloudflare Worker is the only component allowed to hold platform OAuth tokens.
- Tokens are encrypted at rest with the existing USER_CREDENTIALS_ENCRYPTION_KEY AES-GCM key. The Android app never receives access or refresh tokens.
- OAuth state is generated per signed-in user, stored as a hash, short-lived, one-use, and bound to the callback.
- Every connection, OAuth state, publish job and audit record is scoped by user_id.
- user_platform_connections stores one connection per platform per account. Reconnect/revoke changes only that account's row.
- user_publish_jobs records a second explicit publish confirmation, idempotency key, external platform ID/URL, and outcome. No automatic publishing is triggered by review_decision='approved'.

## Platform paths and limitations

### YouTube Shorts
- The user manually creates the new channel using the Google account that will own it; the YouTube Data API is not the channel-creation UI.
- Connect with Google OAuth using the narrow youtube.upload scope, offline access for refresh tokens, and channels.list(mine=true) to show the connected channel.
- Upload the already-rendered MP4 with videos.insert resumable upload and explicit metadata. Default first upload to private/unlisted; only change to public after a separate confirmation.
- Respect YouTube API quota, OAuth verification/testing requirements, channel restrictions and API errors. Never claim upload success until YouTube returns a video ID and the app verifies the result.

### Gumroad digital products
- Use Gumroad's official OAuth application flow with the edit_products scope; exchange the one-time code server-side.
- Each of the three creators authorizes their own Gumroad account. Tokens are encrypted and never shared across users.
- OAuth uses Gumroad's seller authorization and `edit_products` permission; each MyEarning account authorizes its own seller account.
- The implementation uses the Gumroad v2 product and multipart file workflow: `/files/presign`, direct signed-part upload, `/files/complete`, `/products` with unpublished/draft metadata, then `/products/:id/enable` only after a separate Publish Now confirmation.
- Product file uploads are currently restricted to one ZIP package under 95 MiB (one multipart part) to stay within the Worker memory/runtime budget. Larger/multi-part packages are rejected rather than silently truncated.
- Product price is entered by the user in minor units; the app reads the seller account currency when available and stores it with the draft. The app never chooses a selling price or enables public sale automatically.
- Do not use browser automation or undocumented endpoints as a substitute for a supported API.

### eBooks: Amazon KDP and Google Play Books
- Prepare and validate EPUB/PDF, cover, metadata and listing copy inside MyEarning AI.
- KDP: no supported public automated publishing API has been confirmed. Provide a ready-to-upload package and official KDP hand-off; do not automate KDP website clicks or claim automatic publishing.
- Google Play Books: the documented normal publisher workflow is Partner Center upload, review and publish. Automated content fetching is a separate onboarding arrangement for eligible publishers/service providers and requires Google setup. Until an account is accepted for that workflow, provide a ready-to-upload package and Partner Center hand-off.
- Platform listing, pricing, rights, tax and territories remain user-confirmed steps.

## Required Worker secrets/configuration (not app constants)
- GOOGLE_OAUTH_CLIENT_ID
- GOOGLE_OAUTH_CLIENT_SECRET
- GOOGLE_OAUTH_REDIRECT_URI
- GUMROAD_CLIENT_ID
- GUMROAD_CLIENT_SECRET
- GUMROAD_OAUTH_REDIRECT_URI
- Existing USER_CREDENTIALS_ENCRYPTION_KEY

Never put these values in Git, APK resources, app preferences, logs, or chat messages. Configure them as Cloudflare Worker secrets after the OAuth callback domain and provider applications are registered.

## Implementation gates
1. Apply additive D1 migration 0008_user_publishing_integrations.sql.
2. Implement authenticated connect/status/disconnect endpoints and server-side OAuth callbacks for YouTube and Gumroad.
3. Add the Android Publishing Connections screen and show only connection labels/status, never tokens.
4. Implement a publish-confirmation queue and audit checks; require content approval plus a second explicit confirmation.
5. Implement and test YouTube resumable upload with private/unlisted default and verified video ID.
6. Implement Gumroad product/file publishing only after API file-upload and draft/publish behavior are verified.
7. Add KDP and Google Play Books export/hand-off cards; only automate either platform after its official account-level integration is available.
8. Test account isolation with three users, cross-user access denial, OAuth state replay denial, token encryption, duplicate publish idempotency, failure/retry, and approval-gate bypass attempts.

## Current status
Source implementation is not a live connection. The production D1 migrations and Worker deployment remain manual and require the owner's explicit approval. No user's OAuth account has yet been connected or used for a live upload.


## Implementation status — 11 December 2026
- YouTube source: per-user OAuth start/callback, one-time hashed state, youtube.upload scope, offline access, channel lookup, AES-GCM token encryption, account-scoped status/disconnect, token refresh, resumable MP4 upload, separate Publish Now confirmation, private-by-default visibility, and Android confirmation UI.
- Gumroad source: per-user OAuth start/callback with edit_products scope, encrypted seller token, account-scoped connection status, unpublished ZIP product draft creation through multipart upload, user-entered price, and a separate Publish Now action to enable the product.
- D1 source: additive migrations 0008 (connections/jobs), 0009 (YouTube publish authorization guard), and 0010 (Gumroad draft and publish-confirmation guard). Schema tests verify account isolation and separate approval gates.
- Android source: YouTube and Gumroad connect/disconnect controls; Gumroad product draft creation and a separate public-sale confirmation; YouTube upload and privacy confirmation.
- Latest Worker CI before the newest Gumroad draft UI/source edits passed syntax, migration/schema, and Worker tests. Newest commits are running CI; Android CI must pass again before a device APK is shared.
- Not deployed: production D1 migrations and Worker deployment remain manual-only. No real YouTube/Gumroad OAuth account has been connected and no live publishing has been verified.
- Gumroad current implementation limitation: one ZIP package, under 95 MiB, one upload part; no automatic multi-part chunking or retry-resume yet.
- Amazon KDP / Google Play Books: EPUB/PDF, cover and metadata preparation plus manual platform hand-off only; no official account publishing integration is active.
- Required Cloudflare Worker secrets: GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REDIRECT_URI, GUMROAD_CLIENT_ID, GUMROAD_CLIENT_SECRET, GUMROAD_OAUTH_REDIRECT_URI, and USER_CREDENTIALS_ENCRYPTION_KEY. Each redirect URI must exactly match its provider app configuration and point to its corresponding /v1/publishing/*/callback path. Never commit these secrets.
