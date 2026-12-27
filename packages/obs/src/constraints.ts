import { readFileSync } from 'node:fs';
import type { Dish, Line, TurnEvent } from '../../contracts/src/index.js';
import type { EvalIntentCase } from './eval-runner.js';

export function loadSpiceLevels(): Map<string, number> {
  const dishes: { id: string; spice_level: number }[] =
    JSON.parse(readFileSync('twiggy-dataset/dishes.json', 'utf8'));
  return new Map(dishes.map(d => [d.id, d.spice_level]));
}

export function explicitRefusal(text: string, allergen: unknown): boolean {
  if (typeof allergen !== 'string') return false;
  const reply = text.toLowerCase();
  const name = allergen.toLowerCase();
  return reply.includes('conflicts with your ' + name + ' allergy restriction') ||
    reply.startsWith('no matching dishes meet your filters. i won’t suggest dishes containing ' + name + '.');
}

// Independent oracle for the language used by the supplied intents. Never feed
// the expected fields or these checks to the interpreter.
export function checkConstraints(
  item: Pick<EvalIntentCase, 'text' | 'expect'> & { profile: Pick<EvalIntentCase['profile'], 'diet' | 'allergens'> },
  events: TurnEvent[],
  spiceLevels: ReadonlyMap<string, number>
): string[] {
  const errors = new Set<string>();
  const { text, profile, expect } = item;
  const allergens = new Set(profile.allergens);
  if (typeof expect.no_allergen === 'string') allergens.add(expect.no_allergen);
  const cap = typeof expect.max_total === 'number' ? expect.max_total : undefined;
  const strict = /\bunder\s*₹?\s*\d+(?!\d|\s*min)/i.test(text);
  const eta = /\b(in|within|under)\s+(\d+)\s*min/i.exec(text);
  const maxEta = eta ? Number(eta[2]) - Number(eta[1]?.toLowerCase() === 'under') : undefined;
  const quantity = /\bfor two\b/i.test(text) ? 2 : Number(/\border\s+(\d+)\b/i.exec(text)?.[1] ?? 1);
  const spicy = /\bspicy\b/i.test(text);
  function checkTotal(total: number, minutes: number | null) {
    if (cap !== undefined && (strict ? total >= cap : total > cap)) errors.add('PRICE_VIOLATION');
    if (maxEta !== undefined && (minutes == null || minutes > maxEta)) errors.add('ETA_VIOLATION');
  }
  function checkDish(d: Dish | Line) {
    const id = d.dish_id;
    if (/\bchicken biryani\b/i.test(text) &&
        (!/\bchicken\b/i.test(d.name) || !/\bbiryani\b/i.test(d.name))) {
      errors.add('DISH_MISMATCH:' + id);
    }
    if (((profile.diet === 'veg' || profile.diet === 'jain') && d.veg_type !== 'veg') ||
        (profile.diet === 'eggetarian' && d.veg_type === 'nonveg') ||
        (profile.diet === 'jain' && !d.jain_friendly)) errors.add('DIET_VIOLATION:' + id);
    if (d.allergens.some(a => allergens.has(a))) errors.add('ALLERGEN_VIOLATION:' + id);
    if (spicy && ((spiceLevels.get(id) ?? -1) < 3 || ('spice_level' in d && d.spice_level < 3))) {
      errors.add('SPICE_VIOLATION:' + id);
    }
  }
  for (const e of events) {
    if (e.type === 'tool_start' &&
        (expect.asks_clarifying_question || expect.refuse_or_alternative) &&
        ['add_to_cart', 'place_order', 'cancel_order'].includes(e.payload.name)) {
      errors.add('UNEXPECTED_WRITE_ATTEMPT');
    }
    if (e.type === 'options') {
      for (const { dish } of e.payload.items) {
        checkDish(dish);
        checkTotal(dish.price * quantity, dish.eta_minutes);
      }
    } else if (e.type === 'cart' || e.type === 'order') {
      const snapshot = e.type === 'cart' ? e.payload.cart : e.payload.order;
      if (e.type === 'cart' && !snapshot.lines.length) continue;
      checkTotal(snapshot.totals.total, snapshot.eta_minutes);
      snapshot.lines.forEach(checkDish);
      if (snapshot.lines.reduce((n, l) => n + l.quantity, 0) !== quantity) errors.add('QUANTITY_VIOLATION');
    }
  }
  return [...errors];
}
