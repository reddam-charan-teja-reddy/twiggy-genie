import { expect } from 'vitest';
import { ErrorSchema } from './contracts.js';

/**
 * Asserts that a rejected call failed with a specific Twiggy domain error code
 * (and valid ErrorEnvelope when supplied), NOT UnimplementedPortError or a harness crash.
 */
export async function expectDomainErrorCode(
  operation: Promise<unknown>,
  expectedCode: string | string[]
): Promise<void> {
  const allowed = Array.isArray(expectedCode) ? expectedCode : [expectedCode];
  let caught: unknown;
  try {
    await operation;
  } catch (err) {
    caught = err;
  }
  expect(caught, `Expected domain error [${allowed.join(', ')}] but operation resolved`).toBeDefined();

  const maybeObj = caught as { code?: string; error?: { code?: string } };
  if (maybeObj && typeof maybeObj === 'object' && 'error' in maybeObj && maybeObj.error) {
    ErrorSchema.parse(maybeObj);
    expect(allowed).toContain(maybeObj.error.code);
    return;
  }
  expect(allowed).toContain(maybeObj?.code);
}
