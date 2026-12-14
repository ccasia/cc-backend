import type { CampaignField, CampaignFieldType, Prisma } from '@prisma/client';
import { prisma } from '@/src/prisma/prisma';
import { getIo } from '@configs/socket';
import { normalizePitchStatusForV4 } from '@controllers/pitchController';
import { allNotesRooms } from '../creator-note/creator-note.service';
import {
  CLIENT_BLOCKED_REFS,
  DEFAULT_CLIENT_HIDDEN,
  CLIENT_VISIBLE_STATUSES,
  COLUMN_REF,
  FIELD_REF_PREFIX,
  MAX_BULK_CREATORS,
  MAX_COLUMNS,
  MAX_FIELDS_PER_CAMPAIGN,
  TABLES,
  fieldRef,
  type TableKey,
} from './campaign-field.constants';
import {
  CampaignFieldError,
  type CampaignFieldsDto,
  type ClientFieldsDto,
  type FieldDto,
  type FieldOptions,
  type FieldValue,
} from './campaign-field.types';
import { isFieldType, validateName, validateOptions, validateValue } from './campaign-field.validation';

const BUILTIN_PREFIX = 'builtin:';

export const isTableKey = (value: unknown): value is TableKey =>
  typeof value === 'string' && (TABLES as readonly string[]).includes(value);

const optionsOf = (field: Pick<CampaignField, 'options'>): FieldOptions =>
  (field.options && typeof field.options === 'object' ? field.options : {}) as FieldOptions;

const toDto = (field: CampaignField): FieldDto => ({
  id: field.id,
  name: field.name,
  type: field.type,
  options: optionsOf(field),
  createdAt: field.createdAt,
});

/**
 * Tells open sheets on the campaign to refetch. The notes room also holds the campaign's clients,
 * so the event carries no ids or values: they refetch what they're allowed to see.
 */
const emitChanged = (campaignId: string) => {
  try {
    // The campaign room (everyone with the sheet open, via its live updates) and the notes rooms.
    // Socket.IO sends once per socket however many of these rooms it's in. No data rides along.
    getIo()
      .to([campaignId, ...allNotesRooms(campaignId)])
      .emit('campaign-field:changed', { campaignId });
  } catch (error) {
    console.error('Failed to emit campaign-field:changed:', error);
  }
};

const findLiveField = async (campaignId: string, fieldId: string) => {
  const field = await prisma.campaignField.findFirst({ where: { id: fieldId, campaignId, archivedAt: null } });
  if (!field) throw new CampaignFieldError(404, 'Column not found');
  return field;
};

const assertNameFree = async (campaignId: string, name: string, exceptId?: string) => {
  const clash = await prisma.campaignField.findFirst({
    where: {
      campaignId,
      archivedAt: null,
      name: { equals: name, mode: 'insensitive' },
      ...(exceptId && { id: { not: exceptId } }),
    },
    select: { id: true },
  });
  if (clash) throw new CampaignFieldError(409, `This campaign already has a column called "${name}"`);
};

const findView = (campaignId: string, table: TableKey) =>
  prisma.campaignTableView.findUnique({ where: { campaignId_tableKey: { campaignId, tableKey: table } } });

const clientHiddenOf = (view: { clientHidden: string[] } | null) => view?.clientHidden ?? DEFAULT_CLIENT_HIDDEN;

/** Every live custom column, every stored value, and which columns are hidden from the client. */
export async function getCampaignFields(campaignId: string, table: TableKey): Promise<CampaignFieldsDto> {
  const [fields, view] = await Promise.all([
    prisma.campaignField.findMany({
      where: { campaignId, archivedAt: null },
      orderBy: { createdAt: 'asc' },
    }),
    findView(campaignId, table),
  ]);

  const values = fields.length
    ? await prisma.campaignFieldValue.findMany({
        where: { campaignId, fieldId: { in: fields.map((f) => f.id) } },
        select: { fieldId: true, creatorId: true, value: true, updatedAt: true },
      })
    : [];

  return {
    fields: fields.map(toDto),
    values: values.map((v) => ({ ...v, value: v.value as FieldValue })),
    clientHidden: clientHiddenOf(view),
  };
}

