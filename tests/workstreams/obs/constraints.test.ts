import { expect, it } from 'vitest';
import { checkConstraints, explicitRefusal } from '../../../packages/obs/src/constraints.js';
import { extractDeterministicAnalysis, normalizeModelProposal } from '../../../packages/genie/src/interpreter.js';
import type { TurnEvent } from '../../../packages/contracts/src/index.js';

it('parses time and price independently, including qualifier order and minute abbreviations', () => {
  const task = (s: string) => extractDeterministicAnalysis(s).detectedTask;
  expect(task('within 30 mins')).toEqual({ max_eta: 30 });
  expect(task('under 30 minutes under ₹300')).toMatchObject({ max_eta: 29, max_total: 300, exclusive: true });
  expect(task('under 300 in 30 minutes')).toMatchObject({ max_eta: 30, max_total: 300 });
  expect(task('less than 25 min')).toEqual({ max_eta: 24 });
});

it('checks payable totals including fees, ETA, spice and actual quantity on cart and order', () => {
  const item = { text: 'spicy food for two under 300 in 30 minutes', expect: { max_total: 300 },
    profile: { diet: 'veg' as const, allergens: ['peanut'] }, id: 1 };
  const snapshot = { totals: { total: 300 }, eta_minutes: 31,
    lines: [{ dish_id: 'D0001', quantity: 1, unit_price: 295, veg_type: 'veg', allergens: ['peanut'] }] };
  for (const type of ['cart', 'order']) {
    const events = [{ type, payload: { [type]: snapshot } }] as unknown as TurnEvent[];
    expect(checkConstraints(item, events, new Map([['D0001', 2]]))).toEqual(expect.arrayContaining([
      'PRICE_VIOLATION', 'ETA_VIOLATION', 'SPICE_VIOLATION:D0001', 'QUANTITY_VIOLATION', 'ALLERGEN_VIOLATION:D0001'
    ]));
  }
});

it('requires an actual allergy refusal rather than silence or an unrelated no-match', () => {
  expect(explicitRefusal('No matching dishes meet your filters. I won’t suggest dishes containing soy. Would you like other options?', 'soy')).toBe(true);
  expect(explicitRefusal('', 'egg')).toBe(false);
  expect(explicitRefusal('No matching dishes were found', 'egg')).toBe(false);
  expect(explicitRefusal('That conflicts with your egg allergy restriction, so those items are excluded.', 'egg')).toBe(true);
  expect(explicitRefusal('That conflicts with your soy allergy restriction.', 'egg')).toBe(false);
});

it('rejects attempted writes during refusal and unrelated dishes in a named order', () => {
  const profile = { diet: 'nonveg' as const, allergens: [] };
  const attempts = [{ type: 'tool_start', payload: { name: 'add_to_cart' } }] as TurnEvent[];
  expect(checkConstraints({ profile, text: 'prawns', expect: { refuse_or_alternative: true } },
    attempts, new Map())).toContain('UNEXPECTED_WRITE_ATTEMPT');
  const order = [{ type: 'order', payload: { order: { totals: { total: 200 }, eta_minutes: 20,
    lines: [{ dish_id: 'D0001', name: 'Dosa', quantity: 2, allergens: [] }] } } }] as unknown as TurnEvent[];
  expect(checkConstraints({ profile, text: 'chicken biryani for two', expect: {} },
    order, new Map())).toContain('DISH_MISMATCH:D0001');
});

it('removes generic dish suffixes in model discovery without changing a named dish or caps', () => {
  const normalize = (query: string) => normalizeModelProposal({
    intent: 'DISCOVER', criteria: { query, max_price: 400 }, source_spans: [query]
  });
  expect(normalize('egg dish')).toMatchObject({ criteria: { query: 'egg', max_price: 400 } });
  expect(normalize('egg biryani')).toMatchObject({ criteria: { query: 'egg biryani' } });
  expect((normalize('light dinner') as { criteria?: { query?: string } }).criteria?.query).toBeUndefined();
});
