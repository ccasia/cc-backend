import axios, { AxiosError } from 'axios';
import {
  GRAPH_API_BASE_URL,
  isSourcingToolMockMode,
  loadMetaCreatorMarketplaceConfig,
} from '@configs/metaCreatorMarketplace.config';
import {
  mockConversationMessages,
  mockCreatorDetail,
  mockListConversations,
  mockSearchCreators,
  mockSendMessage,
} from './metaCreatorMarketplaceMock';

/**
 * Thin client for Meta's Instagram Creator Marketplace APIs.
 *
 * Creator Discovery API:
 *   GET /<IG_USER_ID>/creator_marketplace_creators
 * Creator Messaging API:
 *   POST /<PAGE_ID>/messages            (folder=partnership)
 *   GET  /<PAGE_ID>/conversations       (platform=instagram&folder=partnership)
 *   GET  /<CONVERSATION_ID>/messages
 *
 * With standard access the Discovery API returns Meta's mocked test data.
 * The integration is unchanged when advanced access lands — only the data
 * becomes real.
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CreatorSearchFilters {
  query?: string;
  username?: string;
  creatorCountries?: string[];
  creatorMinFollowers?: number;
  creatorMaxFollowers?: number;
  creatorAgeBucket?: string;
  creatorGender?: 'male' | 'female';
  creatorInterests?: string[];
  creatorLanguage?: string[];
  majorAudienceAgeBucket?: string;
  majorAudienceGender?: 'male' | 'female';
  majorAudienceCountries?: string[];
  similarToCreators?: string[];
  recommendationType?: string;
  creatorLatestPostActivity?: string;
  creatorFollowerGrowth?: string;
  verifiedAccount?: boolean;
  hasPublicContactEmail?: boolean;
  excludeMessagedCreators?: boolean;
  /** Graph API cursor for the next page. */
  after?: string;
  limit?: number;
}

export class MetaApiError extends Error {
  status: number;
  code?: number;
  subcode?: number;
  userMessage: string;

  constructor(status: number, message: string, code?: number, subcode?: number) {
    super(message);
    this.name = 'MetaApiError';
    this.status = status;
    this.code = code;
    this.subcode = subcode;
    this.userMessage = friendlyMetaError(code, subcode, message);
  }
}

// ─── Error mapping ────────────────────────────────────────────────────────────

/** Meta error codes/subcodes → operator-friendly messages (see Meta docs). */
export function friendlyMetaError(code?: number, subcode?: number, fallback = 'Meta API error'): string {
  if (code === 10) {
    return 'Meta denied the request: the app is missing the creator marketplace permission or the brand is not eligible/onboarded to the creator marketplace.';
  }
  if (code === 200 && subcode === 2207092) {
    return 'This creator is not onboarded to Creator Marketplace and cannot be messaged via the Partnership Messaging API.';
  }
  if (code === 200 && subcode === 2207093) {
    return 'This creator has more than 250,000 followers and cannot be messaged via the Partnership Messaging API.';
  }
  if (code === 9 && subcode === 2207094) {
    return 'Daily outreach cap reached: a brand can contact at most 250 unique creators per 24 hours.';
  }
  if (code === 9 && subcode === 2207095) {
    return 'Message frequency limit reached: at most 2 messages per 30 days to this creator before they reply.';
  }
  if (code === 9 && subcode === 2207096) {
    return 'This creator has received messages from too many brands. Try again tomorrow.';
  }
  if (code === 100) {
    return `Meta rejected a request parameter: ${fallback}`;
  }
  return fallback;
}

const toMetaApiError = (error: unknown): MetaApiError => {
  if (error instanceof AxiosError) {
    const meta = error.response?.data?.error;
    return new MetaApiError(
      error.response?.status ?? 500,
      meta?.message ?? error.message,
      meta?.code,
      meta?.error_subcode,
    );
  }
  return new MetaApiError(500, error instanceof Error ? error.message : 'Unknown Meta API error');
};