/** Creators in the client's master list: the statuses a client sees, plus shortlist-only rows. */
const clientVisibleCreatorIds = async (campaignId: string): Promise<string[]> => {
  const [pitches, shortlisted] = await Promise.all([
    prisma.pitch.findMany({
      where: { campaignId },
      select: { userId: true, status: true, campaign: { select: { submissionVersion: true } } },
    }),
    prisma.shortListedCreator.findMany({ where: { campaignId, userId: { not: null } }, select: { userId: true } }),
  ]);
  const visible = new Set<string>();
  pitches.forEach((pitch) => {
    if (CLIENT_VISIBLE_STATUSES.includes(normalizePitchStatusForV4(pitch) ?? '')) visible.add(pitch.userId);
  });
  const withPitch = new Set(pitches.map((p) => p.userId));
  shortlisted.forEach(({ userId }) => {
    if (userId && !withPitch.has(userId)) visible.add(userId);
  });
  return [...visible];
};

/**
 * The client's copy, also used by the public approval link: custom columns admins didn't hide,
 * values only for creators the client can see, and the built-in columns to leave out.
 */
export async function getClientFields(campaignId: string, table: TableKey = 'masterlist'): Promise<ClientFieldsDto> {
  const view = await findView(campaignId, table);
  const hidden = new Set([...clientHiddenOf(view), ...CLIENT_BLOCKED_REFS]);
  const hiddenBuiltins = [...hidden]
    .filter((ref) => ref.startsWith(BUILTIN_PREFIX))
    .map((ref) => ref.slice(BUILTIN_PREFIX.length));

  const fields = (
    await prisma.campaignField.findMany({
      where: { campaignId, archivedAt: null },
      orderBy: { createdAt: 'asc' },
    })
  ).filter((f) => !hidden.has(fieldRef(f.id)));
  if (!fields.length) return { fields: [], values: [], hiddenBuiltins };

  const creatorIds = await clientVisibleCreatorIds(campaignId);
  const values = await prisma.campaignFieldValue.findMany({
    where: { campaignId, fieldId: { in: fields.map((f) => f.id) }, creatorId: { in: creatorIds } },
    select: { fieldId: true, creatorId: true, value: true, updatedAt: true },
  });

  return {
    fields: fields.map(toDto),
    values: values.map((v) => ({ ...v, value: v.value as FieldValue })),
    hiddenBuiltins,
  };
}

export async function createField(
  campaignId: string,
  actorId: string,
  input: { name: unknown; type: unknown; options: unknown; clientVisible?: unknown },
): Promise<FieldDto> {
  if (!isFieldType(input.type)) throw new CampaignFieldError(400, 'Pick a column type');
  const name = validateName(input.name);
  if (!name.ok) throw new CampaignFieldError(400, name.message);
  const options = validateOptions(input.type, input.options);
  if (!options.ok) throw new CampaignFieldError(400, options.message);

  const count = await prisma.campaignField.count({ where: { campaignId, archivedAt: null } });
  if (count >= MAX_FIELDS_PER_CAMPAIGN) {
    throw new CampaignFieldError(400, `A campaign can have up to ${MAX_FIELDS_PER_CAMPAIGN} custom columns`);
  }
  await assertNameFree(campaignId, name.value);

  const field = await prisma.$transaction(async (tx) => {
    const created = await tx.campaignField.create({
      data: {
        campaignId,
        name: name.value,
        type: input.type as CampaignFieldType,
        options: options.value as Prisma.InputJsonObject,
        createdById: actorId,
      },
    });
    // Created hidden from the client in one step, so the client never sees it in between.
    if (input.clientVisible === false) {
      const ref = fieldRef(created.id);
      await tx.campaignTableView.upsert({
        where: { campaignId_tableKey: { campaignId, tableKey: 'masterlist' } },
        create: {
          campaignId,
          tableKey: 'masterlist',
          clientHidden: [...DEFAULT_CLIENT_HIDDEN, ref],
          updatedById: actorId,
        },
        update: { clientHidden: { push: ref }, updatedById: actorId },
      });
    }
    return created;
  });

  emitChanged(campaignId);
  return toDto(field);
}

