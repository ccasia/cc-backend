import type { CampaignFieldType } from '@prisma/client';

export const FIELD_TYPES: readonly CampaignFieldType[] = [
  'TEXT',
  'LONG_TEXT',
  'NUMBER',
  'CURRENCY',
  'DATE',
  'SELECT',
  'MULTI_SELECT',
  'CHECKBOX',
  'URL',
];

/** The creator tables with per-campaign settings. */
export const TABLES = ['masterlist'] as const;
export type TableKey = (typeof TABLES)[number];

export const MAX_FIELDS_PER_CAMPAIGN = 30;
export const MAX_NAME_LENGTH = 40;
export const MAX_TEXT_LENGTH = 500;
export const MAX_LONG_TEXT_LENGTH = 5000;
export const MAX_URL_LENGTH = 2000;
export const MAX_CHOICES = 30;
export const MAX_CHOICE_LABEL_LENGTH = 40;
export const MAX_COLUMNS = 60;
export const MAX_BULK_CREATORS = 500;

export const DEFAULT_CURRENCY = 'MYR';

/** "builtin:<sheet column key>" (a column the frontend knows, e.g. builtin:email) or "field:<CampaignField id>". */
export const COLUMN_REF = /^(builtin:[a-zA-Z][a-zA-Z0-9]{0,39}|field:[a-z0-9]{10,40})$/;

export const FIELD_REF_PREFIX = 'field:';
export const fieldRef = (fieldId: string) => `${FIELD_REF_PREFIX}${fieldId}`;

/** Sheet columns a client never sees, whatever admins pick (mirrored in the frontend's config). */
export const CLIENT_BLOCKED_REFS = ['builtin:receipt'];

export const DEFAULT_CLIENT_HIDDEN = ['builtin:email', 'builtin:phone'];

/** Pitch statuses a client sees in their master list (as GET /pitch/v3 filters them). */
export const CLIENT_VISIBLE_STATUSES = [
  'SENT_TO_CLIENT',
  'INVITED',
  'APPROVED',
  'REJECTED',
  'MAYBE',
  'AGREEMENT_PENDING',
  'AGREEMENT_SUBMITTED',
  'AWAITING_APPROVAL',
];
