interface Row {
  id: string;
  name: string;
  status: string;
  companyId: string;
  createdAt: number;
  countries: string[];
}

let rows: Row[] = [];
let blocked: string[] = [];

const matches = (row: Row, where: any): boolean =>
  (where.AND ?? [where]).every((clause: any) =>
    Object.entries(clause).every(([key, value]: [string, any]) => {
      if (key === 'AND') return matches(row, { AND: value });
      if (key === 'id' || key === 'status') return row[key] === value;
      if (key === 'name') return row.name.toLowerCase().includes(value.contains.toLowerCase());
      if (key === 'companyId') return !value.notIn.includes(row.companyId);
      if (key === 'campaignRequirement')
        return value.countries.hasSome.some((country: string) => row.countries.includes(country));
      throw new Error(`Unhandled filter: ${key}`);
    }),
  );

const toCampaign = (row: Row) => ({
  ...row,
  campaignRequirement: { country: row.countries[0], countries: row.countries, language: [], creator_persona: [] },
});

// Same rules as Prisma: the cursor row need not match the filters, it only sets
// the createdAt to start from, and an unknown cursor returns nothing.
const findMany = async ({ take, skip = 0, cursor, where }: any) => {
  const start = cursor && rows.find((row) => row.id === cursor.id);
  if (cursor && !start) return [];
  return rows
    .filter((row) => matches(row, where) && (!start || row.createdAt <= start.createdAt))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(skip, skip + take)
    .map(toCampaign);
};

const findFirst = async ({ where }: any) => {
  const row = rows.find((item) => matches(item, where));
  return row ? toCampaign(row) : null;
};

jest.mock('../src/prisma/prisma', () => ({
  prisma: {
    user: { findUnique: async () => ({ id: 'creator', creator: { interests: [], languages: [] } }) },
    campaign: { findMany: (args: any) => findMany(args), findFirst: (args: any) => findFirst(args) },
  },
}));
jest.mock('../src/utils/getCountry', () => ({ __esModule: true, default: async () => 'Malaysia' }));
jest.mock('../src/service/blockedBrandService', () => ({ getBlockedBrandIds: async () => blocked }));
jest.mock('fluent-ffmpeg', () => ({ setFfmpegPath: jest.fn(), setFfprobePath: jest.fn() }));
jest.mock('amqplib', () => ({}));
jest.mock('../src/config/cloudStorage.config', () => ({}));
jest.mock('../src/config/nodemailer.config', () => ({}));
jest.mock('../src/config/redis', () => ({}));
jest.mock('../src/config/socket', () => ({}));
jest.mock('../src/service/campaignServices', () => ({}));
jest.mock('../src/service/campaignPostExportService', () => ({}));
jest.mock('../src/service/companyService', () => ({}));
jest.mock('../src/service/creatorDiscoveryProfileService', () => ({}));
jest.mock('../src/service/google_sheets/sheets', () => ({}));
jest.mock('../src/service/notificationService', () => ({}));
jest.mock('../src/service/shortlistService', () => ({}));
jest.mock('../src/controller/notificationController', () => ({}));
jest.mock('../src/controller/approvalController', () => ({}));
jest.mock('../src/helper/notification', () => ({}));
jest.mock('../src/modules/campaign/agreement/agreement.service', () => ({}));
jest.mock('../src/modules/gamification', () => ({}));
jest.mock('../src/modules/reimbursement/reimbursement.service', () => ({}));

import { getCampaignsForPublic, matchCampaignWithCreator } from '../src/controller/campaignController';

const campaign = (id: string, createdAt: number, overrides: Partial<Row> = {}): Row => ({
  id,
  name: id,
  status: 'ACTIVE',
  companyId: `company-${id}`,
  createdAt,
  countries: ['Malaysia'],
  ...overrides,
});

const load = async (handler: any, query: Record<string, string>) => {
  const res: any = { json: jest.fn() };
  res.status = jest.fn(() => res);
  await handler({ userId: 'creator', ip: '1.1.1.1', query: { search: '', take: '2', ...query } }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  const { data, metaData } = res.json.mock.calls[0][0];
  return { ids: data.campaigns.map((item: Row) => item.id), lastCursor: metaData.lastCursor };
};

const scrollAll = async (handler: any, query: Record<string, string>) => {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    const result: any = await load(handler, { ...query, ...(cursor && { cursor }) });
    ids.push(...result.ids);
    cursor = result.lastCursor;
    if (!cursor) return ids;
  }
  throw new Error('Scrolling never ended');
};

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  blocked = [];
  rows = [
    campaign('a5', 50),
    campaign('a4', 40),
    campaign('a3', 30),
    campaign('a2', 20),
    campaign('a1', 10),
    campaign('done', 5, { status: 'COMPLETED' }),
  ];
});

describe.each([
  ['creator Discover', matchCampaignWithCreator],
  ['public campaigns', getCampaignsForPublic],
])('%s with a campaign saved from a shared link', (_name, handler) => {
  it('lists newest first when nothing is saved', async () => {
    expect(await load(handler, {})).toEqual({ ids: ['a5', 'a4'], lastCursor: 'a4' });
    expect(await scrollAll(handler, {})).toEqual(['a5', 'a4', 'a3', 'a2', 'a1']);
  });

  it.each(['done', 'deleted'])('ignores a saved campaign that is %s', async (campaignId) => {
    expect(await load(handler, { campaignId })).toEqual({ ids: ['a5', 'a4'], lastCursor: 'a4' });
  });

  it('keeps newer campaigns when the saved one is already on the first page', async () => {
    expect(await load(handler, { campaignId: 'a4' })).toEqual({ ids: ['a5', 'a4'], lastCursor: 'a4' });
  });

  it('adds an older active saved campaign without moving the cursor', async () => {
    expect(await load(handler, { campaignId: 'a2' })).toEqual({ ids: ['a2', 'a5', 'a4'], lastCursor: 'a4' });
  });

  it.each(['a5', 'a4', 'a3', 'a2', 'a1'])('scrolls every campaign exactly once with %s saved', async (campaignId) => {
    const ids = await scrollAll(handler, { campaignId });
    expect([...ids].sort()).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']);
  });

  it('only adds the saved campaign when it matches the search', async () => {
    expect((await load(handler, { campaignId: 'a2', search: 'a5' })).ids).toEqual(['a5']);
  });
});

describe('creator Discover visibility rules', () => {
  it('does not add a saved campaign from another country', async () => {
    rows.push(campaign('sg', 1, { countries: ['Singapore'] }));
    expect((await load(matchCampaignWithCreator, { campaignId: 'sg' })).ids).toEqual(['a5', 'a4']);
  });

  it('does not add a saved campaign from a blocked brand', async () => {
    blocked = ['company-a2'];
    expect((await load(matchCampaignWithCreator, { campaignId: 'a2' })).ids).toEqual(['a5', 'a4']);
  });
});