/** Rename, or change a SELECT / MULTI_SELECT field's options or a CURRENCY field's currency. The type is fixed. */
export async function updateField(
  campaignId: string,
  fieldId: string,
  input: { name?: unknown; options?: unknown },
): Promise<FieldDto> {
  const field = await findLiveField(campaignId, fieldId);
  const data: Prisma.CampaignFieldUpdateInput = {};
  let removedChoiceIds: string[] = [];

  if (input.name !== undefined) {
    const name = validateName(input.name);
    if (!name.ok) throw new CampaignFieldError(400, name.message);
    if (name.value !== field.name) await assertNameFree(campaignId, name.value, field.id);
    data.name = name.value;
  }

  if (input.options !== undefined) {
    const options = validateOptions(field.type, input.options);
    if (!options.ok) throw new CampaignFieldError(400, options.message);
    data.options = options.value as Prisma.InputJsonObject;

    if (field.type === 'SELECT' || field.type === 'MULTI_SELECT') {
      const kept = new Set((options.value.choices ?? []).map((c) => c.id));
      removedChoiceIds = (optionsOf(field).choices ?? []).map((c) => c.id).filter((id) => !kept.has(id));
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    // A removed option empties the cells that had it, rather than leaving a value nobody can see.
    if (removedChoiceIds.length && field.type === 'SELECT') {
      await tx.campaignFieldValue.deleteMany({
        where: { fieldId, OR: removedChoiceIds.map((id) => ({ value: { equals: id } })) },
      });
    }
    // Multi-select cells lose just the removed options; a cell left with none is emptied.
    if (removedChoiceIds.length && field.type === 'MULTI_SELECT') {
      const removed = new Set(removedChoiceIds);
      const rows = await tx.campaignFieldValue.findMany({ where: { fieldId }, select: { id: true, value: true } });
      for (const row of rows) {
        const ids = Array.isArray(row.value) ? (row.value as string[]) : [];
        const kept = ids.filter((id) => !removed.has(id));
        if (kept.length === ids.length) continue;
        if (kept.length) {
          await tx.campaignFieldValue.update({ where: { id: row.id }, data: { value: kept } });
        } else {
          await tx.campaignFieldValue.delete({ where: { id: row.id } });
        }
      }
    }
    return tx.campaignField.update({ where: { id: fieldId }, data });
  });

  emitChanged(campaignId);
  return toDto(updated);
}

/** Hides the column everywhere. Values are kept, so an accidental delete can be undone in the DB. */
export async function archiveField(campaignId: string, fieldId: string): Promise<void> {
  await findLiveField(campaignId, fieldId);
  const ref = fieldRef(fieldId);

  await prisma.$transaction(async (tx) => {
    await tx.campaignField.update({ where: { id: fieldId }, data: { archivedAt: new Date() } });
    const views = await tx.campaignTableView.findMany({ where: { campaignId, clientHidden: { has: ref } } });
    for (const view of views) {
      await tx.campaignTableView.update({
        where: { id: view.id },
        data: { clientHidden: view.clientHidden.filter((c) => c !== ref) },
      });
    }
  });

  emitChanged(campaignId);
}

const assertCreatorInCampaign = async (campaignId: string, creatorId: string) => {
  const [pitch, shortlisted] = await Promise.all([
    prisma.pitch.findFirst({ where: { campaignId, userId: creatorId }, select: { id: true } }),
    prisma.shortListedCreator.findFirst({ where: { campaignId, userId: creatorId }, select: { id: true } }),
  ]);
  if (!pitch && !shortlisted) throw new CampaignFieldError(404, 'Creator is not on this campaign');
};

/** Sets one cell. Returns the stored value, or null when the cell was cleared. */
export async function setFieldValue(
  campaignId: string,
  fieldId: string,
  creatorId: string,
  raw: unknown,
  actorId: string,
): Promise<FieldValue | null> {
  const field = await findLiveField(campaignId, fieldId);
  const result = validateValue(field.type as CampaignFieldType, optionsOf(field), raw);
  if (!result.ok) throw new CampaignFieldError(400, result.message);
  await assertCreatorInCampaign(campaignId, creatorId);

  if (result.value === null) {
    await prisma.campaignFieldValue.deleteMany({ where: { fieldId, creatorId } });
  } else {
    await prisma.campaignFieldValue.upsert({
      where: { fieldId_creatorId: { fieldId, creatorId } },
      create: { fieldId, campaignId, creatorId, value: result.value, updatedById: actorId },
      update: { value: result.value, updatedById: actorId },
    });
  }

  emitChanged(campaignId);
  return result.value;
}

