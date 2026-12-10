import { Client } from 'pg';
import { getIo } from '@configs/socket';
import { isPrimaryInstance } from '@utils/instance';

/**
 * Live Master List updates.
 *
 * Database triggers (migration 20261210120000_masterlist_sheet_iterations) send a
 * 'masterlist_changed' notice, after commit, whenever a row the masterlist shows changes, whatever
 * wrote it: an admin, a client's decision, an approval link, a script. This listens for those
 * notices and tells the campaign's socket room which part of the sheet to refetch:
 *
 *   'masterlist:changed' { campaignId, parts: ('pitches' | 'sheet')[] }
 *
 * No data rides along, only "refetch": the plain campaign room can be joined by anyone, and the
 * refetch goes through the normal access-checked endpoints.
 */

const CHANNEL = 'masterlist_changed';
export const MASTERLIST_CHANGED_EVENT = 'masterlist:changed';

export type MasterlistPart = 'pitches' | 'sheet';

/** Which part of the sheet a table feeds. Keep in step with the triggers in the migration. */
const PART_BY_TABLE: Record<string, MasterlistPart> = {
  Pitch: 'pitches',
  ShortListedCreator: 'pitches',
  CampaignSheetOption: 'sheet',
  CampaignSheetValue: 'sheet',
  Submission: 'sheet',
  CreatorAgreement: 'sheet',
  ReimbursementReceipt: 'sheet',
};

// A burst of writes (bulk approve, adding 30 creators) becomes one event: send once things go
// quiet for DEBOUNCE_MS, but never hold an event longer than MAX_WAIT_MS.
const DEBOUNCE_MS = 400;
const MAX_WAIT_MS = 2000;
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 30_000;

interface Pending {
  parts: Set<MasterlistPart>;
  timer: NodeJS.Timeout;
  firstAt: number;
}

const pending = new Map<string, Pending>();

const flush = (campaignId: string) => {
  const entry = pending.get(campaignId);
  if (!entry) return;
  pending.delete(campaignId);
  clearTimeout(entry.timer);
  try {
    getIo()
      .to(campaignId)
      .emit(MASTERLIST_CHANGED_EVENT, { campaignId, parts: [...entry.parts] });
  } catch (error) {
    console.error('[masterlist-live] could not emit:', (error as Error).message);
  }
};

export const queueMasterlistChange = (campaignId: string, part: MasterlistPart) => {
  const now = Date.now();
  const entry = pending.get(campaignId);
  if (entry) {
    entry.parts.add(part);
    clearTimeout(entry.timer);
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, entry.firstAt + MAX_WAIT_MS - now));
    entry.timer = setTimeout(() => flush(campaignId), wait);
    return;
  }
  pending.set(campaignId, {
    parts: new Set([part]),
    firstAt: now,
    timer: setTimeout(() => flush(campaignId), DEBOUNCE_MS),
  });
};

/** Reads one notice: { campaignId, table }. Anything else is ignored. */
export const parseNotice = (payload: string | undefined): { campaignId: string; part: MasterlistPart } | null => {
  if (!payload) return null;
  try {
    const { campaignId, table } = JSON.parse(payload) as { campaignId?: unknown; table?: unknown };
    const part = typeof table === 'string' ? PART_BY_TABLE[table] : undefined;
    if (typeof campaignId !== 'string' || !campaignId || !part) return null;
    return { campaignId, part };
  } catch {
    return null;
  }
};

// Prisma-only options in DATABASE_URL that `pg` doesn't understand.
const PRISMA_ONLY_PARAMS = [
  'schema',
  'connection_limit',
  'pool_timeout',
  'socket_timeout',
  'pgbouncer',
  'statement_cache_size',
  'sslidentity',
  'sslpassword',
  'sslaccept',
];

/**
 * LISTEN needs a direct, session-level connection (not a transaction-mode pooler).
 * MASTERLIST_LISTEN_DATABASE_URL overrides DATABASE_URL when the app connects through one.
 */
export const listenConnectionString = (): string | null => {
  const raw = process.env.MASTERLIST_LISTEN_DATABASE_URL || process.env.DATABASE_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    PRISMA_ONLY_PARAMS.forEach((param) => url.searchParams.delete(param));
    return url.toString();
  } catch {
    return raw;
  }
};

let started = false;
let retryMs = RECONNECT_MIN_MS;

const connect = async (): Promise<void> => {
  const connectionString = listenConnectionString();
  if (!connectionString) {
    console.warn('[masterlist-live] no DATABASE_URL, live masterlist updates are off');
    return;
  }

  const client = new Client({ connectionString, application_name: 'masterlist-live' });
  let reconnecting = false;
  const reconnect = (reason: string) => {
    if (reconnecting) return;
    reconnecting = true;
    console.warn(`[masterlist-live] connection lost (${reason}), retrying in ${retryMs / 1000}s`);
    client.removeAllListeners();
    client.end().catch(() => undefined);
    setTimeout(() => {
      connect().catch(() => undefined);
    }, retryMs);
    retryMs = Math.min(retryMs * 2, RECONNECT_MAX_MS);
  };

  client.on('notification', (msg) => {
    if (msg.channel !== CHANNEL) return;
    const notice = parseNotice(msg.payload);
    if (notice) queueMasterlistChange(notice.campaignId, notice.part);
  });
  client.on('error', (error) => reconnect(error.message));
  client.on('end', () => reconnect('closed'));

  try {
    await client.connect();
    await client.query(`LISTEN ${CHANNEL}`);
    retryMs = RECONNECT_MIN_MS;
    console.log('[masterlist-live] listening for masterlist changes');
  } catch (error) {
    reconnect((error as Error).message);
  }
};

/**
 * Started once from server.ts. Only the primary copy listens: every copy would get each notice,
 * and the Redis adapter already delivers the primary's emits to sockets on every copy.
 */
export const startMasterlistLive = (): void => {
  if (started || !isPrimaryInstance || process.env.MASTERLIST_LIVE_DISABLED === 'true') return;
  started = true;
  connect().catch((error) => console.error('[masterlist-live] could not start:', error));
};
