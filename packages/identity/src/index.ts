import {
  ALLERGEN_ALIASES,
  paiseToRupees,
  ProfileInputSchema,
  ProfileWriteSchema,
  rupeesToPaise,
  type CanonicalAllergen,
  type CredentialResponse,
  type Profile,
  type ProfileInput,
  type ProfileWrite,
  type TokenResponse
} from '../../contracts/src/index.js';
import {
  DomainError,
  sha256Hex,
  type AccountRecord,
  type Actor,
  type Clock,
  type CredentialRecord,
  type DatabaseStore,
  type IdentityPort,
  type IdGenerator,
  type ProfileRecord,
  type TransactionContext
} from '../../core/src/index.js';

const ONE_HOUR_MS = 60 * 60 * 1000;

export interface IdentityConfig {
  externalCredentialTtlMs: number;
  sessionTtlMs: number;
  genieCredentialTtlMs: number;
  audience: string;
}

export interface VerifiedProviderSubject {
  issuer: string;
  subject: string;
}

export interface ProviderVerifier {
  verify(providerBearer: string): Promise<VerifiedProviderSubject>;
}

export interface IdentityServiceDeps {
  db: DatabaseStore;
  clock: Clock;
  ids: IdGenerator;
  providerVerifier?: ProviderVerifier;
  config?: Partial<IdentityConfig>;
}

export interface IdentityService extends IdentityPort {
  authenticateSession(sessionCookie: string): Promise<{ actor: Actor; csrfToken: string }>;
  revokeSession(actor: Actor): Promise<void>;
  issueDemoSession(): Promise<{ sessionCookie: string; csrfToken: string }>;
  createGenieCredential(
    actor: Actor,
    conversationId: string
  ): Promise<{ credentialId: string; token: string; expiresAt: string }>;
}

function formatZodIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string {
  return issues
    .map((issue) => {
      const pathStr = issue.path.map(String).join('.');
      return pathStr ? `${pathStr}: ${issue.message}` : issue.message;
    })
    .join('; ');
}

/**
 * Normalizes raw allergen strings via `ALLERGEN_ALIASES`, deduplicating in stable order.
 * Rejects any unrecognized term with `UNSUPPORTED_ALLERGY`.
 */
export function normalizeAndValidateAllergens(raw: string[]): CanonicalAllergen[] {
  const seen = new Set<CanonicalAllergen>();
  const normalizedList: CanonicalAllergen[] = [];

  for (const entry of raw) {
    const trimmed = entry.trim().toLowerCase();
    const underscored = trimmed.replace(/[\s-]+/g, '_');
    const canonical = ALLERGEN_ALIASES[trimmed] ?? ALLERGEN_ALIASES[underscored];
    if (!canonical) {
      throw new DomainError('UNSUPPORTED_ALLERGY', `Unsupported allergen: ${entry}`);
    }
    if (!seen.has(canonical)) {
      seen.add(canonical);
      normalizedList.push(canonical);
    }
  }

  return normalizedList;
}

/**
 * Deterministic offline/dev provider verifier accepting `provider-jwt:<subject>` tokens
 * and rejecting empty or `invalid.*` tokens with `UNAUTHENTICATED`.
 */
export class LocalProviderVerifier implements ProviderVerifier {
  private readonly issuer: string;

  constructor(issuer = 'local') {
    this.issuer = issuer;
  }

  async verify(providerBearer: string): Promise<VerifiedProviderSubject> {
    const token = providerBearer.trim();
    if (!token || token === 'invalid' || token.startsWith('invalid.')) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid or missing provider bearer token');
    }

    const prefix = 'provider-jwt:';
    if (!token.startsWith(prefix)) {
      throw new DomainError('UNAUTHENTICATED', 'Unrecognized provider bearer token');
    }

    const subject = token.slice(prefix.length).trim();
    if (!subject) {
      throw new DomainError('UNAUTHENTICATED', 'Provider token subject is empty');
    }

