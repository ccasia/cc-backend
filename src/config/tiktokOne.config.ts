/**
 * Backend-only configuration for the TikTok side of the Sourcing Tool
 * (TikTok One Creator Marketplace API). The browser never sees the token.
 *
 * Required env:
 * - TTO_ACCESS_TOKEN       Long-lived token from /oauth2/access_token/, authorized
 *                          by the brand's TTO Creator Marketplace account.
 * - TTO_TCM_ACCOUNT_ID     ID from /tto/oauth2/tcm/ (data.tto_tcm_account_ids).
 *
 * Optional env:
 * - TTO_INSIGHTS_TTL_HOURS How long a cached creator profile is served before the
 *                          next view spends quota again. Defaults to 168 (7 days),
 *                          which is also how long TikTok's image URLs stay valid.
 *
 * The tool as a whole is still gated by SOURCING_TOOL_ENABLED.
 */

export const TTO_API_BASE_URL = 'https://business-api.tiktok.com/open_api/v1.3';

/** Basic-tier daily caps for the TTO endpoints with unique rate limits. */
export const TTO_DAILY_LIMITS = {
  discover: 50,
  publicProfile: 50,
  publicVideos: 50,
} as const;

export type TtoQuotaKey = keyof typeof TTO_DAILY_LIMITS;

export interface TikTokOneConfig {
  accessToken: string;
  accountId: string;
}

export function loadTikTokOneConfig(env: NodeJS.ProcessEnv = process.env): TikTokOneConfig {
  const accessToken = (env.TTO_ACCESS_TOKEN ?? '').trim();
  const accountId = (env.TTO_TCM_ACCOUNT_ID ?? '').trim();

  if (!accessToken) throw new Error('TTO_ACCESS_TOKEN is not set.');
  if (!accountId) throw new Error('TTO_TCM_ACCOUNT_ID is not set.');

  return { accessToken, accountId };
}

export function isTikTokOneConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean((env.TTO_ACCESS_TOKEN ?? '').trim() && (env.TTO_TCM_ACCOUNT_ID ?? '').trim());
}

export function ttoInsightsTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const hours = Number(env.TTO_INSIGHTS_TTL_HOURS);
  return (Number.isFinite(hours) && hours > 0 ? hours : 168) * 60 * 60 * 1000;
}
