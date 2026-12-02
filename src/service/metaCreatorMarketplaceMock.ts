/**
 * Mock fixtures for the Meta Creator Marketplace integration.
 *
 * Active only when SOURCING_TOOL_MOCK=true. Replaces the Meta HTTP layer with
 * deterministic local data shaped exactly like Discovery/Messaging API
 * responses, so the full admin flow can be demonstrated for App Review
 * without advanced access. Everything downstream (SourcedCreator upserts,
 * shortlists, outreach limits, message logs) runs for real against the DB.
 *
 * All profiles are fictional. Avatars are generated initials (ui-avatars),
 * post thumbnails are picsum placeholders keyed by a stable seed.
 */

import { CreatorSearchFilters, PartnershipMessagePayload } from './metaCreatorMarketplaceService';

const avatar = (seed: string, background: string) =>
  `https://ui-avatars.com/api/?name=${encodeURIComponent(seed)}&background=${background}&color=fff&size=256&bold=true`;

const thumb = (seed: string) => `https://picsum.photos/seed/${seed}/640/640`;

interface MockMedia {
  id: string;
  media_type: string;
  product_type: string;
  permalink: string;
  thumbnail_url: string;
  creation_time: string;
  caption: string;
  likes: number;
  comments: number;
  views: number | null;
  shares: number;
  tagged_brand?: string;
}

interface MockCreator {
  id: string;
  username: string;
  biography: string;
  country: string;
  gender: 'male' | 'female';
  age_bucket: string;
  is_account_verified: boolean;
  onboarded_status: string;
  profile_picture_url: string;
  portfolio_url: string | null;
  email: string | null;
  category: string;
  badges: string[];
  messaging_id: string | null;
  followers: number;
  interests: string[];
  has_brand_partnership_experience: boolean;
  past_brand_partnership_partners: string[];
  recent_media: MockMedia[];
  branded_content_media: MockMedia[];
}

const media = (
  creatorSeed: string,
  index: number,
  caption: string,
  views: number,
  taggedBrand?: string,
): MockMedia => ({
  id: `mock_media_${creatorSeed}_${index}`,
  media_type: 'VIDEO',
  product_type: 'REELS',
  permalink: 'https://www.instagram.com/reel/mock/',
  thumbnail_url: thumb(`${creatorSeed}${index}`),
  creation_time: new Date(Date.now() - index * 5 * 86_400_000).toISOString(),
  caption,
  likes: Math.round(views * 0.08),
  comments: Math.round(views * 0.006),
  views,
  shares: Math.round(views * 0.01),
  ...(taggedBrand ? { tagged_brand: taggedBrand } : {}),
});

const creator = (args: {
  seed: string;
  username: string;
  bio: string;
  country: string;
  gender: 'male' | 'female';
  ageBucket: string;
  verified?: boolean;
  onboarded?: boolean;
  messageable?: boolean;
  category: string;
  interests: string[];
  followers: number;
  badges?: string[];
  avatarBg: string;
  email?: string;
  portfolio?: boolean;
  partners?: string[];
  captions: string[];
  brandedCaption?: { caption: string; brand: string };
}): MockCreator => {
  const onboarded = args.onboarded !== false;
  const messageable = (args.messageable ?? onboarded) && args.followers <= 250_000;
  return {
    id: `17841400000${args.seed}`,
    username: args.username,
    biography: args.bio,
    country: args.country,
    gender: args.gender,
    age_bucket: args.ageBucket,
    is_account_verified: Boolean(args.verified),
    onboarded_status: onboarded ? 'onboarded' : 'not_onboarded',
    profile_picture_url: avatar(args.username, args.avatarBg),
    portfolio_url: args.portfolio ? `https://linktr.ee/${args.username}` : null,
    email: args.email ?? null,
    category: args.category,
    badges: args.badges ?? [],
    messaging_id: messageable ? `94292570820${args.seed}` : null,
    followers: args.followers,
    interests: args.interests,
    has_brand_partnership_experience: (args.partners ?? []).length > 0,
    past_brand_partnership_partners: args.partners ?? [],
    recent_media: args.captions.map((caption, index) =>
      media(args.seed, index + 1, caption, Math.round(args.followers * (0.9 - index * 0.15))),
    ),
    branded_content_media: args.brandedCaption
      ? [
          media(
            `${args.seed}b`,
            1,
            args.brandedCaption.caption,
            Math.round(args.followers * 0.7),
            args.brandedCaption.brand,
          ),
        ]
      : [],
  };
};

