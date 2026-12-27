import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../harness/clock.js';
import { expectDomainErrorCode } from '../../harness/assertions.js';
import { rupeesToPaise } from '../../harness/contracts.js';
import { computeCityMeans, loadDataset } from '../../fixtures/dataset.js';
import {
  createIdentityService,
  normalizeAndValidateAllergens,
  SupabaseProviderVerifier,
  type IdentityService
} from '../../../packages/identity/src/index.js';
import {
  CryptoIdGenerator,
  DomainError,
  type AccountRecord,
  type Actor,
  type City,
  type Clock,
  type CredentialRecord,
  type DatabaseStore,
  type ProfileRecord,
  type RawSeedDish,
  type RawSeedRestaurant,
  type SeedCatalogueResult,
  type TransactionContext
} from '../../../packages/core/src/index.js';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

class TestIdentityDb implements DatabaseStore {
  private readonly accounts = new Map<string, AccountRecord>();
  private readonly profiles = new Map<string, ProfileRecord>();
  private readonly credentialsById = new Map<string, CredentialRecord>();
  private readonly credentialIdByDigest = new Map<string, string>();
  private readonly cityMeans: Partial<Record<City, { lat: number; lng: number }>>;
  private readonly locks = new Map<string, Promise<void>>();

  constructor(cityMeans: Partial<Record<City, { lat: number; lng: number }>>) {
    this.cityMeans = { ...cityMeans };
  }

  private createTx(): TransactionContext {
    const partial: Partial<TransactionContext> = {
      getAccountById: async (owner) => {
        const row = this.accounts.get(owner);
        return row ? { ...row } : null;
      },
      getAccountByIssuerSubject: async (issuer, subject) => {
        for (const account of this.accounts.values()) {
          if (account.issuer === issuer && account.subject === subject) {
            return { ...account };
          }
        }
        return null;
      },
      insertAccount: async (account) => {
        if (this.accounts.has(account.id)) {
          throw new DomainError('REQUEST_CONFLICT', `Duplicate account ${account.id}`);
        }
        if (account.issuer !== null && account.subject !== null) {
          for (const existing of this.accounts.values()) {
            if (existing.issuer === account.issuer && existing.subject === account.subject) {
              throw new DomainError('REQUEST_CONFLICT', 'Duplicate (issuer, subject)');
            }
          }
        }
        this.accounts.set(account.id, { ...account });
      },
      getProfileByOwner: async (owner) => {
        const row = this.profiles.get(owner);
        return row ? { ...row, allergens: [...row.allergens] } : null;
      },
      upsertProfile: async (profile, expectedRev) => {
        const existing = this.profiles.get(profile.owner);
        if (expectedRev !== undefined) {
          if (!existing || existing.rev !== expectedRev) {
            throw new DomainError('REQUEST_CONFLICT', 'Profile revision mismatch');
          }
        }
        const nextRev = existing
          ? profile.rev > existing.rev
            ? profile.rev
            : existing.rev + 1
          : profile.rev >= 1
            ? profile.rev
            : 1;
        const stored: ProfileRecord = {
          ...profile,
          rev: nextRev,
          allergens: [...profile.allergens]
        };
        this.profiles.set(profile.owner, stored);
        return { ...stored, allergens: [...stored.allergens] };
      },
      getCredentialByDigest: async (digest) => {
        const id = this.credentialIdByDigest.get(digest);
        if (!id) return null;
        const cred = this.credentialsById.get(id);
        return cred ? { ...cred } : null;
      },
      getCredentialById: async (owner, credentialId) => {
        const cred = this.credentialsById.get(credentialId);
        if (!cred || cred.owner !== owner) return null;
        return { ...cred };
      },
      insertCredential: async (credential) => {
        if (
          this.credentialsById.has(credential.id) ||
          this.credentialIdByDigest.has(credential.digest)
        ) {
          throw new DomainError('REQUEST_CONFLICT', 'Duplicate credential');
        }
        this.credentialsById.set(credential.id, { ...credential });
        this.credentialIdByDigest.set(credential.digest, credential.id);
      },
      revokeCredentialById: async (owner, credentialId, revokedAt) => {
        const cred = this.credentialsById.get(credentialId);
        if (!cred || cred.owner !== owner) return false;
        if (cred.revokedAt === null) {
          cred.revokedAt = revokedAt;
        }
        return true;
      },
      revokeSessionChildren: async (owner, parentSessionId, revokedAt) => {
        for (const cred of this.credentialsById.values()) {
          if (
            cred.owner === owner &&
            cred.parentSessionId === parentSessionId &&
            cred.revokedAt === null
          ) {
            cred.revokedAt = revokedAt;
          }
        }
      },
      getCityMean: async (city) => {
        const mean = this.cityMeans[city];
        return mean ? { ...mean } : null;
      },
      listRestaurantsByCity: async () => [],
      getRestaurantById: async () => null,
      listDishesByRestaurant: async () => [],
      getDishById: async () => null,
      getActiveCartByOwner: async () => null
    };
    return partial as TransactionContext;
  }

