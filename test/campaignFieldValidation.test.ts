import { validateName, validateOptions, validateValue } from '../src/modules/campaign-field/campaign-field.validation';

const choices = [
  { id: 'hook', label: 'Hook', color: '#1340FF' },
  { id: 'review', label: 'Review', color: '#1ABF66' },
];

describe('validateValue', () => {
  it.each([
    ['TEXT', '  Unboxing   angle ', 'Unboxing angle'],
    ['LONG_TEXT', 'Line 1\nLine 2 ', 'Line 1\nLine 2'],
    ['NUMBER', '1,200', 1200],
    ['NUMBER', -3.5, -3.5],
    ['CURRENCY', '850.555', 850.56],
    ['DATE', '2026-11-24', '2026-11-24'],
    ['SELECT', 'hook', 'hook'],
    ['CHECKBOX', true, true],
    ['URL', 'drive.google.com/file/abc', 'https://drive.google.com/file/abc'],
  ] as const)('%s accepts %p', (type, raw, expected) => {
    expect(validateValue(type, { choices }, raw)).toEqual({ ok: true, value: expected });
  });

  it.each([null, undefined, '', '   '])('clears the cell for %p', (raw) => {
    expect(validateValue('TEXT', {}, raw)).toEqual({ ok: true, value: null });
  });

  it('stores an unticked checkbox as an empty cell', () => {
    expect(validateValue('CHECKBOX', {}, false)).toEqual({ ok: true, value: null });
  });

  it.each([
    ['TEXT', 'x'.repeat(501)],
    ['NUMBER', 'twelve'],
    ['NUMBER', Infinity],
    ['CURRENCY', -1],
    ['DATE', '2026-02-30'],
    ['DATE', '24/11/2026'],
    ['SELECT', 'gone'],
    ['CHECKBOX', 'yes'],
    ['URL', 'javascript:alert(1)'],
    ['URL', 'not a link'],
  ] as const)('%s rejects %p', (type, raw) => {
    expect(validateValue(type, { choices }, raw).ok).toBe(false);
  });
});

describe('validateOptions', () => {
  it('keeps existing option ids and gives new options one', () => {
    const result = validateOptions('SELECT', {
      choices: [{ id: 'hook', label: 'Hook', color: '#1340FF' }, { label: 'Tutorial' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.choices?.[0]).toEqual({ id: 'hook', label: 'Hook', color: '#1340FF' });
    expect(result.value.choices?.[1].id).toMatch(/^[a-f0-9]{16}$/);
    expect(result.value.choices?.[1].color).toBe('#636366');
  });

  it('rejects a select with no options or duplicate names', () => {
    expect(validateOptions('SELECT', { choices: [] }).ok).toBe(false);
    expect(validateOptions('SELECT', { choices: [{ label: 'Hook' }, { label: 'hook' }] }).ok).toBe(false);
  });

  it('defaults currency to MYR and drops settings other types do not use', () => {
    expect(validateOptions('CURRENCY', {})).toEqual({ ok: true, value: { currency: 'MYR' } });
    expect(validateOptions('TEXT', { choices })).toEqual({ ok: true, value: {} });
  });
});

describe('validateName', () => {
  it('collapses spaces and enforces a length', () => {
    expect(validateName('  Product   size ')).toEqual({ ok: true, value: 'Product size' });
    expect(validateName('').ok).toBe(false);
    expect(validateName('x'.repeat(41)).ok).toBe(false);
  });
});

describe('MULTI_SELECT', () => {
  const options = { choices: [...choices, { id: 'tutorial', label: 'Tutorial', color: '#636366' }] };

  it('stores picked option ids in the options order, without duplicates', () => {
    expect(validateValue('MULTI_SELECT', options, ['tutorial', 'hook', 'hook'])).toEqual({
      ok: true,
      value: ['hook', 'tutorial'],
    });
  });

  it('treats an empty list as an empty cell', () => {
    expect(validateValue('MULTI_SELECT', options, [])).toEqual({ ok: true, value: null });
  });

  it('rejects unknown options and non-lists', () => {
    expect(validateValue('MULTI_SELECT', options, ['gone']).ok).toBe(false);
    expect(validateValue('MULTI_SELECT', options, 'hook').ok).toBe(false);
  });

  it('needs options like a single select', () => {
    expect(validateOptions('MULTI_SELECT', { choices: [] }).ok).toBe(false);
  });
});