// ─── Request helpers ──────────────────────────────────────────────────────────

const graphUrl = (path: string) => {
  const { graphVersion } = loadMetaCreatorMarketplaceConfig();
  return `${GRAPH_API_BASE_URL}/${graphVersion}/${path}`;
};

const graphGet = async (path: string, params: Record<string, unknown>) => {
  const { pageAccessToken } = loadMetaCreatorMarketplaceConfig();

  try {
    const response = await axios.get(graphUrl(path), {
      params: { ...params, access_token: pageAccessToken },
      timeout: 30_000,
    });
    return response.data;
  } catch (error) {
    throw toMetaApiError(error);
  }
};

const graphPost = async (path: string, body: Record<string, unknown>) => {
  const { pageAccessToken } = loadMetaCreatorMarketplaceConfig();
  try {
    const response = await axios.post(
      graphUrl(path),
      { ...body, access_token: pageAccessToken },
      { headers: { 'Content-Type': 'application/json' }, timeout: 30_000 },
    );
    return response.data;
  } catch (error) {
    throw toMetaApiError(error);
  }
};

const jsonList = (values?: string[]) => (values && values.length ? JSON.stringify(values) : undefined);

// ─── Creator Discovery API ────────────────────────────────────────────────────

/** Fields cheap enough to request on every search result row. */
const SEARCH_FIELDS = [
  'id',
  'username',
  'biography',
  'country',
  'gender',
  'age_bucket',
  'is_account_verified',
  'onboarded_status',
  'profile_picture_url',
  'portfolio_url',
  'email',
  'badges',
  'category',
  'messaging_id',
  'insights.metrics(total_followers)',
].join(',');

/**
 * Detail fields require `username` in the call. Media edges and heavier
 * insights only come back for a single-creator lookup.
 *
 * `has_brand_partnership_experience`, `past_brand_partnership_partners`, and
 * `branded_content_media` are intentionally absent: combining them with the
 * profile + recent_media set trips Meta's payload ceiling (error code 1,
 * "reduce the amount of data") and kills the whole lookup. They are fetched
 * in a second, best-effort call in getMarketplaceCreatorDetail.
 *
 * Media metrics must be requested as insights.metrics(...) — flat
 * likes/comments/views/shares subfields return nothing on the live API.
 */
const DETAIL_FIELDS = [
  'id',
  'username',
  'biography',
  'country',
  'gender',
  'age_bucket',
  'is_account_verified',
  'onboarded_status',
  'profile_picture_url',
  'portfolio_url',
  'email',
  'badges',
  'category',
  'messaging_id',
  'is_brand_following_creator',
  'is_creator_following_brand',
  'insights.metrics(total_followers)',
  'recent_media.limit(10){id,media_type,product_type,permalink,thumbnail_url,creation_time,caption,insights.metrics(likes,comments,views,shares)}',
].join(',');

/** Second-call fields: partnership history + branded content (see note above). */
const DETAIL_ENRICHMENT_FIELDS = [
  'id',
  'has_brand_partnership_experience',
  'past_brand_partnership_partners',
  'branded_content_media.limit(6){id,media_type,product_type,permalink,thumbnail_url,creation_time,caption,tagged_brand,insights.metrics(likes,comments,views,shares)}',
].join(',');