/** 12 fictional creators skewed to Cult Creative's SEA markets. */
export const MOCK_CREATORS: MockCreator[] = [
  creator({
    seed: '001',
    username: 'aina.makanlagi',
    bio: 'KL food diaries. Mamak reviews, cafe hops & home recipes. Halal eats only.',
    country: 'MY',
    gender: 'female',
    ageBucket: '25_to_34',
    verified: true,
    category: 'Food Blogger',
    interests: ['FOOD_AND_DRINK', 'TRAVEL_AND_LEISURE_ACTIVITIES'],
    followers: 84_200,
    badges: ['Branded content', 'Engaging reels', 'Responsive'],
    avatarBg: '1340FF',
    email: 'hello.ainamakan@example.com',
    portfolio: true,
    partners: ['grabfoodmy', 'tealivemy'],
    captions: [
      'Rating every nasi lemak in Bangsar so you don\u2019t have to, part 3',
      'RM10 lunch challenge at Lot 10 food court',
      '3-ingredient kuih recipe my grandma taught me',
    ],
    brandedCaption: { caption: 'My go-to bubble tea order this Ramadan (ad)', brand: 'tealivemy' },
  }),
  creator({
    seed: '002',
    username: 'danial.liftheavy',
    bio: 'Strength coach, Subang. Progressive overload & roti canai in equal measure.',
    country: 'MY',
    gender: 'male',
    ageBucket: '25_to_34',
    category: 'Fitness Trainer',
    interests: ['FITNESS_AND_WORKOUTS', 'FOOD_AND_DRINK'],
    followers: 41_700,
    badges: ['Strong hooks'],
    avatarBg: '231F20',
    captions: [
      'Fix your deadlift lockout with this one cue',
      'What I eat on a cutting day, Malaysian edition',
      'Gym anxiety is real. Here\u2019s how my clients beat it',
    ],
  }),
  creator({
    seed: '003',
    username: 'cheryl.skinlab',
    bio: 'Pharmacist decoding skincare ingredients. No miracle claims, just chemistry.',
    country: 'SG',
    gender: 'female',
    ageBucket: '25_to_34',
    verified: true,
    category: 'Beauty Reviewer',
    interests: ['BEAUTY', 'SCIENCE_AND_TECH'],
    followers: 128_400,
    badges: ['Partnership ads', 'Branded content', 'Responsive'],
    avatarBg: '8859FE',
    email: 'cheryl.skinlab@example.com',
    portfolio: true,
    partners: ['wardahmy', 'watsonsmy'],
    captions: [
      'Niacinamide percentages: when more is actually worse',
      'Drugstore sunscreen showdown, SG humidity test',
      'Reading an INCI list in 60 seconds',
    ],
    brandedCaption: { caption: 'Testing the new ceramide line for 30 days (paid partnership)', brand: 'wardahmy' },
  }),
  creator({
    seed: '004',
    username: 'apai.jalanjalan',
    bio: 'Budget travel across Borneo & beyond. 34 countries on a backpack budget.',
    country: 'MY',
    gender: 'male',
    ageBucket: '35_to_44',
    category: 'Travel Creator',
    interests: ['TRAVEL_AND_LEISURE_ACTIVITIES'],
    followers: 212_000,
    badges: ['Engaging reels'],
    avatarBg: '0F8A4C',
    portfolio: true,
    captions: [
      'Kuching to Bako National Park for under RM50',
      'Overnight bus survival kit, 12 years of mistakes',
      'The kopitiam breakfast map of Sarawak',
    ],
  }),
  creator({
    seed: '005',
    username: 'tasha.mainpiano',
    bio: 'Piano covers of P. Ramlee classics & chart hits. Weekly tutorials.',
    country: 'MY',
    gender: 'female',
    ageBucket: '18_to_24',
    category: 'Musician',
    interests: ['MUSIC_AND_AUDIO', 'PERFORMING_ARTS'],
    followers: 18_900,
    avatarBg: 'C2410C',
    captions: [
      'Getaran Jiwa but it\u2019s a lo-fi arrangement',
      'Learn this TikTok hook in 4 minutes, beginner friendly',
      'My practice routine as a self-taught pianist',
    ],
  }),
  creator({
    seed: '006',
    username: 'brian.techreview.sg',
    bio: 'Honest gadget reviews for SEA buyers. Local pricing, local warranty talk.',
    country: 'SG',
    gender: 'male',
    ageBucket: '25_to_34',
    category: 'Tech Reviewer',
    interests: ['SCIENCE_AND_TECH', 'GAMES_PUZZLES_AND_PLAY'],
    followers: 96_500,
    badges: ['Strong hooks', 'Responsive'],
    avatarBg: '0E7490',
    email: 'brian.reviews@example.com',
    partners: ['shopee_sg'],
    captions: [
      'This RM1,200 phone beats flagships at one thing',
      'Mechanical keyboards under S$100, ranked',
      'Why your power bank claims fake capacity',
    ],
    brandedCaption: { caption: '9.9 sale picks I actually use (paid partnership)', brand: 'shopee_sg' },
  }),
  creator({
    seed: '007',
    username: 'nadia.sewsimple',
    bio: 'Slow fashion & upcycling. Thrift flips every Thursday. Shah Alam based.',
    country: 'MY',
    gender: 'female',
    ageBucket: '25_to_34',
    category: 'Fashion Creator',
    interests: ['FASHION', 'VISUAL_ARTS_ARCHITECTURE_AND_CRAFTS'],
    followers: 33_100,
    badges: ['Engaging reels'],
    avatarBg: '9D174D',
    portfolio: true,
    captions: [
      'RM8 bundle find to raya outfit, full process',
      'Visible mending that actually looks good',
      'My month without buying anything new',
    ],
  }),
  creator({
    seed: '008',
    username: 'encikkebunkecil',
    bio: 'Balcony gardening in the tropics. Growing chillies, herbs & patience.',
    country: 'MY',
    gender: 'male',
    ageBucket: '45_to_54',
    category: 'Home & Garden',
    interests: ['HOME_AND_GARDEN'],
    followers: 12_400,
    avatarBg: '3F6212',
    captions: [
      'Cili padi from seed in a condo balcony, week 6',
      'Stop killing your pandan. Watering schedule inside',
      'Compost in a small space without the smell',
    ],
  }),
  creator({
    seed: '009',
    username: 'liyana.reads',
    bio: 'BookTok but make it Malaysian. Local lit, translated gems & library hauls.',
    country: 'MY',
    gender: 'female',
    ageBucket: '18_to_24',
    category: 'Book Reviewer',
    interests: ['BOOKS_AND_LITERATURE', 'EDUCATION_AND_LEARNING'],
    followers: 27_800,
    badges: ['Responsive'],
    avatarBg: '6D28D9',
    email: 'liyana.reads@example.com',
    captions: [
      '5 Malaysian novels that should be on your shelf',
      'Reading vlog: 24 hours, 3 kopitiams, 1 finished book',
      'The BIG Bad Wolf haul nobody asked for',
    ],
  }),
  creator({
    seed: '010',
    username: 'farhan.padangbola',
    bio: 'Grassroots football. Skills, drills & Liga Super breakdowns.',
    country: 'MY',
    gender: 'male',
    ageBucket: '18_to_24',
    category: 'Sports Creator',
    interests: ['SPORTS'],
    followers: 67_300,
    badges: ['Strong hooks', 'Engaging reels'],
    avatarBg: 'B91C1C',
    captions: [
      'First touch drill you can do against any wall',
      'Rating viral skill moves: which actually work in a match',
      'Futsal court etiquette nobody teaches you',
    ],
  }),
  creator({
    seed: '011',
    username: 'mega.kucingclub',
    bio: 'Three rescue cats, one small flat. Adoption advocacy & cat care tips.',
    country: 'ID',
    gender: 'female',
    ageBucket: '25_to_34',
    category: 'Pet Creator',
    interests: ['ANIMALS_AND_PETS'],
    followers: 154_600,
    badges: ['Branded content', 'Engaging reels'],
    avatarBg: 'A16207',
    partners: ['whiskas_id'],
    captions: [
      'Introducing a new rescue to resident cats, day by day',
      'Vet-approved wet food feeding schedule',
      'Why your cat bites you at 5am (it\u2019s not hunger)',
    ],
    brandedCaption: { caption: 'Mealtime routine with the trio (paid partnership)', brand: 'whiskas_id' },
  }),
  creator({
    seed: '012',
    username: 'thegrandretiree',
    bio: 'Retired teacher sharing history walks through old KL. 280K strong komuniti.',
    country: 'MY',
    gender: 'male',
    ageBucket: '65_and_above',
    verified: true,
    onboarded: true,
    // Over Meta's 250K messaging cap: demos the "messaging unavailable" state.
    messageable: false,
    category: 'History & Culture',
    interests: ['HISTORY_AND_PHILOSOPHY', 'TRAVEL_AND_LEISURE_ACTIVITIES'],
    followers: 281_900,
    badges: ['Branded content'],
    avatarBg: '44403C',
    captions: [
      'The shophouse on Jalan Sultan older than Merdeka',
      'What Chow Kit looked like in 1965, then vs now',
      'Kereta api stories: the old KTM line walk',
    ],
  }),
];

