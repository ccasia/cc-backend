import { SheetColumn, SubmissionStatus } from '@prisma/client';
import { prisma } from '@/src/prisma/prisma';

export class SheetError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const SHEET_COLUMNS = Object.values(SheetColumn);
export const MAX_LABEL_LENGTH = 50;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export const parseColumn = (value: unknown): SheetColumn => {
  if (typeof value === 'string' && (SHEET_COLUMNS as string[]).includes(value)) return value as SheetColumn;
  throw new SheetError(400, 'Invalid column');
};

const parseLabel = (value: unknown): string => {
  const label = typeof value === 'string' ? value.trim() : '';
  if (!label) throw new SheetError(400, 'Option name is required');
  if (label.length > MAX_LABEL_LENGTH)
    throw new SheetError(400, `Option name must be ${MAX_LABEL_LENGTH} characters or less`);
  return label;
};

const parseColor = (value: unknown): string => {
  if (typeof value === 'string' && HEX_COLOR.test(value)) return value;
  throw new SheetError(400, 'Invalid color');
};

// ---------------------------------------------------------------------------
// Derived statuses (read-only, from data that already exists)

// Submission stages, most urgent first: a creator shows the most urgent stage across their content.
export const SUBMISSION_STAGES = [
  'OVERDUE',
  'CHANGES_REQUIRED',
  'PENDING_REVIEW',
  'WITH_CLIENT',
  'IN_PROGRESS',
  'ON_HOLD',
  'APPROVED',
  'POSTED',
] as const;
type SubmissionStage = (typeof SUBMISSION_STAGES)[number];

const STAGE_OF: Record<SubmissionStatus, SubmissionStage> = {
  NOT_STARTED: 'IN_PROGRESS',
  IN_PROGRESS: 'IN_PROGRESS',
  PENDING_REVIEW: 'PENDING_REVIEW',
  SENT_TO_ADMIN: 'PENDING_REVIEW',
  SENT_TO_SUPERADMIN: 'PENDING_REVIEW',
  SENT_TO_CLIENT: 'WITH_CLIENT',
  CHANGES_REQUIRED: 'CHANGES_REQUIRED',
  CLIENT_FEEDBACK: 'CHANGES_REQUIRED',
  REJECTED: 'CHANGES_REQUIRED',
  ON_HOLD: 'ON_HOLD',
  OVERDUE: 'OVERDUE',
  APPROVED: 'APPROVED',
  CLIENT_APPROVED: 'APPROVED',
  APPROVE_LINK: 'APPROVED',
  POSTED: 'POSTED',
  COMPLETED: 'POSTED',
};

const ITEM_TYPE_ORDER = ['VIDEO', 'PHOTO', 'RAW_FOOTAGE', 'FIRST_DRAFT', 'FINAL_DRAFT', 'POSTING', 'OTHER'];

export interface SubmissionSummary {
  stage: SubmissionStage;
  items: { type: string; stage: SubmissionStage | 'NOT_STARTED' }[];
}

type SheetSubmission = {
  userId: string;
  status: SubmissionStatus;
  submissionVersion: string | null;
  contentOrder: number | null;
  submissionType: { type: string } | null;
};

const itemRank = (s: SheetSubmission) => {
  const typeRank = ITEM_TYPE_ORDER.indexOf(s.submissionType?.type ?? 'OTHER');
  return (typeRank === -1 ? ITEM_TYPE_ORDER.length : typeRank) * 10000 + (s.contentOrder ?? 0);
};

const summarizeSubmissions = (submissions: SheetSubmission[]): SubmissionSummary | null => {
  if (!submissions.length) return null;
  // Older campaigns create later steps (e.g. final draft) as NOT_STARTED up front; ignore those
  // unless nothing has started yet, so they don't hide the step the creator is actually on.
  const counted = submissions.filter((s) => s.status !== 'NOT_STARTED' || s.submissionVersion === 'v4');
  const relevant = counted.length ? counted : submissions;
  const stages = relevant.map((s) => STAGE_OF[s.status]);
  const items = [...relevant]
    .sort((a, b) => itemRank(a) - itemRank(b))
    .map((s) => ({
      type: s.submissionType?.type ?? 'OTHER',
      stage: s.status === 'NOT_STARTED' ? ('NOT_STARTED' as const) : STAGE_OF[s.status],
    }));
  return { stage: SUBMISSION_STAGES.find((s) => stages.includes(s)) ?? 'IN_PROGRESS', items };
};

