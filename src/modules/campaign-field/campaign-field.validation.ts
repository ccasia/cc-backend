import crypto from 'crypto';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import type { CampaignFieldType } from '@prisma/client';
import {
  DEFAULT_CURRENCY,
  FIELD_TYPES,
  MAX_CHOICES,
  MAX_CHOICE_LABEL_LENGTH,
  MAX_LONG_TEXT_LENGTH,
  MAX_NAME_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_URL_LENGTH,
} from './campaign-field.constants';
import type { FieldChoice, FieldOptions, FieldValue, ValidationResult } from './campaign-field.types';

dayjs.extend(customParseFormat);

const CHOICE_ID = /^[a-zA-Z0-9_-]{1,40}$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const CURRENCY_CODE = /^[A-Z]{3}$/;
const FALLBACK_CHOICE_COLOR = '#636366';

const fail = (message: string) => ({ ok: false as const, message });

export const isFieldType = (value: unknown): value is CampaignFieldType =>
  typeof value === 'string' && (FIELD_TYPES as readonly string[]).includes(value);

export const validateName = (raw: unknown): ValidationResult<string> => {
  if (typeof raw !== 'string') return fail('Give the column a name');
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) return fail('Give the column a name');
  if (name.length > MAX_NAME_LENGTH) return fail(`Keep the name to ${MAX_NAME_LENGTH} characters`);
  return { ok: true, value: name };
};

const validateChoices = (raw: unknown): ValidationResult<FieldChoice[]> => {
  if (!Array.isArray(raw) || raw.length === 0) return fail('Add at least one option');
  if (raw.length > MAX_CHOICES) return fail(`A column can have up to ${MAX_CHOICES} options`);

  const choices: FieldChoice[] = [];
  const seenLabels = new Set<string>();
  const seenIds = new Set<string>();

  for (const item of raw) {
    const label = typeof item?.label === 'string' ? item.label.trim() : '';
    if (!label) return fail('Options need a name');
    if (label.length > MAX_CHOICE_LABEL_LENGTH) {
      return fail(`Keep option names to ${MAX_CHOICE_LABEL_LENGTH} characters`);
    }
    const key = label.toLowerCase();
    if (seenLabels.has(key)) return fail(`"${label}" is listed twice`);
    seenLabels.add(key);

    // New options come without an id; existing ones keep theirs so stored values still match.
    const id =
      typeof item?.id === 'string' && CHOICE_ID.test(item.id) ? item.id : crypto.randomBytes(8).toString('hex');
    if (seenIds.has(id)) return fail('Two options share an id');
    seenIds.add(id);

    const color = typeof item?.color === 'string' && HEX_COLOR.test(item.color) ? item.color : FALLBACK_CHOICE_COLOR;
    choices.push({ id, label, color });
  }

  return { ok: true, value: choices };
};

/** Keeps only the settings the type uses. */
export const validateOptions = (type: CampaignFieldType, raw: unknown): ValidationResult<FieldOptions> => {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  if (type === 'SELECT' || type === 'MULTI_SELECT') {
    const choices = validateChoices(input.choices);
    return choices.ok ? { ok: true, value: { choices: choices.value } } : choices;
  }

  if (type === 'CURRENCY') {
    const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : DEFAULT_CURRENCY;
    if (!CURRENCY_CODE.test(currency)) return fail('Currency must be a 3-letter code, e.g. MYR');
    return { ok: true, value: { currency } };
  }

  return { ok: true, value: {} };
};

const isBlank = (raw: unknown) =>
  raw === null ||
  raw === undefined ||
  (typeof raw === 'string' && !raw.trim()) ||
  (Array.isArray(raw) && raw.length === 0);

/**
 * Checks one cell value against its field. `value: null` means "clear the cell": an empty
 * string, null, or an unticked checkbox, so an empty cell never has a stored row.
 */
export const validateValue = (
  type: CampaignFieldType,
  options: FieldOptions,
  raw: unknown,
): ValidationResult<FieldValue | null> => {
  if (isBlank(raw)) return { ok: true, value: null };

  switch (type) {
    case 'TEXT':
    case 'LONG_TEXT': {
      if (typeof raw !== 'string') return fail('Expected text');
      const max = type === 'TEXT' ? MAX_TEXT_LENGTH : MAX_LONG_TEXT_LENGTH;
      // Short text is one line; long text keeps its line breaks.
      const text = type === 'TEXT' ? raw.replace(/\s+/g, ' ').trim() : raw.trim();
      if (text.length > max) return fail(`Keep it to ${max.toLocaleString()} characters`);
      return { ok: true, value: text };
    }

    case 'NUMBER':
    case 'CURRENCY': {
      const num = typeof raw === 'string' ? Number(raw.replace(/,/g, '').trim()) : raw;
      if (typeof num !== 'number' || !Number.isFinite(num)) return fail('Expected a number');
      if (type === 'CURRENCY') {
        if (num < 0) return fail('Amount cannot be negative');
        return { ok: true, value: Math.round(num * 100) / 100 };
      }
      return { ok: true, value: num };
    }

    case 'DATE': {
      if (typeof raw !== 'string' || !dayjs(raw, 'YYYY-MM-DD', true).isValid()) {
        return fail('Expected a date as YYYY-MM-DD');
      }
      return { ok: true, value: raw };
    }

    case 'MULTI_SELECT': {
      if (!Array.isArray(raw) || raw.some((id) => typeof id !== 'string')) return fail('Expected a list of options');
      const choices = options.choices ?? [];
      const picked = new Set(raw as string[]);
      if ([...picked].some((id) => !choices.some((choice) => choice.id === id))) {
        return fail('One of those options no longer exists');
      }
      // Stored in the options' order, so cells read the same way and compare equal.
      return { ok: true, value: choices.filter((choice) => picked.has(choice.id)).map((choice) => choice.id) };
    }

    case 'SELECT': {
      if (typeof raw !== 'string') return fail('Expected an option');
      if (!(options.choices ?? []).some((choice) => choice.id === raw)) return fail('That option no longer exists');
      return { ok: true, value: raw };
    }

    case 'CHECKBOX': {
      if (typeof raw !== 'boolean') return fail('Expected true or false');
      return { ok: true, value: raw ? true : null };
    }

    case 'URL': {
      if (typeof raw !== 'string') return fail('Expected a link');
      const trimmed = raw.trim();
      const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
      if (withScheme.length > MAX_URL_LENGTH) return fail('That link is too long');
      try {
        const url = new URL(withScheme);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return fail('Links must start with http or https');
        if (!url.hostname.includes('.')) return fail('That does not look like a link');
        return { ok: true, value: url.toString() };
      } catch {
        return fail('That does not look like a link');
      }
    }

    default:
      return fail('Unknown column type');
  }
};