// ─── Discovery API (search) ───────────────────────────────────────────────────

const inBucketRange = (followers: number, min?: number, max?: number) =>
  (min == null || followers >= min) && (max == null || followers <= max);

const matchesQuery = (candidate: MockCreator, query?: string) => {
  if (!query) return true;
  const haystack = [
    candidate.username,
    candidate.biography,
    candidate.category,
    ...candidate.interests,
    ...candidate.recent_media.map((item) => item.caption),
  ]
    .join(' ')
    .toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .some((term) => haystack.includes(term));
};

/** Strip mock-internal fields so the payload matches the live API shape. */
const toApiShape = (candidate: MockCreator) => {
  const { followers, interests, ...rest } = candidate;
  return {
    ...rest,
    insights: {
      data: [{ name: 'total_followers', total_value: { value: followers } }],
    },
  };
};

const PAGE_SIZE_DEFAULT = 25;

export const mockSearchCreators = (filters: CreatorSearchFilters) => {
  let results = MOCK_CREATORS;

  if (filters.username) {
    const target = filters.username.trim().toLowerCase().replace(/^@/, '');
    results = results.filter((candidate) => candidate.username.toLowerCase() === target);
  } else {
    results = results.filter(
      (candidate) =>
        matchesQuery(candidate, filters.query) &&
        (!filters.creatorCountries?.length || filters.creatorCountries.includes(candidate.country)) &&
        inBucketRange(candidate.followers, filters.creatorMinFollowers, filters.creatorMaxFollowers) &&
        (!filters.creatorAgeBucket || candidate.age_bucket === filters.creatorAgeBucket) &&
        (!filters.creatorGender || candidate.gender === filters.creatorGender) &&
        (!filters.creatorInterests?.length ||
          filters.creatorInterests.some((interest) => candidate.interests.includes(interest))) &&
        (filters.verifiedAccount == null || candidate.is_account_verified === filters.verifiedAccount),
    );
  }

  const limit = filters.limit ?? PAGE_SIZE_DEFAULT;
  const offset = filters.after ? parseInt(filters.after, 10) || 0 : 0;
  const page = results.slice(offset, offset + limit);
  const nextOffset = offset + limit;
  const hasMore = nextOffset < results.length;

  return {
    data: page.map(toApiShape),
    paging: hasMore
      ? { cursors: { after: String(nextOffset) }, next: `mock://creators?after=${nextOffset}` }
      : { cursors: {} },
  };
};

