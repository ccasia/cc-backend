import type { CampaignFieldType } from '@prisma/client';

/** One choice of a SELECT or MULTI_SELECT field. `id` is what a value stores, so a choice can be renamed. */
export interface FieldChoice {
  id: string;
  label: string;
  color: string;
}

/** Type-specific settings, stored in CampaignField.options. */
export interface FieldOptions {
  /** SELECT and MULTI_SELECT. */
  choices?: FieldChoice[];
  /** CURRENCY only, e.g. "MYR". */
  currency?: string;
}

/** What a stored value holds, by field type. */
/** MULTI_SELECT stores option ids, in the options' order. */
export type FieldValue = string | number | boolean | string[];

export interface FieldDto {
  id: string;
  name: string;
  type: CampaignFieldType;
  options: FieldOptions;
  createdAt: Date;
}

export interface FieldValueDto {
  fieldId: string;
  creatorId: string;
  value: FieldValue;
  updatedAt: Date;
}

export interface CampaignFieldsDto {
  fields: FieldDto[];
  values: FieldValueDto[];
  /** Column refs admins hid from the client ("builtin:<key>" / "field:<id>"). */
  clientHidden: string[];
}

/**
 * What a client (or the public approval link) may see: custom columns not hidden from them, with
 * values only for creators in their list, and which built-in sheet columns to leave out.
 */
export interface ClientFieldsDto {
  fields: FieldDto[];
  values: FieldValueDto[];
  /** Built-in sheet column keys to leave out, e.g. ["email", "receipt"]. */
  hiddenBuiltins: string[];
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; message: string };

/** Expected failures with an HTTP status; anything else is a 500. */
export class CampaignFieldError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