  async withTransaction<T>(
    lockKeys: string[],
    fn: (tx: TransactionContext) => Promise<T>
  ): Promise<T> {
    const sortedKeys = [...new Set(lockKeys)].sort();
    const releases: Array<() => void> = [];

    for (const key of sortedKeys) {
      const prev = this.locks.get(key) ?? Promise.resolve();
      let release!: () => void;
      const next = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.locks.set(
        key,
        prev.then(() => next)
      );
      await prev;
      releases.push(release);
    }

    try {
      return await fn(this.createTx());
    } finally {
      for (const release of releases.reverse()) {
        release();
      }
    }
  }

  async read<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T> {
    return fn(this.createTx());
  }

  async seedCatalogue(_input: {
    sourceRevision: string;
    restaurants: RawSeedRestaurant[];
    dishes: RawSeedDish[];
  }): Promise<SeedCatalogueResult> {
    return {
      sourceRevision: _input.sourceRevision,
      restaurantsUpserted: 0,
      dishesUpserted: 0,
      zeroSpiceDishes: 0,
      revisionsIncremented: 0,
      importApplied: false
    };
  }

  async close(): Promise<void> {
    return undefined;
  }
}

function createTestIdentity(clock: Clock = new FakeClock('2026-12-26T12:00:00.000Z')): {
  identity: IdentityService;
  cityMeans: Record<City, { lat: number; lng: number }>;
} {
  const { restaurants } = loadDataset();
  const cityMeans = computeCityMeans(restaurants);
  const db = new TestIdentityDb(cityMeans);
  const identity = createIdentityService({
    db,
    clock,
    ids: new CryptoIdGenerator()
  });
  return { identity, cityMeans };
}

