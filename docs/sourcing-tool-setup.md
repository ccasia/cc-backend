# Sourcing Tool (Meta Creator Marketplace) Setup

The Sourcing Tool lets admins search external Instagram creators through
Meta's Creator Discovery API and message them through the Creator Messaging
API (Partnership folder). It is a sibling of the Creator Discovery Tool: the
Discovery Tool covers creators already on the platform, the Sourcing Tool
covers creators who are not.

## Architecture

- `src/config/metaCreatorMarketplace.config.ts` — env loading, feature flag.
- `src/service/metaCreatorMarketplaceService.ts` — thin Graph API client
  (search, single-creator detail, send message, conversations). Maps Meta
  error codes to operator-friendly messages.
- `src/service/sourcingService.ts` — orchestration. Every creator returned by
  a search is upserted into `SourcedCreator` so shortlists
  (`SourcingList`/`SourcingListCreator`) and the outreach log
  (`SourcingMessageLog`) have a stable local anchor.
- `src/controller/sourcingController.ts` + `src/routes/sourcingRoute.ts` —
  `/api/sourcing/*`, admin-only (authenticate + isAnyAdmin).

Frontend lives in `cc-frontend/src/sections/sourcing-tool` with hooks
`use-get-sourcing-creators`, `use-get-sourcing-lists`,
`use-get-sourcing-list-creators`, page at `/dashboard/sourcing-tool`.

## Environment variables (cc-backend/.env)

| Variable                    | Required | Description                                                                                    |
| --------------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `SOURCING_TOOL_ENABLED` | yes | `true` to enable the feature. Defaults to `false`. |
| `SOURCING_TOOL_MOCK` | no | `true` serves local fictional fixtures instead of calling Meta — built for the App Review screencast. No Meta credentials needed while on. The UI shows a "mock data mode" banner. Defaults to `false`. |
| `META_CM_PAGE_ACCESS_TOKEN` | yes      | Page access token for the Facebook Page connected to the brand's Instagram business account.   |
| `META_CM_IG_USER_ID`        | yes      | The brand's Instagram business account ID (`<IG_USER_ID>` in `/creator_marketplace_creators`). |
| `META_CM_PAGE_ID`           | yes      | The Facebook Page ID (`<PAGE_ID>` in `/messages` and `/conversations`).                        |
| `META_CM_GRAPH_VERSION`     | no       | Graph API version, defaults to `v25.0`.                                                        |

The token never leaves the backend. `/api/sourcing/status` reports which
variables are set (booleans only) so the frontend can show a setup banner.

## Getting the token and IDs

1. In the Meta app dashboard, add the Instagram product and request
   `instagram_creator_marketplace_discovery` and
   `instagram_creator_marketplace_messaging` (plus `instagram_basic`,
   `pages_manage_metadata`, `pages_read_user_content`, `pages_show_list`,
   `business_management`).
2. Open Graph API Explorer, select the app, grant those permissions, and
   generate a user access token.
3. Call `GET /me/accounts?fields=access_token,id,instagram_business_account`
   and copy:
   - `access_token` of the brand Page → `META_CM_PAGE_ACCESS_TOKEN`
   - `id` of that Page → `META_CM_PAGE_ID`
   - `instagram_business_account.id` → `META_CM_IG_USER_ID`

For production, exchange for a long-lived token or use a System User token so
it does not expire every 60 days.

## Standard vs advanced access

- **Standard access (current):** the Discovery API returns Meta's mocked test
  data. Build and demo against this. Messaging can be tested end-to-end with
  two Instagram Tester accounts (see "Sandboxed test account" in Meta's
  Creator Messaging docs): the sandbox returns a real `messaging_id` for the
  accepted creator tester and `POST /<PAGE_ID>/messages` works for real.
- **Advanced access (after App Review):** same integration, real data. The
  brand must also be onboarded to Instagram's creator marketplace (accept the
  Creator Marketplace ToS in the brand onboarding flow).

## Meta limits baked into the backend

- Discovery: filters only accept Meta's fixed buckets (follower counts, age
  buckets, interest enums — see `cc-frontend/src/sections/sourcing-tool/constants.js`).
- Username lookup is exclusive: when `username` is passed, all other filters
  are dropped (Meta rejects the combination).
- Messaging eligibility: a creator without `messaging_id` cannot be messaged
  (not onboarded, >250k followers, or opted out). The UI disables the button.
- Outreach caps (enforced locally in `checkOutreachLimits` before Meta is
  called, and mapped from Meta error subcodes 2207092–2207096 if Meta rejects
  anyway): 2 messages per creator per 30 days until they reply; 250 unique
  creators per 24 hours per brand.

## Backlog

- **Add Meta's `reels_interaction_rate` (+ `reels_hook_rate`) as a second,
  clearly-labeled stat** once App Review grants advanced access. These are
  views-based per-impression metrics (interactions ÷ views on recent reels),
  complementary to our follower-based engagement rate — show both, never blend.
  Implementation: add `insights.metrics(reels_interaction_rate,reels_hook_rate).period(overall).time_range(last_90_days)`
  to `DETAIL_FIELDS` in `metaCreatorMarketplaceService.ts`, parse alongside
  `total_followers`, add a "Reels interaction rate (Meta)" stat to the drawer's
  performance snapshot. Decide after seeing real values post-approval.

## Future: TikTok

The models are platform-tagged (`SourcedCreator.platform` uses the
`SocialPlatform` enum) so a TikTok Discovery API integration can reuse the
same tables, service surface, and UI with a platform switch.