    return { issuer: this.issuer, subject };
  }
}

/**
 * Live Supabase JWT verifier calling `${supabaseUrl}/auth/v1/user`.
 */
export class SupabaseProviderVerifier implements ProviderVerifier {
  private readonly userEndpoint: string;
  private readonly supabaseAnonKey: string;
  private readonly issuer: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    supabaseUrl: string;
    supabaseAnonKey: string;
    issuer?: string;
    fetchImpl?: typeof fetch;
  }) {
    const base = options.supabaseUrl.replace(/\/+$/, '');
    this.userEndpoint = `${base}/auth/v1/user`;
    this.supabaseAnonKey = options.supabaseAnonKey;
    this.issuer = options.issuer ?? new URL(options.supabaseUrl).origin;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async verify(providerBearer: string): Promise<VerifiedProviderSubject> {
    const token = providerBearer.trim();
    if (!token) {
      throw new DomainError('UNAUTHENTICATED', 'Missing provider bearer token');
    }

    let response: Response;
    try {
      response = await this.fetchImpl(this.userEndpoint, {
        method: 'GET',
        headers: {
          apikey: this.supabaseAnonKey,
          Authorization: `Bearer ${token}`
        }
      });
    } catch (err) {
      throw new DomainError('TEMPORARY_FAILURE', 'Provider verification unavailable', {
        cause: err
      });
    }

    if (response.status >= 500) {
      throw new DomainError('TEMPORARY_FAILURE', 'Provider verification temporarily unavailable');
    }

    if (!response.ok) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid provider bearer token');
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (err) {
      throw new DomainError('TEMPORARY_FAILURE', 'Invalid provider response payload', {
        cause: err
      });
    }

    const userId =
      payload && typeof payload === 'object' && 'id' in payload && typeof payload.id === 'string'
        ? payload.id.trim()
        : '';
    if (!userId) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid provider bearer token');
    }

    return { issuer: this.issuer, subject: userId };
  }
}

function toProfileView(record: ProfileRecord): Profile {
  if (!record.onboarded || record.diet === null || record.city === null) {
    throw new DomainError('PROFILE_REQUIRED', 'Profile onboarding required');
  }

  const address =
    record.locationKind !== 'UNSET' &&
    record.addressLabel !== null &&
    record.lat !== null &&
    record.lng !== null
      ? {
          label: record.addressLabel,
          lat: record.lat,
          lng: record.lng,
          simulated: record.locationKind === 'SIMULATED'
        }
      : null;

  return {
    diet: record.diet,
    city: record.city,
    allergens: [...record.allergens],
    budget: record.defaultBudgetPaise !== null ? paiseToRupees(record.defaultBudgetPaise) : null,
    address,
    profile_rev: record.rev
  };
}

function isCredentialExpired(expiresAt: string, nowMs: number): boolean {
  const expiresMs = Date.parse(expiresAt);
  return !Number.isFinite(expiresMs) || nowMs >= expiresMs;
}

async function resolveActiveAccount(
  tx: TransactionContext,
  owner: string
): Promise<AccountRecord> {
  const account = await tx.getAccountById(owner);
  if (!account || account.state !== 'ACTIVE') {
    throw new DomainError('UNAUTHENTICATED', 'Account inactive or missing');
  }
  return account;
}

/**
 * Creates the Identity service implementing `IdentityPort` plus browser session
 * authentication and revocation for HTTP edge routes.
 */
