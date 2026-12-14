import os from 'os';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import bcrypt from 'bcryptjs';
import { Client } from 'pg';

type Row = Record<string, string | null>;

interface Column {
  name: string;
  type: string;
  nullable: boolean;
  generated: boolean;
  hasDefault: boolean;
}

interface Table {
  name: string;
  columns: Map<string, Column>;
  pk: string[];
  serialPk: boolean;
  uniques: string[][];
}

interface ForeignKey {
  child: string;
  childColumn: string;
  parent: string;
  parentColumn: string;
}

interface Schema {
  tables: Map<string, Table>;
  fks: ForeignKey[];
  multiColumnFks: string[];
}

const SKIP_DOWN = new Set([
  'Notification',
  'BookMarkCampaign',
  'UploadSession',
  'InsightOcrResult',
  'Thread',
  'Invoice',
  'InsightSnapshot',
  'PostEngagementSnapshot',
  'DailyPostEngagementSnapshot',
  'PublicAccess',
  'GuestProfileExtraction',
  'GuestCreatorCreateRequest',
  'Task',
]);

const NATURAL_KEYS: Record<string, string[][]> = {
  Package: [['name', 'credits', 'validityPeriod']],
  Role: [['name']],
};

const CUT_UP = new Set(['User.emailVerificationId']);

const COMPANIONS: Record<string, string[]> = {
  User: ['Creator', 'Admin', 'Client', 'Interest'],
  Creator: ['InstagramUser', 'TiktokUser'],
  InstagramUser: ['InstagramVideo'],
  TiktokUser: ['TiktokVideo'],
  Company: ['Client'],
};

const DEFAULT_TEST_PASSWORD = 'Testing123$';

const FETCH_CHUNK = 1000;
const MAX_PARAMS = 30000;

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

const chunk = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

const uniqueValues = (values: (string | null | undefined)[]) => [
  ...new Set(values.filter((v): v is string => v !== null && v !== undefined)),
];

const connect = async (connectionString: string, label: string) => {
  const client = new Client({
    connectionString,
    application_name: 'copy-campaign',
    types: { getTypeParser: () => (value: string) => value },
  });
  await client.connect();
  await client.query(`SET TIME ZONE 'UTC'; SET DateStyle = 'ISO, YMD'; SET IntervalStyle = 'postgres'`);
  console.log(`Connected to ${label}: ${describeUrl(connectionString)}`);
  return client;
};