/** Bulk edit: one value for many creators' cells. */
export async function setFieldValues(
  campaignId: string,
  fieldId: string,
  rawCreatorIds: unknown,
  raw: unknown,
  actorId: string,
): Promise<{ updated: number; value: FieldValue | null }> {
  if (
    !Array.isArray(rawCreatorIds) ||
    rawCreatorIds.length === 0 ||
    rawCreatorIds.length > MAX_BULK_CREATORS ||
    rawCreatorIds.some((id) => typeof id !== 'string' || !id)
  ) {
    throw new CampaignFieldError(400, `Pick 1 to ${MAX_BULK_CREATORS} creators`);
  }
  const creatorIds = [...new Set(rawCreatorIds as string[])];

  const field = await findLiveField(campaignId, fieldId);
  const result = validateValue(field.type as CampaignFieldType, optionsOf(field), raw);
  if (!result.ok) throw new CampaignFieldError(400, result.message);

  const [pitches, shortlisted] = await Promise.all([
    prisma.pitch.findMany({ where: { campaignId, userId: { in: creatorIds } }, select: { userId: true } }),
    prisma.shortListedCreator.findMany({
      where: { campaignId, userId: { in: creatorIds } },
      select: { userId: true },
    }),
  ]);
  const onCampaign = new Set([...pitches.map((p) => p.userId), ...shortlisted.map((s) => s.userId)]);
  if (creatorIds.some((id) => !onCampaign.has(id))) {
    throw new CampaignFieldError(404, 'Some of those creators are not on this campaign');
  }

  const { value } = result;
  if (value === null) {
    await prisma.campaignFieldValue.deleteMany({ where: { fieldId, creatorId: { in: creatorIds } } });
  } else {
    await prisma.$transaction(
      creatorIds.map((creatorId) =>
        prisma.campaignFieldValue.upsert({
          where: { fieldId_creatorId: { fieldId, creatorId } },
          create: { fieldId, campaignId, creatorId, value, updatedById: actorId },
          update: { value, updatedById: actorId },
        }),
      ),
    );
  }

  emitChanged(campaignId);
  return { updated: creatorIds.length, value };
}

/** Saves which columns of `table` the campaign's client doesn't see. Replaces the whole list. */
export async function saveClientHidden(
  campaignId: string,
  table: TableKey,
  raw: unknown,
  actorId: string,
): Promise<{ clientHidden: string[] }> {
  if (!Array.isArray(raw) || raw.some((c) => typeof c !== 'string' || !COLUMN_REF.test(c))) {
    throw new CampaignFieldError(400, 'clientHidden must be a list of column refs');
  }
  const refs = [...new Set(raw as string[])];
  if (refs.length > MAX_COLUMNS) throw new CampaignFieldError(400, 'Too many columns');

  // Archived or unknown custom columns are dropped rather than rejected: another admin may have
  // just deleted one.
  const fieldIds = refs.filter((c) => c.startsWith(FIELD_REF_PREFIX)).map((c) => c.slice(FIELD_REF_PREFIX.length));
  const live = fieldIds.length
    ? new Set(
        (
          await prisma.campaignField.findMany({
            where: { campaignId, archivedAt: null, id: { in: fieldIds } },
            select: { id: true },
          })
        ).map((f) => fieldRef(f.id)),
      )
    : new Set<string>();
  const clientHidden = refs.filter((c) => !c.startsWith(FIELD_REF_PREFIX) || live.has(c));

  const view = await prisma.campaignTableView.upsert({
    where: { campaignId_tableKey: { campaignId, tableKey: table } },
    create: { campaignId, tableKey: table, clientHidden, updatedById: actorId },
    update: { clientHidden, updatedById: actorId },
  });

  emitChanged(campaignId);
  return { clientHidden: view.clientHidden };
}
