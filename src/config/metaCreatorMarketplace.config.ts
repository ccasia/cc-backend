/**
 * Backend-only configuration for the Sourcing Tool (Meta Creator Marketplace).
 *
 * The browser never sees the Page access token. Every value is read here and
 * nowhere else.
 *
 * Required env:
 * - META_CM_PAGE_ACCESS_TOKEN  Page access token for the Page connected to the
 *                              brand's Instagram business account. With standard
 *                              access the Discovery API returns Meta's test data;
 *                              real data arrives after App Review grants advanced
 *                              access to instagram_creator_marketplace_discovery.
 * - META_CM_IG_USER_ID         The brand's Instagram business account ID
 *                              (the <IG_USER_ID> in /creator_marketplace_creators).
 * - META_CM_PAGE_ID            The Facebook Page ID used by the Creator Messaging
 *                              API (POST /<PAGE_ID>/messages, GET /<PAGE_ID>/conversations).
 *
 * Optional env:
 * - META_CM_GRAPH_VERSION      Graph API version. Defaults to v25.0.
 * - SOURCING_TOOL_ENABLED      Feature flag. Defaults to 'false'.
 * - SOURCING_TOOL_MOCK         'true' swaps every Meta HTTP call for local,
 *                              deterministic fixtures (see
 *                              metaCreatorMarketplaceMock.ts). Built for the App
 *                              Review screencast: the full flow works end-to-end
 *                              (search, detail, shortlist, message, conversations)
 *                              with no Meta credentials. The UI shows a "mock
 *                              data" banner while this is on. Defaults to 'false'.
 */

export interface MetaCreatorMarketplaceConfig {
  pageAccessToken: string;
  igUserId: string;
  pageId: string;
  graphVersion: string;
  featureEnabled: boolean;
}

export const GRAPH_API_BASE_URL = 'https://graph.facebook.com';

export function isSourcingToolEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.SOURCING_TOOL_ENABLED ?? 'false').toLowerCase() === 'true';
}

/** Mock mode: Meta HTTP calls are replaced with local fixtures for App Review demos. */
export function isSourcingToolMockMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.SOURCING_TOOL_MOCK ?? 'false').toLowerCase() === 'true';
}

export function loadMetaCreatorMarketplaceConfig(env: NodeJS.ProcessEnv = process.env): MetaCreatorMarketplaceConfig {
  const pageAccessToken = (env.META_CM_PAGE_ACCESS_TOKEN ?? '').trim();
  const igUserId = (env.META_CM_IG_USER_ID ?? '').trim();
  const pageId = (env.META_CM_PAGE_ID ?? '').trim();

  if (!pageAccessToken) throw new Error('META_CM_PAGE_ACCESS_TOKEN is not set.');
  if (!igUserId) throw new Error('META_CM_IG_USER_ID is not set.');
  if (!pageId) throw new Error('META_CM_PAGE_ID is not set.');

  return {
    pageAccessToken,
    igUserId,
    pageId,
    graphVersion: (env.META_CM_GRAPH_VERSION ?? 'v25.0').trim(),
    featureEnabled: isSourcingToolEnabled(env),
  };
}

/** Readiness summary for the frontend. Never includes the token itself. */
export function sourcingToolStatus(env: NodeJS.ProcessEnv = process.env) {
  const mockMode = isSourcingToolMockMode(env);
  return {
    enabled: isSourcingToolEnabled(env),
    mockMode,
    // In mock mode no Meta credentials are needed, so report them as satisfied
    // to keep the setup banner quiet during a demo.
    hasPageAccessToken: mockMode || Boolean((env.META_CM_PAGE_ACCESS_TOKEN ?? '').trim()),
    hasIgUserId: mockMode || Boolean((env.META_CM_IG_USER_ID ?? '').trim()),
    hasPageId: mockMode || Boolean((env.META_CM_PAGE_ID ?? '').trim()),
    graphVersion: (env.META_CM_GRAPH_VERSION ?? 'v25.0').trim(),
  };
}
