import fs from 'fs';
import path from 'path';
import { followerReadingWrite, guestCopyReadings } from '../src/utils/followerReadingWriter';

describe('followerReadingWrite', () => {
  it('saves the platform column and logs where the count came from', () => {
    expect(
      followerReadingWrite({
        platform: 'tiktok',
        followerCount: 11500,
        source: 'SCRAPE',
        actorId: 'admin-1',
        campaignId: 'c639',
      }),
    ).toEqual({
      manualTiktokFollowerCount: 11500,
      followerReadings: {
        create: { platform: 'tiktok', followerCount: 11500, source: 'SCRAPE', actorId: 'admin-1', campaignId: 'c639' },
      },
    });
  });

  it('writes only the general column for Threads and unknown platforms', () => {
    for (const platform of ['threads', null] as const) {
      const data = followerReadingWrite({ platform, followerCount: 800, source: 'SCRAPE', includeGeneral: true });
      expect(data).toMatchObject({ manualFollowerCount: 800 });
      expect(data).not.toHaveProperty('manualInstagramFollowerCount');
      expect(data).not.toHaveProperty('manualTiktokFollowerCount');
    }
  });

  it('logs a cleared count as null', () => {
    expect(
      followerReadingWrite({ platform: null, followerCount: null, source: 'ADMIN_TYPED', includeGeneral: true }),
    ).toMatchObject({
      manualFollowerCount: null,
      followerReadings: { create: { followerCount: null, platform: null } },
    });
  });
});

describe('guestCopyReadings', () => {
  it('logs one reading per copied follower field', () => {
    expect(guestCopyReadings({ manualTiktokFollowerCount: 11500, manualTiktokEngagementRate: 4 } as never)).toEqual({
      followerReadings: { create: [{ platform: 'tiktok', followerCount: 11500, source: 'GUEST_COPY' }] },
    });
    expect(guestCopyReadings({})).toEqual({});
  });
});

// Every saved follower count must go through followerReadingWrite, so its source and time are logged.
describe('follower count writes', () => {
  const srcDir = path.join(__dirname, '../src');
  const allowed = new Set(['utils/followerReadingWriter.ts']);
  // An assignment, or an object key set to anything but a select/where/orderBy/type value.
  const write =
    /\.manual(?:Instagram|Tiktok)?FollowerCount\s*=[^=]|(?:^|[{,]\s*)manual(?:Instagram|Tiktok)?FollowerCount\s*:(?!\s*(?:true|false|number)\b|\s*\{|\s*'(?:asc|desc)')/;

  const files = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === 'scripts' ? [] : files(full);
      return entry.name.endsWith('.ts') ? [full] : [];
    });

  it('only happen in followerReadingWrite', () => {
    const offenders = files(srcDir).flatMap((file) => {
      const relative = path.relative(srcDir, file);
      if (allowed.has(relative)) return [];
      return fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .map((line, index) => ({ line: line.trim(), at: `${relative}:${index + 1}` }))
        .filter(({ line }) => !line.startsWith('//') && !line.startsWith('*') && write.test(line))
        .map(({ line, at }) => `${at}  ${line}`);
    });

    expect(offenders).toEqual([]);
  });
});