export type ReceiptStage = 'AWAITING' | 'PENDING_REVIEW' | 'REJECTED' | 'APPROVED' | 'INVOICED';

const summarizeReceipts = (receipts: { status: string; invoiceId: string | null }[]): ReceiptStage => {
  const submitted = receipts.filter((r) => r.status !== 'DRAFT');
  if (!submitted.length) return 'AWAITING';
  if (submitted.some((r) => r.status === 'PENDING_REVIEW')) return 'PENDING_REVIEW';
  if (submitted.some((r) => r.status === 'REJECTED')) return 'REJECTED';
  return submitted.every((r) => r.invoiceId) ? 'INVOICED' : 'APPROVED';
};

function groupBy<T extends { userId: string }>(items: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  items.forEach((item) => map.set(item.userId, [...(map.get(item.userId) ?? []), item]));
  return map;
}

// ---------------------------------------------------------------------------

/**
 * Everything the Master List Sheet needs beyond the pitch list: column options, the option picked
 * per creator, each creator's submission (and, for admins, receipt) status, and whether their
 * signed agreement was approved.
 */
export const getSheet = async (campaignId: string, includeReceipts: boolean) => {
  const submissionsQuery: Promise<SheetSubmission[]> = prisma.submission.findMany({
    where: { campaignId, submissionType: { type: { not: 'AGREEMENT_FORM' } } },
    select: {
      userId: true,
      status: true,
      submissionVersion: true,
      contentOrder: true,
      submissionType: { select: { type: true } },
    },
  });

  // If the queries below fail first, this one must not become an unhandled rejection.
  // Awaiting it later still throws its own error.
  submissionsQuery.catch(() => undefined);

  const [options, values, approvedAgreements] = await Promise.all([
    prisma.campaignSheetOption.findMany({
      where: { campaignId },
      orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, column: true, label: true, color: true, order: true },
    }),
    prisma.campaignSheetValue.findMany({
      where: { campaignId },
      select: { userId: true, column: true, optionId: true },
    }),
    prisma.submission.findMany({
      where: { campaignId, status: 'APPROVED', submissionType: { type: 'AGREEMENT_FORM' } },
      select: { userId: true },
      distinct: ['userId'],
    }),
  ]);
  // Started above, so it ran alongside the two queries.
  const submissions = await submissionsQuery;

  let receiptAgreements: { userId: string }[] = [];
  let receipts: { userId: string; status: string; invoiceId: string | null }[] = [];
  if (includeReceipts) {
    [receiptAgreements, receipts] = await Promise.all([
      prisma.creatorAgreement.findMany({
        where: { campaignId, isReceiptRequired: true },
        select: { userId: true },
      }),
      prisma.reimbursementReceipt.findMany({
        where: { campaignId },
        select: { userId: true, status: true, invoiceId: true },
      }),
    ]);
  }

  const submissionsByUser = groupBy(submissions);
  const receiptsByUser = groupBy(receipts);
  const receiptUsers = new Set(receiptAgreements.map((a) => a.userId));

  const statuses: Record<
    string,
    { submission: SubmissionSummary | null; receipt?: ReceiptStage | null; agreementApproved?: boolean }
  > = {};
  submissionsByUser.forEach((list, userId) => {
    statuses[userId] = { submission: summarizeSubmissions(list) };
  });
  if (includeReceipts) {
    receiptUsers.forEach((userId) => {
      statuses[userId] = {
        submission: statuses[userId]?.submission ?? null,
        receipt: summarizeReceipts(receiptsByUser.get(userId) ?? []),
      };
    });
  }
  approvedAgreements.forEach(({ userId }) => {
    statuses[userId] = { ...(statuses[userId] ?? { submission: null }), agreementApproved: true };
  });

  return {
    options: Object.fromEntries(
      SHEET_COLUMNS.map((c) => [c, options.filter((o: { column: SheetColumn }) => o.column === c)]),
    ),
    values,
    statuses,
  };
};