export const mockCreatorDetail = (username: string) => {
  const target = username.trim().toLowerCase().replace(/^@/, '');
  const match = MOCK_CREATORS.find((candidate) => candidate.username.toLowerCase() === target);
  return { data: match ? [toApiShape(match)] : [] };
};

// ─── Messaging API ────────────────────────────────────────────────────────────

/**
 * In-memory conversation store so a demo send shows up in Conversations.
 * Reset on process restart, which is fine for a screencast.
 */
const mockThreads = new Map<
  string,
  {
    id: string;
    updated_time: string;
    messages: Array<{ id: string; created_time: string; from: object; to: object; message: string }>;
  }
>();

let mockMessageCounter = 0;

export const mockSendMessage = (messagingId: string, payload: PartnershipMessagePayload) => {
  const target = MOCK_CREATORS.find((candidate) => candidate.messaging_id === messagingId);
  if (!target) {
    // Mirrors Meta's "creator not onboarded" error shape for unknown recipients.
    const error: any = new Error(
      'This creator is not available for messaging via the Partnership Messaging API (mock).',
    );
    error.status = 400;
    throw error;
  }

  mockMessageCounter += 1;
  const messageId = `mid.mock${String(mockMessageCounter).padStart(4, '0')}`;
  const now = new Date().toISOString();

  const thread = mockThreads.get(messagingId) ?? {
    id: `mock_thread_${messagingId}`,
    updated_time: now,
    messages: [],
  };
  thread.updated_time = now;
  thread.messages.push({
    id: messageId,
    created_time: now,
    from: { username: 'cultcreativeasia', id: 'mock_brand_page' },
    to: { data: [{ username: target.username, id: messagingId }] },
    message: payload.text ?? `[${payload.attachment?.type ?? 'attachment'}]`,
  });
  mockThreads.set(messagingId, thread);

  return { recipient_id: messagingId, message_id: messageId };
};

export const mockListConversations = () => ({
  data: [...mockThreads.values()]
    .sort((a, b) => b.updated_time.localeCompare(a.updated_time))
    .map((thread) => ({ id: thread.id, updated_time: thread.updated_time, folder: 'partnership' })),
});

export const mockConversationMessages = (conversationId: string) => {
  const thread = [...mockThreads.values()].find((candidate) => candidate.id === conversationId);
  return { data: thread ? [...thread.messages].reverse() : [] };
};