const describeUrl = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.hostname}:${u.port || 5432}${u.pathname}`;
  } catch {
    return '(unparseable URL)';
  }
};

async function loadSchema(db: Client): Promise<Schema> {
  const columns = await db.query<{
    table: string;
    column: string;
    type: string;
    nullable: string;
    generated: string;
    default_expr: string | null;
  }>(`
    SELECT c.relname AS table, a.attname AS column, format_type(a.atttypid, a.atttypmod) AS type,
           NOT a.attnotnull AS nullable, a.attgenerated <> '' AS generated,
           pg_get_expr(d.adbin, d.adrelid) AS default_expr
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p')
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attnum > 0 AND NOT a.attisdropped
    ORDER BY c.relname, a.attnum`);

  const tables = new Map<string, Table>();
  const defaults = new Map<string, string | null>();
  for (const c of columns.rows) {
    if (!tables.has(c.table)) {
      tables.set(c.table, { name: c.table, columns: new Map(), pk: [], serialPk: false, uniques: [] });
    }
    tables.get(c.table)!.columns.set(c.column, {
      name: c.column,
      type: c.type,
      nullable: c.nullable === 't',
      generated: c.generated === 't',
      hasDefault: c.default_expr !== null,
    });
    defaults.set(`${c.table}.${c.column}`, c.default_expr);
  }

  const indexes = await db.query<{ table: string; primary: string; columns: string }>(`
    SELECT c.relname AS table, i.indisprimary AS primary,
           array_to_json(ARRAY(
             SELECT a.attname FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum, ord)
             JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum ORDER BY k.ord
           ))::text AS columns
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL`);

  for (const idx of indexes.rows) {
    const table = tables.get(idx.table);
    if (!table) continue;
    const cols = JSON.parse(idx.columns) as string[];
    if (idx.primary === 't') {
      table.pk = cols;
      const def = defaults.get(`${idx.table}.${cols[0]}`);
      table.serialPk = cols.length === 1 && Boolean(def?.startsWith('nextval('));
    }
    if (!table.uniques.some((u) => u.join() === cols.join())) table.uniques.push(cols);
  }
  for (const table of tables.values()) {
    table.uniques.sort((a, b) => Number(b.join() === table.pk.join()) - Number(a.join() === table.pk.join()));
  }

  const fkRows = await db.query<{ child: string; parent: string; child_columns: string; parent_columns: string }>(`
    SELECT cc.relname AS child, pc.relname AS parent,
           array_to_json(ARRAY(
             SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
             JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum ORDER BY k.ord
           ))::text AS child_columns,
           array_to_json(ARRAY(
             SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY k(attnum, ord)
             JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum ORDER BY k.ord
           ))::text AS parent_columns
    FROM pg_constraint con
    JOIN pg_class cc ON cc.oid = con.conrelid
    JOIN pg_class pc ON pc.oid = con.confrelid
    JOIN pg_namespace n ON n.oid = cc.relnamespace AND n.nspname = 'public'
    WHERE con.contype = 'f'`);

  const fks: ForeignKey[] = [];
  const multiColumnFks: string[] = [];
  for (const fk of fkRows.rows) {
    const childCols = JSON.parse(fk.child_columns) as string[];
    const parentCols = JSON.parse(fk.parent_columns) as string[];
    if (childCols.length !== 1) {
      multiColumnFks.push(`${fk.child}(${childCols.join(', ')}) -> ${fk.parent}`);
      continue;
    }
    fks.push({ child: fk.child, childColumn: childCols[0], parent: fk.parent, parentColumn: parentCols[0] });
  }

  return { tables, fks, multiColumnFks };
}

class Collection {
  readonly rows = new Map<string, Map<string, Row>>();
  readonly owned = new Map<string, Set<string>>();
  private readonly requested = new Map<string, Set<string>>();
  private readonly byColumn = new Map<string, Map<string, string>>();

  constructor(
    private readonly db: Client,
    private readonly schema: Schema,
  ) {}

  key(table: string, row: Row): string {
    const { pk } = this.schema.tables.get(table)!;
    if (pk.length === 1) return row[pk[0]] ?? '';
    if (pk.length > 1) return JSON.stringify(pk.map((c) => row[c]));
    return JSON.stringify(
      Object.keys(row)
        .sort()
        .map((c) => row[c]),
    );
  }

  isOwned(table: string, key: string) {
    return this.owned.get(table)?.has(key) ?? false;
  }

  add(table: string, row: Row, owned: boolean): 'new' | 'owned' | null {
    if (!this.rows.has(table)) this.rows.set(table, new Map());
    if (!this.owned.has(table)) this.owned.set(table, new Set());
    const key = this.key(table, row);
    const rows = this.rows.get(table)!;
    if (!rows.has(key)) {
      rows.set(key, row);
      if (owned) this.owned.get(table)!.add(key);
      this.byColumn.clear();
      return 'new';
    }
    if (owned && !this.isOwned(table, key)) {
      this.owned.get(table)!.add(key);
      return 'owned';
    }
    return null;
  }

  async fetch(table: string, column: string, values: string[]): Promise<Row[]> {
    const seenKey = `${table}.${column}`;
    if (!this.requested.has(seenKey)) this.requested.set(seenKey, new Set());
    const seen = this.requested.get(seenKey)!;
    const fresh = values.filter((v) => !seen.has(v));
    fresh.forEach((v) => seen.add(v));
    const out: Row[] = [];
    for (const part of chunk(fresh, FETCH_CHUNK)) {
      const res = await this.db.query<Row>(`SELECT * FROM ${q(table)} WHERE ${q(column)} = ANY($1)`, [part]);
      out.push(...res.rows);
    }
    return out;
  }

  keyOf(table: string, column: string, value: string): string | undefined {
    const t = this.schema.tables.get(table);
    const rows = this.rows.get(table);
    if (!t || !rows) return undefined;
    if (t.pk.length === 1 && t.pk[0] === column) return rows.has(value) ? value : undefined;
    const indexKey = `${table}.${column}`;
    if (!this.byColumn.has(indexKey)) {
      const index = new Map<string, string>();
      rows.forEach((row, key) => {
        const v = row[column];
        if (v !== null && v !== undefined) index.set(v, key);
      });
      this.byColumn.set(indexKey, index);
    }
    return this.byColumn.get(indexKey)!.get(value);
  }
}

async function collect(db: Client, schema: Schema, campaignId: string) {
  const collection = new Collection(db, schema);
  const campaign = await db.query<Row>(`SELECT * FROM "Campaign" WHERE id = $1`, [campaignId]);
  if (campaign.rows.length === 0) throw new Error(`Campaign ${campaignId} not found in the source database`);

  const down = new Map<string, Row[]>();
  const up = new Map<string, Row[]>();
  const push = (queue: Map<string, Row[]>, table: string, row: Row) => {
    if (!queue.has(table)) queue.set(table, []);
    queue.get(table)!.push(row);
  };
  const add = (table: string, row: Row, owned: boolean) => {
    const result = collection.add(table, row, owned);
    if (result === 'new') {
      push(up, table, row);
      if (owned) push(down, table, row);
    } else if (result === 'owned') {
      push(down, table, row);
    }
  };

  add('Campaign', campaign.rows[0], true);
  while (down.size || up.size) {
    const downBatch = [...down.entries()];
    down.clear();
    for (const [table, rows] of downBatch) {
      for (const fk of schema.fks.filter((f) => f.parent === table && !SKIP_DOWN.has(f.child))) {
        const children = await collection.fetch(
          fk.child,
          fk.childColumn,
          uniqueValues(rows.map((r) => r[fk.parentColumn])),
        );
        children.forEach((child) => add(fk.child, child, true));
      }
    }

    const upBatch = [...up.entries()];
    up.clear();
    for (const [table, rows] of upBatch) {
      for (const fk of schema.fks.filter((f) => f.child === table && !CUT_UP.has(`${f.child}.${f.childColumn}`))) {
        const parents = await collection.fetch(
          fk.parent,
          fk.parentColumn,
          uniqueValues(rows.map((r) => r[fk.childColumn])),
        );
        parents.forEach((parent) => add(fk.parent, parent, false));
      }

      for (const childTable of COMPANIONS[table] ?? []) {
        for (const fk of schema.fks.filter((f) => f.child === childTable && f.parent === table)) {
          const children = await collection.fetch(
            childTable,
            fk.childColumn,
            uniqueValues(rows.map((r) => r[fk.parentColumn])),
          );
          children.forEach((child) => add(childTable, child, false));
        }
      }
    }
  }

  return collection;
}

function orderTables(tables: string[], fks: ForeignKey[]): string[][] {
  const deps = new Map(tables.map((t) => [t, new Set<string>()]));
  for (const fk of fks) {
    if (deps.has(fk.child) && deps.has(fk.parent)) deps.get(fk.child)!.add(fk.parent);
  }
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const sccs: string[][] = [];

  const visit = (v: string) => {
    index.set(v, counter);
    low.set(v, counter);
    counter += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of deps.get(v)!) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const scc: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      sccs.push(scc);
    }
  };
  [...tables].sort().forEach((t) => {
    if (!index.has(t)) visit(t);
  });
  return sccs;
}

const TEXT_TYPE = /^(text|character varying|character)\b/;
const JSON_TYPE = /^jsonb?$/;

const fakeEmail = (value: string) =>
  `copied+${crypto.createHash('sha256').update(value.toLowerCase()).digest('hex').slice(0, 12)}@example.invalid`;

function scrubRow(table: Table, row: Row, fkColumns: Set<string>, passwordHash: string): string[] {
  const changed: string[] = [];
  if (table.name === 'User' && table.columns.has('password')) {
    row.password = passwordHash;
    changed.push('password');
  }
  for (const col of table.columns.values()) {
    const value = row[col.name];
    if (table.name === 'User' && col.name === 'password') continue;
    if (value === null || value === undefined || fkColumns.has(col.name)) continue;
    const isText = TEXT_TYPE.test(col.type);
    const isJson = JSON_TYPE.test(col.type);
    let next: string | null | undefined;
    if (isText && /email/i.test(col.name)) {
      next = fakeEmail(value);
    } else if (isText && /phone/i.test(col.name)) {
      next = col.nullable ? null : '+60000000000';
    } else if (isText && /(icnumber|nric|passport|bankaccount|accountnumber)/i.test(col.name)) {
      next = col.nullable ? null : 'redacted';
    } else if ((isText || isJson) && /(password|secret|token)/i.test(col.name)) {
      if (col.nullable) next = null;
      else next = isJson ? 'null' : crypto.randomBytes(24).toString('hex');
    }
    if (next !== undefined && next !== value) {
      row[col.name] = next;
      changed.push(col.name);
    }
  }
  return changed;
}

interface TableReport {
  table: string;
  collected: number;
  owned: number;
  existing: number;
  matched: number;
  inserted: number;
}

async function copy(options: {
  target: Client;
  sourceSchema: Schema;
  targetSchema: Schema;
  collection: Collection;
  write: boolean;
  scrub: boolean;
  passwordHash: string;
}) {
  const { target, sourceSchema, targetSchema, collection, write, scrub, passwordHash } = options;
  const warnings: string[] = [];
  const scrubbed = new Map<string, number>();
  const newUsers: Row[] = [];

  const tables = [...collection.rows.keys()].filter((t) => {
    if (targetSchema.tables.has(t)) return true;
    warnings.push(`${t}: not in the target database, ${collection.rows.get(t)!.size} row(s) skipped`);
    return false;
  });

  const sccs = orderTables(tables, targetSchema.fks);
  const sccOf = new Map<string, number>();
  sccs.forEach((scc, i) => scc.forEach((t) => sccOf.set(t, i)));

  const deferred = targetSchema.fks.filter((fk) => sccOf.has(fk.child) && sccOf.get(fk.child) === sccOf.get(fk.parent));
  for (const fk of deferred) {
    if (!targetSchema.tables.get(fk.child)!.columns.get(fk.childColumn)!.nullable) {
      throw new Error(`Can't order ${fk.child}.${fk.childColumn} -> ${fk.parent}: the cycle has no nullable column`);
    }
  }

  const remap = new Map<string, Map<string, Row>>();
  const resolveRef = (fk: ForeignKey, value: string) => {
    const key = collection.keyOf(fk.parent, fk.parentColumn, value);
    if (key === undefined) return value;
    return remap.get(fk.parent)?.get(key)?.[fk.parentColumn] ?? value;
  };

  const pendingUpdates: { table: Table; pkValues: Row; fk: ForeignKey; value: string }[] = [];
  const reports: TableReport[] = [];

  for (const table of sccs.flat()) {
    const tTable = targetSchema.tables.get(table)!;
    const sTable = sourceSchema.tables.get(table)!;
    const rowsByKey = collection.rows.get(table)!;
    if (!remap.has(table)) remap.set(table, new Map());
    const tableRemap = remap.get(table)!;

    const fksOut = targetSchema.fks.filter((fk) => fk.child === table);
    const fkColumns = new Set(fksOut.map((fk) => fk.childColumn));
    const deferredHere = deferred.filter((fk) => fk.child === table);
    const shared = [...tTable.columns.values()].filter((c) => sTable.columns.has(c.name) && !c.generated);
    const missing = [...tTable.columns.values()].filter(
      (c) => !sTable.columns.has(c.name) && !c.nullable && !c.hasDefault && !c.generated,
    );
    if (missing.length) {
      warnings.push(
        `${table}: target requires ${missing.map((c) => c.name).join(', ')}, which the source doesn't have`,
      );
    }

    const pending = new Map<string, Row>();
    rowsByKey.forEach((source, key) => {
      const row: Row = { ...source };
      for (const fk of fksOut) {
        const value = row[fk.childColumn];
        if (value === null || value === undefined) continue;
        if (CUT_UP.has(`${table}.${fk.childColumn}`)) row[fk.childColumn] = null;
        else row[fk.childColumn] = resolveRef(fk, value);
      }
      pending.set(key, row);
    });

    let existing = 0;
    let matched = 0;
    for (const unique of [...tTable.uniques, ...(NATURAL_KEYS[table] ?? [])]) {
      if (tTable.serialPk && unique.includes(tTable.pk[0])) continue;
      if (!unique.every((c) => sTable.columns.has(c))) continue;
      const candidates = [...pending.entries()].filter(([, row]) =>
        unique.every((c) => row[c] !== null && row[c] !== undefined),
      );
      if (!candidates.length) continue;

      const found = new Map<string, Row>();
      for (const part of chunk(uniqueValues(candidates.map(([, row]) => row[unique[0]])), FETCH_CHUNK)) {
        const res = await target.query<Row>(`SELECT * FROM ${q(table)} WHERE ${q(unique[0])} = ANY($1)`, [part]);
        res.rows.forEach((row) => found.set(JSON.stringify(unique.map((c) => row[c])), row));
      }
      const isPk = unique.join() === tTable.pk.join();
      for (const [key, row] of candidates) {
        const hit = found.get(JSON.stringify(unique.map((c) => row[c])));
        if (!hit) continue;
        tableRemap.set(key, hit);
        pending.delete(key);
        if (isPk) existing += 1;
        else matched += 1;
      }
    }

    const toInsert = [...pending.entries()];
    for (const [key, row] of toInsert) {
      if (scrub) {
        scrubRow(tTable, row, fkColumns, passwordHash).forEach((col) => {
          scrubbed.set(`${table}.${col}`, (scrubbed.get(`${table}.${col}`) ?? 0) + 1);
        });
      }
      tableRemap.set(key, { ...row });
      for (const fk of deferredHere) {
        const value = row[fk.childColumn];
        if (value !== null && value !== undefined) {
          const pkValues: Row = {};
          tTable.pk.forEach((c) => {
            pkValues[c] = row[c];
          });
          pendingUpdates.push({ table: tTable, pkValues, fk, value });
          row[fk.childColumn] = null;
        }
      }
    }

    if (table === 'User') newUsers.push(...toInsert.map(([, row]) => row));

    if (write && toInsert.length) {
      if (tTable.serialPk) {
        const pkCol = tTable.pk[0];
        const cols = shared.filter((c) => c.name !== pkCol);
        for (const [key, row] of toInsert) {
          const res = await target.query<Row>(
            `INSERT INTO ${q(table)} (${cols.map((c) => q(c.name)).join(', ')})
             VALUES (${cols.map((c, i) => `$${i + 1}::${c.type}`).join(', ')}) RETURNING ${q(pkCol)}`,
            cols.map((c) => row[c.name] ?? null),
          );
          tableRemap.set(key, { ...row, [pkCol]: res.rows[0][pkCol] });
        }
        pendingUpdates.forEach((u) => {
          if (u.table === tTable)
            u.pkValues[pkCol] = tableRemap.get(collection.key(table, u.pkValues))?.[pkCol] ?? null;
        });
      } else {
        const perStatement = Math.max(1, Math.floor(MAX_PARAMS / Math.max(1, shared.length)));
        for (const part of chunk(toInsert, perStatement)) {
          const params: (string | null)[] = [];
          const tuples = part.map(([, row]) => {
            const placeholders = shared.map((c) => {
              params.push(row[c.name] ?? null);
              return `$${params.length}::${c.type}`;
            });
            return `(${placeholders.join(', ')})`;
          });
          await target.query(
            `INSERT INTO ${q(table)} (${shared.map((c) => q(c.name)).join(', ')}) VALUES ${tuples.join(', ')}`,
            params,
          );
        }
      }
    }

    reports.push({
      table,
      collected: rowsByKey.size,
      owned: collection.owned.get(table)?.size ?? 0,
      existing,
      matched,
      inserted: toInsert.length,
    });
  }

  if (write) {
    for (const u of pendingUpdates) {
      const value = resolveRef(u.fk, u.value);
      const col = u.table.columns.get(u.fk.childColumn)!;
      const where = u.table.pk.map((c, i) => `${q(c)} = $${i + 2}::${u.table.columns.get(c)!.type}`).join(' AND ');
      await target.query(`UPDATE ${q(u.table.name)} SET ${q(col.name)} = $1::${col.type} WHERE ${where}`, [
        value,
        ...u.table.pk.map((c) => u.pkValues[c] ?? null),
      ]);
    }
  }

  return { reports, warnings, scrubbed, newUsers, deferredUpdates: pendingUpdates.length };
}