export const createOption = async (campaignId: string, body: Record<string, unknown>) => {
  const column = parseColumn(body.column);
  const label = parseLabel(body.label);
  const color = parseColor(body.color);

  const existing = await prisma.campaignSheetOption.findFirst({
    where: { campaignId, column, label: { equals: label, mode: 'insensitive' } },
    select: { id: true },
  });
  if (existing) throw new SheetError(409, 'That option already exists');

  const last = await prisma.campaignSheetOption.findFirst({
    where: { campaignId, column },
    orderBy: { order: 'desc' },
    select: { order: true },
  });

  return prisma.campaignSheetOption.create({
    data: { campaignId, column, label, color, order: (last?.order ?? -1) + 1 },
    select: { id: true, column: true, label: true, color: true, order: true },
  });
};

const findOption = async (campaignId: string, optionId: string) => {
  const option = await prisma.campaignSheetOption.findFirst({
    where: { id: optionId, campaignId },
    select: { id: true, column: true },
  });
  if (!option) throw new SheetError(404, 'Option not found');
  return option;
};

export const updateOption = async (campaignId: string, optionId: string, body: Record<string, unknown>) => {
  const option = await findOption(campaignId, optionId);
  const data: { label?: string; color?: string } = {};
  if (body.label !== undefined) data.label = parseLabel(body.label);
  if (body.color !== undefined) data.color = parseColor(body.color);

  if (data.label) {
    const clash = await prisma.campaignSheetOption.findFirst({
      where: {
        campaignId,
        column: option.column,
        id: { not: optionId },
        label: { equals: data.label, mode: 'insensitive' },
      },
      select: { id: true },
    });
    if (clash) throw new SheetError(409, 'That option already exists');
  }

  return prisma.campaignSheetOption.update({
    where: { id: optionId },
    data,
    select: { id: true, column: true, label: true, color: true, order: true },
  });
};

// Deleting an option also clears it from every creator that had it (cascade).
export const deleteOption = async (campaignId: string, optionId: string) => {
  await findOption(campaignId, optionId);
  await prisma.campaignSheetOption.delete({ where: { id: optionId } });
};

/** Replaces one creator's options in one column: `optionIds` (an empty list clears it). */
export const setValue = async (campaignId: string, body: Record<string, unknown>, updatedById: string) => {
  const column = parseColumn(body.column);
  const userId = typeof body.userId === 'string' ? body.userId : '';
  if (!userId) throw new SheetError(400, 'Creator is required');

  let raw: unknown[];
  if (Array.isArray(body.optionIds)) raw = body.optionIds;
  else if (body.optionId === null || body.optionId === undefined) raw = [];
  else raw = [body.optionId];
  if (raw.some((id) => typeof id !== 'string' || !id))
    throw new SheetError(400, 'optionIds must be a list of option ids');
  const optionIds = [...new Set(raw as string[])];

  if (optionIds.length) {
    const options = await prisma.campaignSheetOption.findMany({
      where: { campaignId, id: { in: optionIds } },
      select: { id: true, column: true },
    });
    if (options.length !== optionIds.length) throw new SheetError(404, 'Option not found');
    if (options.some((o) => o.column !== column)) throw new SheetError(400, 'Option belongs to another column');

    const [pitch, shortlisted] = await Promise.all([
      prisma.pitch.findFirst({ where: { campaignId, userId }, select: { id: true } }),
      prisma.shortListedCreator.findFirst({ where: { campaignId, userId }, select: { id: true } }),
    ]);
    if (!pitch && !shortlisted) throw new SheetError(404, 'Creator is not in this campaign');
  }

  await prisma.$transaction([
    prisma.campaignSheetValue.deleteMany({
      where: { campaignId, userId, column, optionId: { notIn: optionIds } },
    }),
    prisma.campaignSheetValue.createMany({
      data: optionIds.map((optionId) => ({ campaignId, userId, column, optionId, updatedById })),
      skipDuplicates: true,
    }),
  ]);

  return { userId, column, optionIds };
};