export function createIdentityService(deps: IdentityServiceDeps): IdentityService {
  const { db, clock, ids } = deps;
  const providerVerifier = deps.providerVerifier ?? new LocalProviderVerifier();
  const config: IdentityConfig = {
    externalCredentialTtlMs: deps.config?.externalCredentialTtlMs ?? 24 * ONE_HOUR_MS,
    sessionTtlMs: deps.config?.sessionTtlMs ?? 24 * ONE_HOUR_MS,
    genieCredentialTtlMs: deps.config?.genieCredentialTtlMs ?? 15 * 60 * 1000,
    audience: deps.config?.audience ?? 'twiggy'
  };

  const createBrowserSessionForSubject = async (
    issuer: string,
    subject: string
  ): Promise<{ sessionCookie: string; csrfToken: string }> => {
    const rawSessionToken = ids.randomToken(32);
    const csrfToken = ids.randomToken(16);
    const credentialId = ids.nextId('cred');

    const knownAccount = await db.read((tx) => tx.getAccountByIssuerSubject(issuer, subject));
    const lockKeys = knownAccount
      ? [`owner:${knownAccount.id}`, `provider:${issuer}:${subject}`]
      : [`provider:${issuer}:${subject}`];

    return db.withTransaction(lockKeys, async (tx) => {
      const nowMs = clock.nowMs();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + config.sessionTtlMs).toISOString();

      let account = await tx.getAccountByIssuerSubject(issuer, subject);
      if (account) {
        if (account.state !== 'ACTIVE') {
          throw new DomainError('UNAUTHENTICATED', 'Account is disabled');
        }
      } else {
        const owner = ids.nextId('member');
        account = {
          id: owner,
          kind: 'MEMBER',
          issuer,
          subject,
          state: 'ACTIVE',
          purgeAfter: null,
          createdAt: nowIso,
          updatedAt: nowIso
        };
        await tx.insertAccount(account);

        const pendingProfile: ProfileRecord = {
          owner,
          rev: 1,
          onboarded: false,
          diet: null,
          allergens: [],
          city: null,
          addressLabel: null,
          lat: null,
          lng: null,
          locationKind: 'UNSET',
          defaultBudgetPaise: null,
          createdAt: nowIso,
          updatedAt: nowIso
        };
        await tx.upsertProfile(pendingProfile);
      }

      const credential: CredentialRecord = {
        id: credentialId,
        owner: account.id,
        digest: sha256Hex(rawSessionToken),
        audience: config.audience,
        clientKind: 'BROWSER',
        parentSessionId: null,
        evalConversationId: null,
        csrfToken,
        expiresAt,
        revokedAt: null,
        createdAt: nowIso
      };
      await tx.insertCredential(credential);

      return { sessionCookie: rawSessionToken, csrfToken };
    });
  };

  return {
    async issueEvaluation(profile: ProfileInput): Promise<TokenResponse> {
      const parsed = ProfileInputSchema.safeParse(profile);
      if (!parsed.success) {
        throw new DomainError('INVALID_INPUT', formatZodIssues(parsed.error.issues), {
          httpStatus: 422
        });
      }

      const allergens = normalizeAndValidateAllergens(parsed.data.allergens);
      let defaultBudgetPaise: number;
      try {
        defaultBudgetPaise = rupeesToPaise(parsed.data.budget);
      } catch (err) {
        throw new DomainError('INVALID_INPUT', 'Invalid budget amount', {
          httpStatus: 422,
          cause: err
        });
      }

      const owner = ids.nextId('eval');
      const rawToken = ids.randomToken(32);
      const credentialId = ids.nextId('cred');

      return db.withTransaction([`owner:${owner}`], async (tx) => {
        const cityMean = await tx.getCityMean(parsed.data.city);
        if (!cityMean) {
          throw new DomainError(
            'TEMPORARY_FAILURE',
            `Catalogue city mean unavailable for ${parsed.data.city}`
          );
        }

        const nowMs = clock.nowMs();
        const nowIso = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + config.externalCredentialTtlMs).toISOString();

        const account: AccountRecord = {
          id: owner,
          kind: 'EVAL',
          issuer: null,
          subject: null,
          state: 'ACTIVE',
          purgeAfter: null,
          createdAt: nowIso,
          updatedAt: nowIso
        };
        await tx.insertAccount(account);

        const profileRecord: ProfileRecord = {
          owner,
          rev: 1,
          onboarded: true,
          diet: parsed.data.diet,
          allergens,
          city: parsed.data.city,
          addressLabel: `Simulated ${parsed.data.city} centre`,
          lat: cityMean.lat,
          lng: cityMean.lng,
          locationKind: 'SIMULATED',
          defaultBudgetPaise,
          createdAt: nowIso,
          updatedAt: nowIso
        };
        await tx.upsertProfile(profileRecord);

        const credential: CredentialRecord = {
          id: credentialId,
          owner,
          digest: sha256Hex(rawToken),
          audience: config.audience,
          clientKind: 'EXTERNAL',
          parentSessionId: null,
          evalConversationId: null,
          csrfToken: null,
          expiresAt,
          revokedAt: null,
          createdAt: nowIso
        };
        await tx.insertCredential(credential);

        return { token: rawToken };
      });
    },

    async authenticateBearer(bearer: string): Promise<Actor> {
      if (typeof bearer !== 'string' || bearer.trim().length === 0) {
        throw new DomainError('UNAUTHENTICATED', 'Missing bearer token');
      }

      const digest = sha256Hex(bearer);
      return db.read(async (tx) => {
        const cred = await tx.getCredentialByDigest(digest);
        if (!cred || cred.audience !== config.audience) {
          throw new DomainError('UNAUTHENTICATED', 'Invalid bearer credential');
        }
        if (cred.clientKind === 'BROWSER') {
          throw new DomainError(
            'UNAUTHENTICATED',
            'Browser session cookies cannot access bearer routes'
          );
        }
        if (cred.revokedAt !== null || isCredentialExpired(cred.expiresAt, clock.nowMs())) {
          throw new DomainError('UNAUTHENTICATED', 'Credential expired or revoked');
        }

        const account = await resolveActiveAccount(tx, cred.owner);
        return {
          owner: account.id,
          accountKind: account.kind,
          credentialId: cred.id,
          channel: cred.clientKind,
          ...(cred.evalConversationId !== null
            ? { conversationId: cred.evalConversationId }
            : {})
        };
      });
    },

    async authenticateSession(
      sessionCookie: string
    ): Promise<{ actor: Actor; csrfToken: string }> {
      if (typeof sessionCookie !== 'string' || sessionCookie.trim().length === 0) {
        throw new DomainError('UNAUTHENTICATED', 'Missing session cookie');
      }

      const digest = sha256Hex(sessionCookie);
      return db.read(async (tx) => {
        const cred = await tx.getCredentialByDigest(digest);
        if (!cred || cred.audience !== config.audience || cred.clientKind !== 'BROWSER') {
          throw new DomainError('UNAUTHENTICATED', 'Invalid session credential');
        }
        if (
          cred.revokedAt !== null ||
          !cred.csrfToken ||
          isCredentialExpired(cred.expiresAt, clock.nowMs())
        ) {
          throw new DomainError('UNAUTHENTICATED', 'Session expired or revoked');
        }

        const account = await resolveActiveAccount(tx, cred.owner);
        return {
          actor: {
            owner: account.id,
            accountKind: account.kind,
            credentialId: cred.id,
            channel: 'BROWSER'
          },
          csrfToken: cred.csrfToken
        };
      });
    },

    async revokeSession(actor: Actor): Promise<void> {
      await db.withTransaction([`owner:${actor.owner}`], async (tx) => {
        const nowIso = clock.toISOString();
        await tx.revokeCredentialById(actor.owner, actor.credentialId, nowIso);
        await tx.revokeSessionChildren(actor.owner, actor.credentialId, nowIso);
      });
    },

    async exchangeSession(
      providerBearer: string
    ): Promise<{ sessionCookie: string; csrfToken: string }> {
      const { issuer, subject } = await providerVerifier.verify(providerBearer);
      return createBrowserSessionForSubject(issuer, subject);
    },

    async issueDemoSession(): Promise<{ sessionCookie: string; csrfToken: string }> {
      const subject = `demo-${ids.nextId('user')}`;
      return createBrowserSessionForSubject('twiggy:demo', subject);
    },

    async getProfile(actor: Actor): Promise<Profile> {
      return db.read(async (tx) => {
        const account = await tx.getAccountById(actor.owner);
        if (account && account.state !== 'ACTIVE') {
          throw new DomainError('UNAUTHENTICATED', 'Account is disabled');
        }
        const profile = await tx.getProfileByOwner(actor.owner);
        if (!profile) {
          throw new DomainError('PROFILE_REQUIRED', 'Profile onboarding required');
        }
        return toProfileView(profile);
      });
    },

    async putProfile(actor: Actor, input: ProfileWrite): Promise<Profile> {
      const parsed = ProfileWriteSchema.safeParse(input);
      if (!parsed.success) {
        throw new DomainError('INVALID_INPUT', formatZodIssues(parsed.error.issues));
      }

      const allergens = normalizeAndValidateAllergens(parsed.data.allergens);
      let defaultBudgetPaise: number;
      try {
        defaultBudgetPaise = rupeesToPaise(parsed.data.budget);
      } catch (err) {
        throw new DomainError('INVALID_INPUT', 'Invalid budget amount', { cause: err });
      }

      return db.withTransaction([`owner:${actor.owner}`], async (tx) => {
        const nowIso = clock.toISOString();
        const existingAccount = await tx.getAccountById(actor.owner);
        if (existingAccount) {
          if (existingAccount.state !== 'ACTIVE') {
            throw new DomainError('UNAUTHENTICATED', 'Account is disabled');
          }
        } else {
          await tx.insertAccount({
            id: actor.owner,
            kind: actor.accountKind,
            issuer: actor.accountKind === 'MEMBER' ? 'local' : null,
            subject: actor.accountKind === 'MEMBER' ? actor.owner : null,
            state: 'ACTIVE',
            purgeAfter: null,
            createdAt: nowIso,
            updatedAt: nowIso
          });
        }

        const existing = await tx.getProfileByOwner(actor.owner);

        if (!existing || !existing.onboarded) {
          if (parsed.data.expected_profile_rev !== undefined) {
            throw new DomainError(
              'REQUEST_CONFLICT',
              'Profile does not exist at expected revision'
            );
          }

          const hasAddress = parsed.data.address !== undefined;
          const nextProfile: ProfileRecord = {
            owner: actor.owner,
            rev: existing ? existing.rev + 1 : 1,
            onboarded: true,
            diet: parsed.data.diet,
            allergens,
            city: parsed.data.city,
            addressLabel: hasAddress ? parsed.data.address!.label : null,
            lat: hasAddress ? parsed.data.address!.lat : null,
            lng: hasAddress ? parsed.data.address!.lng : null,
            locationKind: hasAddress ? 'USER' : 'UNSET',
            defaultBudgetPaise,
            createdAt: existing?.createdAt ?? nowIso,
            updatedAt: nowIso
          };

          const saved = await tx.upsertProfile(nextProfile, existing?.rev);
          return toProfileView(saved);
        }

        if (
          parsed.data.expected_profile_rev !== undefined &&
          parsed.data.expected_profile_rev !== existing.rev
        ) {
          throw new DomainError('REQUEST_CONFLICT', 'Stale expected_profile_rev');
        }

        const hasAddress = parsed.data.address !== undefined;
        const nextProfile: ProfileRecord = {
          owner: actor.owner,
          rev: existing.rev + 1,
          onboarded: true,
          diet: parsed.data.diet,
          allergens,
          city: parsed.data.city,
          addressLabel: hasAddress ? parsed.data.address!.label : existing.addressLabel,
          lat: hasAddress ? parsed.data.address!.lat : existing.lat,
          lng: hasAddress ? parsed.data.address!.lng : existing.lng,
          locationKind: hasAddress ? 'USER' : existing.locationKind,
          defaultBudgetPaise,
          createdAt: existing.createdAt,
          updatedAt: nowIso
        };

        const saved = await tx.upsertProfile(nextProfile, existing.rev);

        const profileChanged =
          existing.diet !== saved.diet ||
          existing.city !== saved.city ||
          [...existing.allergens].sort().join(',') !== [...saved.allergens].sort().join(',') ||
          existing.defaultBudgetPaise !== saved.defaultBudgetPaise ||
          existing.addressLabel !== saved.addressLabel ||
          existing.lat !== saved.lat ||
          existing.lng !== saved.lng ||
          existing.locationKind !== saved.locationKind;

        if (profileChanged) {
          const activeCart = await tx.getActiveCartByOwner(actor.owner);
          if (activeCart) {
            await tx.updateCart({
              ...activeCart,
              rev: activeCart.rev + 1,
              validationState: 'REVIEW',
              updatedAt: nowIso
            });
          }
        }

        return toProfileView(saved);
      });
    },

    async createExternalCredential(actor: Actor): Promise<CredentialResponse> {
      if (actor.channel !== 'BROWSER') {
        throw new DomainError(
          'FORBIDDEN_ORIGIN',
          'External credentials require a browser session'
        );
      }

      const credentialId = ids.nextId('cred');
      const rawToken = ids.randomToken(32);

      return db.withTransaction([`owner:${actor.owner}`], async (tx) => {
        await resolveActiveAccount(tx, actor.owner);

        const nowMs = clock.nowMs();
        const nowIso = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + config.externalCredentialTtlMs).toISOString();

        const credential: CredentialRecord = {
          id: credentialId,
          owner: actor.owner,
          digest: sha256Hex(rawToken),
          audience: config.audience,
          clientKind: 'EXTERNAL',
          parentSessionId: null,
          evalConversationId: null,
          csrfToken: null,
          expiresAt,
          revokedAt: null,
          createdAt: nowIso
        };
        await tx.insertCredential(credential);

        return {
          credential_id: credentialId,
          token: rawToken,
          expires_at: expiresAt
        };
      });
    },

    async createGenieCredential(
      actor: Actor,
      conversationId: string
    ): Promise<{ credentialId: string; token: string; expiresAt: string }> {
      const credentialId = ids.nextId('cred');
      const rawToken = ids.randomToken(32);

      return db.withTransaction([`owner:${actor.owner}`], async (tx) => {
        await resolveActiveAccount(tx, actor.owner);

        const nowMs = clock.nowMs();
        const nowIso = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + config.genieCredentialTtlMs).toISOString();

        let parentSessionId: string | null = null;
        let evalConversationId: string | null = null;

        if (actor.channel === 'BROWSER') {
          const parent = await tx.getCredentialById(actor.owner, actor.credentialId);
          if (parent && parent.clientKind === 'BROWSER' && parent.revokedAt === null) {
            parentSessionId = parent.id;
          } else {
            evalConversationId = conversationId;
          }
        } else {
          evalConversationId = conversationId;
        }

        const credential: CredentialRecord = {
          id: credentialId,
          owner: actor.owner,
          digest: sha256Hex(rawToken),
          audience: config.audience,
          clientKind: 'GENIE',
          parentSessionId,
          evalConversationId,
          csrfToken: null,
          expiresAt,
          revokedAt: null,
          createdAt: nowIso
        };
        await tx.insertCredential(credential);

        return {
          credentialId,
          token: rawToken,
          expiresAt
        };
      });
    },

    async revokeCredential(actor: Actor, credentialId: string): Promise<void> {
      if (typeof credentialId !== 'string' || credentialId.trim().length === 0) {
        throw new DomainError('NOT_FOUND', 'Credential not found');
      }

      await db.withTransaction([`owner:${actor.owner}`], async (tx) => {
        const existing = await tx.getCredentialById(actor.owner, credentialId);
        if (!existing) {
          throw new DomainError('NOT_FOUND', 'Credential not found');
        }
        if (existing.revokedAt === null) {
          await tx.revokeCredentialById(actor.owner, credentialId, clock.toISOString());
        }
      });
    }
  };
}