function printReport(
  reports: TableReport[],
  warnings: string[],
  scrubbed: Map<string, number>,
  deferredUpdates: number,
  mode: string,
) {
  const pad = (s: string | number, n: number) => String(s).padStart(n);
  console.log(`\n${mode}\n`);
  console.log(
    `${'table'.padEnd(34)}${pad('rows', 7)}${pad('campaign', 10)}${pad('there', 7)}${pad('matched', 9)}${pad('insert', 8)}`,
  );
  for (const r of [...reports].sort((a, b) => a.table.localeCompare(b.table))) {
    console.log(
      `${r.table.padEnd(34)}${pad(r.collected, 7)}${pad(r.owned, 10)}${pad(r.existing, 7)}${pad(r.matched, 9)}${pad(r.inserted, 8)}`,
    );
  }
  const total = (k: keyof Omit<TableReport, 'table'>) => reports.reduce((sum, r) => sum + r[k], 0);
  console.log(
    `${'TOTAL'.padEnd(34)}${pad(total('collected'), 7)}${pad(total('owned'), 10)}${pad(total('existing'), 7)}${pad(total('matched'), 9)}${pad(total('inserted'), 8)}`,
  );
  console.log(
    '\nrows = read from the source; campaign = of those, belonging to the campaign (the rest are rows it points at);',
  );
  console.log(
    'there = same id already in the target; matched = same unique key (e.g. email), reused; insert = new rows.',
  );
  if (deferredUpdates) console.log(`${deferredUpdates} foreign key(s) inside cycles set after insert.`);

  if (scrubbed.size) {
    console.log('\nReplaced in new rows (personal data / secrets):');
    [...scrubbed.entries()].sort().forEach(([col, n]) => console.log(`  ${col}: ${n}`));
  }
  if (warnings.length) {
    console.log('\nWarnings:');
    warnings.forEach((w) => console.log(`  - ${w}`));
  }
}

