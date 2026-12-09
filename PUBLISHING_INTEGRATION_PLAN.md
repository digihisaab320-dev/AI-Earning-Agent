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
- Verify the current official product/file endpoints and draft/publish semantics against Gumroad's API reference before enabling product creation. Start with unpublished/draft products if the API supports it; otherwise keep the integration disabled until an explicit safe publish flow is confirmed.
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
This commit adds the additive database foundation and this implementation contract only. It does not connect any live platform, apply the migration to production, upload content, or authorize publishing. Production deployment remains manual.


## Implementation status — 10 December 2026
- Implemented in source: per-user YouTube OAuth start/callback, short-lived one-time hashed state bound to the authenticated account, Google upload-scope consent, offline access request, channel lookup, AES-GCM token encryption, account-scoped connection listing, and disconnect/revoke handling.
- Implemented in Android source: YouTube connect/open-browser, connection status refresh, disconnect control, and OAuth return deep link.
- Automated tests added for OAuth state/account binding, scope request, connection list isolation, and unauthenticated route rejection.
- Not deployed: production D1 migration 0008 and Worker changes remain behind manual deployment approval.
- Not yet implemented: access-token refresh on upload, YouTube resumable MP4 upload, publish-job execution/status UI, second Publish Now flow, and end-to-end platform verification.
- Gumroad: current public API documentation does not support product file upload through the public API; app prepares files and hands off to Gumroad dashboard until an official supported API path is available.
- Amazon KDP / Google Play Books: package preparation and manual platform hand-off only.
- Required Cloudflare Worker secrets for YouTube: GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REDIRECT_URI. The redirect URI must exactly match the Google Cloud OAuth client configuration and point to /v1/publishing/youtube/callback. Never commit these secrets.
