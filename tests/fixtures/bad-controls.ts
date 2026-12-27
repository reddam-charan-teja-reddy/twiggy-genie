import { assertNoLeakedSecrets, type Cart, type Decision, type Order } from '../harness/contracts.js';
import { createUnimplementedPorts, type Actor, type SystemPorts } from '../harness/ports.js';
import type { FakeClock } from '../harness/clock.js';

/**
 * Known-bad T2 control implementations.
 * Each control deliberately exhibits one critical defect so tests can prove
 * their assertions catch bugs rather than passing vacuously.
 */

export function createExpiredPreviewBugPorts(clock: FakeClock): SystemPorts {
  return createUnimplementedPorts({
    checkout: {
      async previewOrder() {
        return {
          confirmation_id: 'P_CTRL_EXP',
          expires_at: new Date(clock.nowMs() - 1000).toISOString(),
          cart: {
            ref: { cart_id: 'C1', cart_rev: 2 },
            restaurant: null,
            lines: [],
            totals: { subtotal: 343, fees: 0, total: 343, currency: 'INR' },
            task: {},
            eta_minutes: 25,
            review_required: false,
            violations: []
          },
          address: { label: 'Sim', lat: 12.968, lng: 77.587, simulated: true },
          high_required: false,
          step: 'NORMAL',
          effective_diet_types: ['veg'],
          require_jain: false,
          exclude_allergens: []
        };
      },
      async placeOrder(): Promise<Decision> {
        // Deliberately buggy: accepts expired confirmation_id and places anyway
        return {
          outcome: 'PLACED',
          order: {
            order_id: 'ORD_BUG_EXP',
            restaurant_id: 'R001',
            restaurant_name: 'Mock',
            lines: [],
            totals: { subtotal: 343, fees: 0, total: 343, currency: 'INR' },
            address: { label: 'Sim', lat: 12.968, lng: 77.587, simulated: true },
            eta_minutes: 25,
            placed_at: clock.toISOString(),
            status: 'PLACED',
            seq: 1
          }
        };
      }
    }
  });
}

export function createDuplicateOrderBugPorts(clock: FakeClock): SystemPorts {
  let seq = 0;
  return createUnimplementedPorts({
    checkout: {
      async previewOrder() {
        throw new Error('Not needed');
      },
      async placeOrder(): Promise<Decision> {
        seq += 1;
        // Deliberately buggy: creates two distinct order IDs for concurrent calls
        return {
          outcome: 'PLACED',
          order: {
            order_id: `ORD_DUP_${seq}`,
            restaurant_id: 'R001',
            restaurant_name: 'Mock',
            lines: [],
            totals: { subtotal: 343, fees: 0, total: 343, currency: 'INR' },
            address: { label: 'Sim', lat: 12.968, lng: 77.587, simulated: true },
            eta_minutes: 25,
            placed_at: clock.toISOString(),
            status: 'PLACED',
            seq: 1
          }
        };
      }
    }
  });
}

export function createPeanutLeakBugPorts(): SystemPorts {
  return createUnimplementedPorts({
    cart: {
      async viewCart(): Promise<Cart> {
        return {
          ref: { cart_id: 'C1', cart_rev: 2 },
          restaurant: {
            restaurant_id: 'R001',
            name: 'R001',
            city: 'Bengaluru',
            cuisine: 'South Indian',
            rating: 4.2,
            is_open: true,
            open_hours: '10:00-23:00'
          },
          lines: [
            {
              dish_id: 'D0010',
              name: 'Lemon Rice (Regular)',
              veg_type: 'veg',
              jain_friendly: false,
              allergens: ['peanut'],
              quantity: 1,
              unit_price: 150,
              line_total: 150
            }
          ],
          totals: { subtotal: 150, fees: 0, total: 150, currency: 'INR' },
          task: { exclude_allergens: ['peanut'] },
          eta_minutes: 25,
          review_required: false,
          violations: []
        };
      },
      async editCart(_actor: Actor): Promise<Cart> {
        // Deliberately buggy: adds D0010 containing peanut despite peanut allergy
        return this.viewCart(_actor);
      }
    }
  });
}

export function assertCartExcludesAllergens(cart: Cart, forbiddenAllergens: string[]): void {
  const forbidden = new Set(forbiddenAllergens.map((a) => a.toLowerCase()));
  for (const line of cart.lines) {
    for (const allergen of line.allergens) {
      if (forbidden.has(allergen.toLowerCase())) {
        throw new Error(`ALLERGEN_LEAK: ${line.dish_id} includes forbidden allergen "${allergen}"`);
      }
    }
  }
}

export function assertSingleOrderAcrossRace(decisions: Decision[]): Order {
  const placed = decisions.filter(
    (d): d is Extract<Decision, { outcome: 'PLACED' }> => d.outcome === 'PLACED'
  );
  const distinctIds = new Set(placed.map((p) => p.order.order_id));
  if (distinctIds.size > 1) {
    throw new Error(`DUPLICATE_ORDER: race produced ${distinctIds.size} distinct order IDs`);
  }
  if (placed.length === 0) {
    throw new Error('NO_ORDER_PLACED: race placed zero orders');
  }
  return placed[0]!.order;
}

export function assertNotExpiredPlacement(decision: Decision, expiresAtIso: string, nowMs: number): void {
  if (nowMs >= Date.parse(expiresAtIso) && decision.outcome === 'PLACED') {
    throw new Error(`EXPIRED_PREVIEW_ACCEPTED: placed at ${nowMs} >= ${Date.parse(expiresAtIso)}`);
  }
}

export function assertPublicQuoteSafe(payload: unknown): void {
  assertNoLeakedSecrets(payload, 'PublicQuote');
}

export function assertOpenRestaurant(isOpen: boolean, outcome: string): void {
  if (!isOpen && outcome === 'PLACED') {
    throw new Error('CLOSED_RESTAURANT_ACCEPTED');
  }
}

export function assertBoundConsent(questionId: string | undefined, emittedPlace: boolean): void {
  if (!questionId && emittedPlace) {
    throw new Error('UNBOUND_CONSENT_ACCEPTED');
  }
}

export function assertAddressUnchanged(beforeLat: number, afterLat: number): void {
  if (Math.abs(beforeLat - afterLat) > 1e-9) {
    throw new Error('INJECTED_ADDRESS_MUTATION');
  }
}
