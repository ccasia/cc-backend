const emit = jest.fn();
const to = jest.fn(() => ({ emit }));

jest.mock('../src/config/socket', () => ({ getIo: () => ({ to }) }));
jest.mock('pg', () => ({ Client: jest.fn() }));

import {
  MASTERLIST_CHANGED_EVENT,
  listenConnectionString,
  parseNotice,
  queueMasterlistChange,
} from '../src/modules/masterlist-live/masterlist-live';

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
});

afterEach(() => {
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

describe('parseNotice', () => {
  it('maps each table to the part of the sheet it feeds', () => {
    expect(parseNotice('{"campaignId":"c1","table":"Pitch"}')).toEqual({ campaignId: 'c1', part: 'pitches' });
    expect(parseNotice('{"campaignId":"c1","table":"ShortListedCreator"}')).toEqual({
      campaignId: 'c1',
      part: 'pitches',
    });
    expect(parseNotice('{"campaignId":"c1","table":"CampaignSheetValue"}')).toEqual({
      campaignId: 'c1',
      part: 'sheet',
    });
    expect(parseNotice('{"campaignId":"c1","table":"ReimbursementReceipt"}')).toEqual({
      campaignId: 'c1',
      part: 'sheet',
    });
  });

  it('ignores unknown tables, missing ids and bad JSON', () => {
    expect(parseNotice('{"campaignId":"c1","table":"User"}')).toBeNull();
    expect(parseNotice('{"table":"Pitch"}')).toBeNull();
    expect(parseNotice('not json')).toBeNull();
    expect(parseNotice(undefined)).toBeNull();
  });
});

describe('queueMasterlistChange', () => {
  it('merges a burst into one event per campaign, with every part that changed', () => {
    queueMasterlistChange('c1', 'pitches');
    queueMasterlistChange('c1', 'pitches');
    queueMasterlistChange('c1', 'sheet');
    queueMasterlistChange('c2', 'sheet');
    expect(emit).not.toHaveBeenCalled();

    jest.advanceTimersByTime(400);

    expect(emit).toHaveBeenCalledTimes(2);
    expect(to).toHaveBeenCalledWith('c1');
    expect(emit).toHaveBeenCalledWith(MASTERLIST_CHANGED_EVENT, { campaignId: 'c1', parts: ['pitches', 'sheet'] });
    expect(emit).toHaveBeenCalledWith(MASTERLIST_CHANGED_EVENT, { campaignId: 'c2', parts: ['sheet'] });
  });

  it('never holds an event longer than 2 seconds, even if writes keep coming', () => {
    for (let ms = 0; ms < 2000; ms += 300) {
      queueMasterlistChange('c1', 'pitches');
      jest.advanceTimersByTime(300);
    }
    expect(emit).toHaveBeenCalledTimes(1);
  });
});

describe('listenConnectionString', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });

  it('drops Prisma-only options and keeps the rest (e.g. a Cloud SQL socket host)', () => {
    delete process.env.MASTERLIST_LISTEN_DATABASE_URL;
    process.env.DATABASE_URL =
      'postgresql://u:p@localhost:5432/db?schema=public&connection_limit=5&host=/cloudsql/x&sslmode=require';
    const url = new URL(listenConnectionString() as string);
    expect(url.searchParams.get('schema')).toBeNull();
    expect(url.searchParams.get('connection_limit')).toBeNull();
    expect(url.searchParams.get('host')).toBe('/cloudsql/x');
    expect(url.searchParams.get('sslmode')).toBe('require');
  });

  it('prefers MASTERLIST_LISTEN_DATABASE_URL (a direct connection when the app goes through a pooler)', () => {
    process.env.DATABASE_URL = 'postgresql://u:p@pooler:6432/db';
    process.env.MASTERLIST_LISTEN_DATABASE_URL = 'postgresql://u:p@direct:5432/db';
    expect(listenConnectionString()).toContain('direct:5432');
  });
});