describe('TID · Identity, onboarding gate, profile updates & credential lifecycle', () => {
  it('AUTH-02: issueEvaluation creates fresh isolated EVAL accounts with SIMULATED city-mean address, 24h TTL, and EXTERNAL channel', async () => {
    const clock = new FakeClock('2026-12-26T12:00:00.000Z');
    const { identity, cityMeans } = createTestIdentity(clock);

    const evalInput = {
      diet: 'veg' as const,
      allergens: ['peanuts'],
      city: 'Bengaluru' as const,
      budget: 500
    };

    const tok1 = await identity.issueEvaluation(evalInput);
    const tok2 = await identity.issueEvaluation(evalInput);
    expect(tok1.token).toBeTruthy();
    expect(tok2.token).toBeTruthy();
    expect(tok1.token).not.toBe(tok2.token);

    const actor1 = await identity.authenticateBearer(tok1.token);
    const actor2 = await identity.authenticateBearer(tok2.token);
    expect(actor1.owner).not.toBe(actor2.owner);
    expect(actor1.credentialId).not.toBe(actor2.credentialId);
    expect(actor1.accountKind).toBe('EVAL');
    expect(actor2.accountKind).toBe('EVAL');
    expect(actor1.channel).toBe('EXTERNAL');
    expect(actor2.channel).toBe('EXTERNAL');

    const profile1 = await identity.getProfile(actor1);
    expect(profile1.diet).toBe('veg');
    expect(profile1.allergens).toEqual(['peanut']);
    expect(profile1.city).toBe('Bengaluru');
    expect(profile1.budget).toBe(500);
    expect(profile1.profile_rev).toBe(1);
    expect(profile1.address).not.toBeNull();
    expect(profile1.address?.simulated).toBe(true);
    expect(profile1.address?.lat).toBeCloseTo(cityMeans.Bengaluru.lat, 6);
    expect(profile1.address?.lng).toBeCloseTo(cityMeans.Bengaluru.lng, 6);

    // Invalid eval profile rejected with 422 INVALID_INPUT / UNSUPPORTED_ALLERGY
    await expectDomainErrorCode(
      identity.issueEvaluation({
        ...evalInput,
        budget: -10
      }),
      'INVALID_INPUT'
    );
    await expectDomainErrorCode(
      identity.issueEvaluation({
        ...evalInput,
        allergens: ['sesame']
      }),
      'UNSUPPORTED_ALLERGY'
    );

    // Still valid immediately before 24h TTL
    clock.advanceMs(ONE_DAY_MS - 1000);
    const stillValid = await identity.authenticateBearer(tok1.token);
    expect(stillValid.owner).toBe(actor1.owner);

    // Expired at/after 24h TTL
    clock.advanceMs(1000);
    await expectDomainErrorCode(identity.authenticateBearer(tok1.token), 'UNAUTHENTICATED');
  });

  it('AUTH-01: exchangeSession maps verified provider bearer to un-onboarded MEMBER, issues sessionCookie + csrfToken, and gates getProfile with 409 PROFILE_REQUIRED until putProfile', async () => {
    const clock = new FakeClock('2026-12-26T12:00:00.000Z');
    const { identity } = createTestIdentity(clock);

    await expectDomainErrorCode(identity.exchangeSession(''), 'UNAUTHENTICATED');
    await expectDomainErrorCode(
      identity.exchangeSession('invalid.provider.jwt'),
      'UNAUTHENTICATED'
    );

    const session1 = await identity.exchangeSession('provider-jwt:sub-member-auth01');
    const session2 = await identity.exchangeSession('provider-jwt:sub-member-auth01');
    expect(session1.sessionCookie).toBeTruthy();
    expect(session1.csrfToken).toBeTruthy();
    expect(session2.sessionCookie).toBeTruthy();
    expect(session2.csrfToken).toBeTruthy();
    expect(session2.sessionCookie).not.toBe(session1.sessionCookie);
    expect(session2.csrfToken).not.toBe(session1.csrfToken);

    // Browser session cookies must authenticate via authenticateSession, never authenticateBearer
    await expectDomainErrorCode(
      identity.authenticateBearer(session1.sessionCookie),
      'UNAUTHENTICATED'
    );
    const auth1 = await identity.authenticateSession(session1.sessionCookie);
    const auth2 = await identity.authenticateSession(session2.sessionCookie);
    expect(auth1.actor.owner).toBe(auth2.actor.owner);
    expect(auth1.actor.channel).toBe('BROWSER');
    expect(auth1.actor.accountKind).toBe('MEMBER');
    expect(auth1.csrfToken).toBe(session1.csrfToken);

    const unonboardedMember: Actor = auth1.actor;

    await expectDomainErrorCode(identity.getProfile(unonboardedMember), 'PROFILE_REQUIRED');

    const onboarded = await identity.putProfile(unonboardedMember, {
      diet: 'veg',
      city: 'Bengaluru',
      allergens: [],
      budget: 750
    });
    expect(onboarded.profile_rev).toBe(2);
    expect(onboarded.diet).toBe('veg');
    expect(onboarded.city).toBe('Bengaluru');
    expect(onboarded.budget).toBe(750);
    expect(onboarded.address).toBeNull();

    const fetched = await identity.getProfile(unonboardedMember);
    expect(fetched).toEqual(onboarded);

    // Session revocation invalidates that session while keeping sibling sessions valid
    await identity.revokeSession(auth1.actor);
    await expectDomainErrorCode(
      identity.authenticateSession(session1.sessionCookie),
      'UNAUTHENTICATED'
    );
    const auth2StillValid = await identity.authenticateSession(session2.sessionCookie);
    expect(auth2StillValid.actor.owner).toBe(auth1.actor.owner);

    // SupabaseProviderVerifier verifies JWT via /auth/v1/user and maps failures accurately
    const supaOk = new SupabaseProviderVerifier({
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon-key',
      fetchImpl: async () =>
        new Response(JSON.stringify({ id: 'supa-user-123' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    });
    expect(await supaOk.verify('valid-jwt')).toEqual({
      issuer: 'https://example.supabase.co',
      subject: 'supa-user-123'
    });

    const supaUnauthorized = new SupabaseProviderVerifier({
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon-key',
      fetchImpl: async () => new Response('Unauthorized', { status: 401 })
    });
    await expectDomainErrorCode(supaUnauthorized.verify('bad-jwt'), 'UNAUTHENTICATED');

    const supaDown = new SupabaseProviderVerifier({
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon-key',
      fetchImpl: async () => new Response('Unavailable', { status: 503 })
    });
    await expectDomainErrorCode(supaDown.verify('any-jwt'), 'TEMPORARY_FAILURE');
  });

  it('AUTH-03: putProfile normalizes allergens, rejects unknown allergens with UNSUPPORTED_ALLERGY, saves USER address & paise budget, increments profile_rev, and rejects stale expected_profile_rev with REQUEST_CONFLICT', async () => {
    const { identity } = createTestIdentity();
    const member: Actor = {
      owner: 'member-auth03-1',
      accountKind: 'MEMBER',
      credentialId: 'cred-browser-auth03-1',
      channel: 'BROWSER'
    };

    expect(normalizeAndValidateAllergens(['Peanuts', 'moongfali', 'tree-nut', 'cashew'])).toEqual([
      'peanut',
      'tree_nut'
    ]);

    const initial = await identity.putProfile(member, {
      diet: 'veg',
      city: 'Bengaluru',
      allergens: [],
      budget: 500
    });
    expect(initial.profile_rev).toBe(1);

    await expectDomainErrorCode(
      identity.putProfile(member, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: ['sesame'],
        budget: 500,
        expected_profile_rev: initial.profile_rev
      }),
      'UNSUPPORTED_ALLERGY'
    );

    const updated = await identity.putProfile(member, {
      diet: 'jain',
      city: 'Pune',
      allergens: ['peanuts', 'dairy', 'moongfali'],
      budget: 1250.5,
      address: {
        label: 'Koregaon Park, Pune',
        lat: 18.5362,
        lng: 73.8939
      },
      expected_profile_rev: initial.profile_rev
    });

    expect(updated.profile_rev).toBe(2);
    expect(updated.diet).toBe('jain');
    expect(updated.city).toBe('Pune');
    expect(updated.budget).toBe(1250.5);
    expect(updated.budget === null ? null : rupeesToPaise(updated.budget)).toBe(125050);
    expect(new Set(updated.allergens)).toEqual(new Set(['peanut', 'dairy']));
    expect(updated.allergens).toHaveLength(2);
    expect(updated.address).toEqual({
      label: 'Koregaon Park, Pune',
      lat: 18.5362,
      lng: 73.8939,
      simulated: false
    });

    await expectDomainErrorCode(
      identity.putProfile(member, {
        diet: 'nonveg',
        city: 'Mumbai',
        allergens: [],
        budget: 900,
        expected_profile_rev: 1
      }),
      'REQUEST_CONFLICT'
    );
  });

  it('Credential lifecycle & expiry: createExternalCredential issues 24h EXTERNAL bearer, revokeCredential isolates owners (NOT_FOUND) and invalidates immediately, and FakeClock expiry causes UNAUTHENTICATED', async () => {
    const clock = new FakeClock('2026-12-26T12:00:00.000Z');
    const { identity } = createTestIdentity(clock);
    const member: Actor = {
      owner: 'member-cred-1',
      accountKind: 'MEMBER',
      credentialId: 'cred-browser-cred-1',
      channel: 'BROWSER'
    };
    const otherMember: Actor = {
      owner: 'member-cred-2',
      accountKind: 'MEMBER',
      credentialId: 'cred-browser-cred-2',
      channel: 'BROWSER'
    };

    await identity.putProfile(member, {
      diet: 'eggetarian',
      city: 'Mumbai',
      allergens: ['shellfish'],
      budget: 800
    });

    const cred1 = await identity.createExternalCredential(member);
    expect(cred1.credential_id).toBeTruthy();
    expect(cred1.token).toBeTruthy();
    expect(Date.parse(cred1.expires_at)).toBe(clock.nowMs() + ONE_DAY_MS);

    const extActor = await identity.authenticateBearer(cred1.token);
    expect(extActor.owner).toBe(member.owner);
    expect(extActor.accountKind).toBe('MEMBER');
    expect(extActor.credentialId).toBe(cred1.credential_id);
    expect(extActor.channel).toBe('EXTERNAL');

    // Another owner cannot revoke member's credential
    await expectDomainErrorCode(
      identity.revokeCredential(otherMember, cred1.credential_id),
      'NOT_FOUND'
    );
    const stillActive = await identity.authenticateBearer(cred1.token);
    expect(stillActive.credentialId).toBe(cred1.credential_id);

    // Owner revocation immediately invalidates the bearer
    await identity.revokeCredential(member, cred1.credential_id);
    await expectDomainErrorCode(identity.authenticateBearer(cred1.token), 'UNAUTHENTICATED');

    // Second credential expires when FakeClock advances past 24h TTL
    const cred2 = await identity.createExternalCredential(member);
    clock.advanceMs(ONE_DAY_MS);
    await expectDomainErrorCode(identity.authenticateBearer(cred2.token), 'UNAUTHENTICATED');
  });
});