export const searchMarketplaceCreators = async (filters: CreatorSearchFilters) => {
  if (isSourcingToolMockMode()) return mockSearchCreators(filters);

  const { igUserId } = loadMetaCreatorMarketplaceConfig();

  // Meta rejects username lookups combined with other filters; keep them exclusive.
  const params: Record<string, unknown> = filters.username
    ? { username: filters.username }
    : {
        query: filters.query || undefined,
        creator_countries: jsonList(filters.creatorCountries),
        creator_min_followers: filters.creatorMinFollowers,
        creator_max_followers: filters.creatorMaxFollowers,
        creator_age_bucket: filters.creatorAgeBucket,
        creator_gender: filters.creatorGender,
        creator_interests: jsonList(filters.creatorInterests),
        creator_language: jsonList(filters.creatorLanguage),
        major_audience_age_bucket: filters.majorAudienceAgeBucket,
        major_audience_gender: filters.majorAudienceGender,
        major_audience_countries: jsonList(filters.majorAudienceCountries),
        similar_to_creators: jsonList(filters.similarToCreators),
        recommendation_type: filters.recommendationType,
        creator_latest_post_activity: filters.creatorLatestPostActivity,
        creator_follower_growth: filters.creatorFollowerGrowth,
        verified_account: filters.verifiedAccount,
        has_public_contact_email: filters.hasPublicContactEmail,
        exclude_messaged_creators: filters.excludeMessagedCreators,
      };

  return graphGet(`${igUserId}/creator_marketplace_creators`, {
    ...params,
    fields: SEARCH_FIELDS,
    limit: filters.limit ?? 25,
    after: filters.after || undefined,
  });
};

export const getMarketplaceCreatorDetail = async (username: string) => {
  if (isSourcingToolMockMode()) return mockCreatorDetail(username);

  const { igUserId } = loadMetaCreatorMarketplaceConfig();

  const response = await graphGet(`${igUserId}/creator_marketplace_creators`, {
    username,
    fields: DETAIL_FIELDS,
  });

  // Best-effort enrichment: partnership history + branded content cannot ride
  // the main call (Meta's payload ceiling, error code 1) and intermittently
  // fail even alone, so they must never sink the lookup.
  const creator = Array.isArray(response?.data) ? response.data[0] : undefined;
  if (creator) {
    try {
      const enrichment = await graphGet(`${igUserId}/creator_marketplace_creators`, {
        username,
        fields: DETAIL_ENRICHMENT_FIELDS,
      });
      const enriched = Array.isArray(enrichment?.data) ? enrichment.data[0] : undefined;
      if (enriched?.has_brand_partnership_experience != null) {
        creator.has_brand_partnership_experience = enriched.has_brand_partnership_experience;
      }
      if (enriched?.past_brand_partnership_partners) {
        creator.past_brand_partnership_partners = enriched.past_brand_partnership_partners;
      }
      if (enriched?.branded_content_media) {
        creator.branded_content_media = enriched.branded_content_media;
      }
    } catch (error) {
      console.warn(
        `[sourcing] partnership/branded-content enrichment unavailable for ${username}:`,
        error instanceof MetaApiError ? error.message : error,
      );
    }
  }

  return response;
};

// ─── Creator Messaging API ────────────────────────────────────────────────────

export interface PartnershipMessagePayload {
  text?: string;
  attachment?: { type: 'image' | 'audio' | 'video' | 'file'; url: string };
}

export const sendPartnershipMessage = async (messagingId: string, payload: PartnershipMessagePayload) => {
  if (isSourcingToolMockMode()) return mockSendMessage(messagingId, payload);

  const { pageId } = loadMetaCreatorMarketplaceConfig();

  const message = payload.attachment
    ? { attachment: { type: payload.attachment.type, payload: { url: payload.attachment.url } } }
    : { text: payload.text };

  return graphPost(`${pageId}/messages`, {
    recipient: { id: messagingId },
    message,
    folder: 'partnership',
  });
};

export const listPartnershipConversations = async (after?: string) => {
  if (isSourcingToolMockMode()) return mockListConversations();

  const { pageId } = loadMetaCreatorMarketplaceConfig();
  return graphGet(`${pageId}/conversations`, {
    platform: 'instagram',
    folder: 'partnership',
    fields: 'id,updated_time,folder,participants',
    after: after || undefined,
  });
};

export const getConversationMessages = async (conversationId: string, after?: string) => {
  if (isSourcingToolMockMode()) return mockConversationMessages(conversationId);

  return graphGet(`${conversationId}/messages`, {
    fields: 'id,created_time,from,to,message',
    after: after || undefined,
  });
};