function printLogins(users: Row[], password: string, campaignId: string, saved: boolean) {
  if (!users.length) {
    console.log('\nNo new users: everyone was already in the target and keeps their password there.');
    return;
  }
  const others = users.filter((u) => u.role !== 'creator');
  console.log(`\nNew users log in with password ${password}. ${users.length - others.length} creator(s) and:`);
  others
    .sort((a, b) => String(a.role).localeCompare(String(b.role)))
    .forEach((u) => console.log(`  ${String(u.role).padEnd(11)} ${String(u.name ?? '').padEnd(30)} ${u.email}`));
  if (!saved) return;

  const csv = (v: string | null | undefined) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const file = path.join(os.tmpdir(), `copied-logins-${campaignId}.csv`);
  const lines = [
    'role,name,email,password',
    ...users.map((u) => [u.role, u.name, u.email, password].map(csv).join(',')),
  ];
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  console.log(`All ${users.length} logins: ${file}`);
}

async function main() {
  const args = process.argv.slice(2);
  const flagValue = (name: string) => {
    const inline = args.find((a) => a.startsWith(`${name}=`));
    if (inline) return inline.slice(name.length + 1);
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const campaignId = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--password');
  const password = flagValue('--password') ?? DEFAULT_TEST_PASSWORD;
  const write = args.includes('--write');
  const rollback = args.includes('--rollback');
  const scrub = !args.includes('--keep-personal-data');
  const sourceUrl = process.env.SOURCE_DATABASE_URL;
  const targetUrl = process.env.TARGET_DATABASE_URL;

  if (!campaignId || !sourceUrl || !targetUrl) {
    console.error(
      'Usage: SOURCE_DATABASE_URL=... TARGET_DATABASE_URL=... ts-node --transpile-only src/scripts/copyCampaign.ts <campaignId> [--write [--rollback]] [--password <value>] [--keep-personal-data]',
    );
    process.exitCode = 1;
    return;
  }
  if (rollback && !write) {
    console.error('--rollback only makes sense with --write');
    process.exitCode = 1;
    return;
  }
  if (write && sourceUrl === targetUrl) {
    console.error('Source and target are the same database; refusing to write.');
    process.exitCode = 1;
    return;
  }

  const source = await connect(sourceUrl, 'source');
  const target = await connect(targetUrl, 'target');
  try {
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const [sourceSchema, targetSchema] = await Promise.all([loadSchema(source), loadSchema(target)]);

    console.log(`Reading campaign ${campaignId} ...`);
    const collection = await collect(source, sourceSchema, campaignId);
    const multi = sourceSchema.multiColumnFks.filter((fk) => collection.rows.has(fk.split('(')[0]));
    if (multi.length) console.warn(`Multi-column foreign keys not followed: ${multi.join('; ')}`);

    if (write && !rollback) {
      console.log(`\nWriting to ${describeUrl(targetUrl)} in 5 seconds. Ctrl+C to cancel.`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    await target.query(write ? 'BEGIN' : 'BEGIN READ ONLY');

    const passwordHash = bcrypt.hashSync(password, 10);
    const result = await copy({ target, sourceSchema, targetSchema, collection, write, scrub, passwordHash });

    let mode = 'DRY RUN: nothing written.';
    if (write && rollback) {
      await target.query('ROLLBACK');
      mode = 'CHECK: every insert succeeded, then rolled back. Nothing kept.';
    } else if (write) {
      await target.query('COMMIT');
      mode = `COPIED into ${describeUrl(targetUrl)}.`;
    } else {
      await target.query('ROLLBACK');
    }
    printReport(result.reports, result.warnings, result.scrubbed, result.deferredUpdates, mode);
    if (scrub) printLogins(result.newUsers, password, campaignId, write && !rollback);
  } catch (error) {
    await target.query('ROLLBACK').catch(() => undefined);
    console.error('\nFailed, nothing written:', error instanceof Error ? error.message : error);
    const detail = (error as { detail?: string }).detail;
    if (detail) console.error(detail);
    process.exitCode = 1;
  } finally {
    await source.query('ROLLBACK').catch(() => undefined);
    await source.end();
    await target.end();
  }
}

main();
