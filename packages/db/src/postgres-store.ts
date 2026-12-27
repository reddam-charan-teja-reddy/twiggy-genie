import crypto from 'node:crypto';
import pg, { type PoolClient } from 'pg';
import type { CanonicalAllergen } from '../../contracts/src/index.js';
import {
  DomainError,
  type AccountRecord,
  type AppConfig,
  type ApprovalRecord,
  type CartLineRecord,
  type CartRecord,
  type City,
  type ConversationRecord,
  type CredentialRecord,
  type Diet,
  type DishRecord,
  type OrderEventRecord,
  type OrderState,
  type PreviewRecord,
  type PreviewStage,
  type ProfileRecord,
  type PurchaseLineRecord,
  type PurchaseRecord,
  type QuestionRecord,
  type QuestionStatus,
  type QuestionStep,
  type RawSeedDish,
  type RawSeedRestaurant,
  type ReceiptRecord,
  type RestaurantRecord,
  type SeedCatalogueResult,
  type TransactionContext,
  type TurnCheckoutState,
  type TurnRecord,
  type TurnState,
  type VegType
} from '../../core/src/index.js';
import { loadMigrationFiles } from './migrations.js';
import {
  dishFactsEqual,
  restaurantFactsEqual,
  validateAndNormalizeSeed
} from './seed-validation.js';
import type {
  CatalogueCountsReport,
  ConversationRetentionSnapshot,
  DbStoreContract,
  PurgeReport,
  ScrubReport,
  SimulatedProfileDestination
} from './types.js';

const { Pool } = pg;

function lockKeyToInt64String(key: string): string {
  const hash = crypto.createHash('sha256').update(key, 'utf8').digest();
  return hash.readBigInt64BE(0).toString();
}

function toIso(val: unknown): string {
  if (val instanceof Date) {
    return val.toISOString();
  }
  return String(val);
}

function toNullableIso(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  return toIso(val);
}

function mapAccountRow(row: Record<string, unknown>): AccountRecord {
  return {
    id: String(row['id']),
    kind: row['kind'] as 'MEMBER' | 'EVAL',
    issuer: (row['issuer'] as string | null) ?? null,
    subject: (row['subject'] as string | null) ?? null,
    state: row['state'] as 'ACTIVE' | 'DISABLED',
    purgeAfter: toNullableIso(row['purge_after']),
    createdAt: toIso(row['created_at']),
    updatedAt: toIso(row['updated_at'])
  };
}

function mapProfileRow(row: Record<string, unknown>): ProfileRecord {
  return {
    owner: String(row['owner']),
    rev: Number(row['rev']),
    onboarded: Boolean(row['onboarded']),
    diet: (row['diet'] as Diet | null) ?? null,
    allergens: Array.isArray(row['allergens']) ? (row['allergens'] as CanonicalAllergen[]) : [],
    city: (row['city'] as City | null) ?? null,
    addressLabel: (row['address_label'] as string | null) ?? null,
    lat: row['lat'] !== null && row['lat'] !== undefined ? Number(row['lat']) : null,
    lng: row['lng'] !== null && row['lng'] !== undefined ? Number(row['lng']) : null,
    locationKind: row['location_kind'] as 'UNSET' | 'USER' | 'SIMULATED',
    defaultBudgetPaise:
      row['default_budget'] !== null && row['default_budget'] !== undefined
        ? Number(row['default_budget'])
        : null,
    createdAt: toIso(row['created_at']),
    updatedAt: toIso(row['updated_at'])
  };
}

function mapCredentialRow(row: Record<string, unknown>): CredentialRecord {
  return {
    id: String(row['id']),
    owner: String(row['owner']),
    digest: String(row['digest']),
    audience: String(row['audience']),
    clientKind: row['client_kind'] as CredentialRecord['clientKind'],
    parentSessionId: (row['parent_session_id'] as string | null) ?? null,
    evalConversationId: (row['eval_conversation_id'] as string | null) ?? null,
    csrfToken: (row['csrf_token'] as string | null) ?? null,
    expiresAt: toIso(row['expires_at']),
    revokedAt: toNullableIso(row['revoked_at']),
    createdAt: toIso(row['created_at'])
  };
}

function mapRestaurantRow(row: Record<string, unknown>): RestaurantRecord {
  return {
    id: String(row['id']),
    name: String(row['name']),
    city: row['city'] as City,
    cuisine: String(row['cuisine']),
    description: String(row['description']),
    lat: Number(row['lat']),
    lng: Number(row['lng']),
    rating: Number(row['rating']),
    openHours: String(row['open_hours']),
    isOpen: Boolean(row['is_open']),
    priceBand: Number(row['price_band']),
    active: Boolean(row['active']),
    rev: Number(row['rev'])
  };
}

function mapDishRow(row: Record<string, unknown>): DishRecord {
  return {
    id: String(row['id']),
    restaurantId: String(row['restaurant_id']),
    name: String(row['name']),
    vegType: row['veg_type'] as VegType,
    jainFriendly: Boolean(row['jain_friendly']),
    spiceLevel: Number(row['spice_level']),
    allergens: Array.isArray(row['allergens']) ? (row['allergens'] as CanonicalAllergen[]) : [],
    unitPricePaise: Number(row['unit_price']),
    prepMinutes: Number(row['prep_minutes']),
    rating: Number(row['rating']),
    active: Boolean(row['active']),
    rev: Number(row['rev'])
  };
}

function mapCartRow(row: Record<string, unknown>): CartRecord {
  return {
    id: String(row['id']),
    owner: String(row['owner']),
    state: row['state'] as CartRecord['state'],
    rev: Number(row['rev']),
    restaurantId: (row['restaurant_id'] as string | null) ?? null,
    constraints: (row['constraints'] as Record<string, unknown>) ?? {},
    validationState: row['validation_state'] as CartRecord['validationState'],
    checkedProfileRev: Number(row['checked_profile_rev']),
    createdAt: toIso(row['created_at']),
    updatedAt: toIso(row['updated_at'])
  };
}

function mapCartLineRow(row: Record<string, unknown>): CartLineRecord {
  return {
    cartId: String(row['cart_id']),
    restaurantId: String(row['restaurant_id']),
    dishId: String(row['dish_id']),
    quantity: Number(row['quantity'])
  };
}

function mapPreviewRow(row: Record<string, unknown>): PreviewRecord {
  return {
    id: String(row['id']),
    owner: String(row['owner']),
    cartId: String(row['cart_id']),
    cartRev: Number(row['cart_rev']),
    profileRev: Number(row['profile_rev']),
    restaurantId: String(row['restaurant_id']),
    restaurantRev: Number(row['restaurant_rev']),
    policyRev: String(row['policy_rev']),
    origin: row['origin'] as PreviewRecord['origin'],
    conversationId: (row['conversation_id'] as string | null) ?? null,
    stage: row['stage'] as PreviewStage,
    issuedAt: toIso(row['issued_at']),
    expiresAt: toIso(row['expires_at']),
    subtotal: Number(row['subtotal']),
    fees: Number(row['fees']),
    total: Number(row['total']),
    etaMinutes: Number(row['eta_minutes']),
    snapshot: (row['snapshot'] as Record<string, unknown>) ?? {},
    challengeDigest: (row['challenge_digest'] as string | null) ?? null,
    challengeExpiresAt: toNullableIso(row['challenge_expires_at'])
  };
}

function mapApprovalRow(row: Record<string, unknown>): ApprovalRecord {
  return {
    previewId: String(row['preview_id']),
    questionId: (row['question_id'] as string | null) ?? null,
    step: row['step'] as QuestionStep,
    evidenceKind: row['evidence_kind'] as ApprovalRecord['evidenceKind'],
    evidenceRef: String(row['evidence_ref']),
    recordedAt: toIso(row['recorded_at'])
  };
}

function mapReceiptRow(row: Record<string, unknown>): ReceiptRecord {
  return {
    owner: String(row['owner']),
    origin: row['origin'] as ReceiptRecord['origin'],
    operation: String(row['operation']),
    requestKey: String(row['request_key']),
    payloadDigest: String(row['payload_digest']),
    resourceId: (row['resource_id'] as string | null) ?? null,
    outcomeCode: String(row['outcome_code']),
    safeResult: row['safe_result'],
    expiresAt: toIso(row['expires_at']),
    createdAt: toIso(row['created_at'])
  };
}

function mapPurchaseRow(row: Record<string, unknown>): PurchaseRecord {
  return {
    id: String(row['id']),
    owner: String(row['owner']),
    cartId: String(row['cart_id']),
    cartRev: Number(row['cart_rev']),
    previewId: String(row['preview_id']),
    restaurantId: String(row['restaurant_id']),
    restaurantName: String(row['restaurant_name']),
    addressSnapshot: (row['address_snapshot'] as Record<string, unknown>) ?? {},
    subtotal: Number(row['subtotal']),
    fees: Number(row['fees']),
    total: Number(row['total']),
    etaMinutes: Number(row['eta_minutes']),
    placedAt: toIso(row['placed_at']),
    state: row['state'] as OrderState,
    seq: Number(row['seq']),
    nextDueAt: toNullableIso(row['next_due_at'])
  };
}

function mapPurchaseLineRow(row: Record<string, unknown>): PurchaseLineRecord {
  return {
    purchaseId: String(row['purchase_id']),
    lineNo: Number(row['line_no']),
    sourceDishId: String(row['source_dish_id']),
    name: String(row['name']),
    quantity: Number(row['quantity']),
    unitPrice: Number(row['unit_price']),
    lineTotal: Number(row['line_total']),
    foodFacts: (row['food_facts'] as Record<string, unknown>) ?? {}
  };
}

function mapOrderEventRow(row: Record<string, unknown>): OrderEventRecord {
  return {
    purchaseId: String(row['purchase_id']),
    seq: Number(row['seq']),
    state: row['state'] as OrderState,
    occurredAt: toIso(row['occurred_at']),
    cause: row['cause'] as OrderEventRecord['cause']
  };
}

function mapConversationRow(row: Record<string, unknown>): ConversationRecord {
  return {
    id: String(row['id']),
    owner: String(row['owner']),
    rev: Number(row['rev']),
    currentTurnId: (row['current_turn_id'] as string | null) ?? null,
    currentQuestionId: (row['current_question_id'] as string | null) ?? null,
    pendingKind: (row['pending_kind'] as string | null) ?? null,
    pendingPreviewId: (row['pending_preview_id'] as string | null) ?? null,
    pendingCartId: (row['pending_cart_id'] as string | null) ?? null,
    expectedCartRev:
      row['expected_cart_rev'] !== null && row['expected_cart_rev'] !== undefined
        ? Number(row['expected_cart_rev'])
        : null,
    references: row['references'] ?? null,
    taskContext: row['task_context'] ?? null,
    expiresAt: toIso(row['expires_at']),
    createdAt: toIso(row['created_at']),
    updatedAt: toIso(row['updated_at'])
  };
}

function mapQuestionRow(row: Record<string, unknown>): QuestionRecord {
  return {
    id: String(row['id']),
    owner: String(row['owner']),
    conversationId: String(row['conversation_id']),
    previewId: String(row['preview_id']),
    step: row['step'] as QuestionStep,
    displayedAt: toNullableIso(row['displayed_at']),
    expiresAt: toIso(row['expires_at']),
    status: row['status'] as QuestionStatus,
    answerTurnId: (row['answer_turn_id'] as string | null) ?? null,
    createdAt: toIso(row['created_at'])
  };
}

function mapTurnRow(row: Record<string, unknown>): TurnRecord {
  return {
    id: String(row['id']),
    owner: String(row['owner']),
    conversationId: String(row['conversation_id']),
    ordinal: Number(row['ordinal']),
    clientTurnKey: String(row['client_turn_key']),
    submittedQuestionId: (row['submitted_question_id'] as string | null) ?? null,
    inputFingerprint: String(row['input_fingerprint']),
    attemptedPreviewId: (row['attempted_preview_id'] as string | null) ?? null,
    checkoutState: (row['checkout_state'] as TurnCheckoutState | null) ?? null,
    resultingOrderId: (row['resulting_order_id'] as string | null) ?? null,
    state: row['state'] as TurnState,
    inputText: (row['input_text'] as string | null) ?? null,
    displayResult: row['display_result'] ?? null,
    toolSummary: row['tool_summary'] ?? null,
    leaseUntil: toNullableIso(row['lease_until']),
    createdAt: toIso(row['created_at']),
    updatedAt: toIso(row['updated_at'])
  };
}

class PostgresTransactionContext implements TransactionContext {
  constructor(readonly client: PoolClient) {}

  async getAccountById(owner: string): Promise<AccountRecord | null> {
    const res = await this.client.query('SELECT * FROM account WHERE id = $1', [owner]);
    return res.rows[0] ? mapAccountRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async getAccountByIssuerSubject(issuer: string, subject: string): Promise<AccountRecord | null> {
    const res = await this.client.query(
      'SELECT * FROM account WHERE issuer = $1 AND subject = $2',
      [issuer, subject]
    );
    return res.rows[0] ? mapAccountRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async insertAccount(account: AccountRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO account (id, kind, issuer, subject, state, purge_after, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        account.id,
        account.kind,
        account.issuer,
        account.subject,
        account.state,
        account.purgeAfter,
        account.createdAt,
        account.updatedAt
      ]
    );
  }

  async getProfileByOwner(owner: string): Promise<ProfileRecord | null> {
    const res = await this.client.query('SELECT * FROM profile WHERE owner = $1', [owner]);
    return res.rows[0] ? mapProfileRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async upsertProfile(profile: ProfileRecord, expectedRev?: number): Promise<ProfileRecord> {
    const existing = await this.getProfileByOwner(profile.owner);
    if (existing) {
      if (expectedRev !== undefined && existing.rev !== expectedRev) {
        throw new DomainError('REQUEST_CONFLICT', 'Profile revision mismatch');
      }
      const nextRev = profile.rev > existing.rev ? profile.rev : existing.rev + 1;
      const res = await this.client.query(
        `UPDATE profile
         SET rev = $2, onboarded = $3, diet = $4, allergens = $5, city = $6,
             address_label = $7, lat = $8, lng = $9, location_kind = $10,
             default_budget = $11, updated_at = $12
         WHERE owner = $1
         RETURNING *`,
        [
          profile.owner,
          nextRev,
          profile.onboarded,
          profile.diet,
          profile.allergens,
          profile.city,
          profile.addressLabel,
          profile.lat,
          profile.lng,
          profile.locationKind,
          profile.defaultBudgetPaise,
          profile.updatedAt
        ]
      );
      return mapProfileRow(res.rows[0] as Record<string, unknown>);
    }

    if (expectedRev !== undefined) {
      throw new DomainError('REQUEST_CONFLICT', 'Profile does not exist for expected revision');
    }
    const res = await this.client.query(
      `INSERT INTO profile (
         owner, rev, onboarded, diet, allergens, city,
         address_label, lat, lng, location_kind, default_budget,
         created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *`,
      [
        profile.owner,
        profile.rev >= 1 ? profile.rev : 1,
        profile.onboarded,
        profile.diet,
        profile.allergens,
        profile.city,
        profile.addressLabel,
        profile.lat,
        profile.lng,
        profile.locationKind,
        profile.defaultBudgetPaise,
        profile.createdAt,
        profile.updatedAt
      ]
    );
    return mapProfileRow(res.rows[0] as Record<string, unknown>);
  }

  async getCredentialByDigest(digest: string): Promise<CredentialRecord | null> {
    const res = await this.client.query('SELECT * FROM credential WHERE digest = $1', [digest]);
    return res.rows[0] ? mapCredentialRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async getCredentialById(owner: string, credentialId: string): Promise<CredentialRecord | null> {
    const res = await this.client.query(
      'SELECT * FROM credential WHERE id = $1 AND owner = $2',
      [credentialId, owner]
    );
    return res.rows[0] ? mapCredentialRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async insertCredential(credential: CredentialRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO credential (
         id, owner, digest, audience, client_kind,
         parent_session_id, eval_conversation_id, csrf_token,
         expires_at, revoked_at, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        credential.id,
        credential.owner,
        credential.digest,
        credential.audience,
        credential.clientKind,
        credential.parentSessionId,
        credential.evalConversationId,
        credential.csrfToken,
        credential.expiresAt,
        credential.revokedAt,
        credential.createdAt
      ]
    );
  }

  async revokeCredentialById(
    owner: string,
    credentialId: string,
    revokedAt: string
  ): Promise<boolean> {
    const res = await this.client.query(
      `UPDATE credential
       SET revoked_at = COALESCE(revoked_at, $3)
       WHERE id = $1 AND owner = $2`,
      [credentialId, owner, revokedAt]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async revokeSessionChildren(
    owner: string,
    parentSessionId: string,
    revokedAt: string
  ): Promise<void> {
    await this.client.query(
      `UPDATE credential
       SET revoked_at = $3
       WHERE owner = $1 AND parent_session_id = $2 AND revoked_at IS NULL`,
      [owner, parentSessionId, revokedAt]
    );
  }

  async getCityMean(city: City): Promise<{ lat: number; lng: number } | null> {
    const res = await this.client.query(
      `SELECT AVG(lat)::double precision AS lat, AVG(lng)::double precision AS lng
       FROM restaurant
       WHERE active = TRUE AND city = $1`,
      [city]
    );
    const row = res.rows[0] as Record<string, unknown> | undefined;
    if (!row || row['lat'] === null || row['lng'] === null) {
      return null;
    }
    return { lat: Number(row['lat']), lng: Number(row['lng']) };
  }

  async listRestaurantsByCity(
    city: City,
    options?: { openOnly?: boolean }
  ): Promise<RestaurantRecord[]> {
    const sql = options?.openOnly
      ? 'SELECT * FROM restaurant WHERE active = TRUE AND city = $1 AND is_open = TRUE ORDER BY id ASC'
      : 'SELECT * FROM restaurant WHERE active = TRUE AND city = $1 ORDER BY id ASC';
    const res = await this.client.query(sql, [city]);
    return res.rows.map((r) => mapRestaurantRow(r as Record<string, unknown>));
  }

  async getRestaurantById(restaurantId: string): Promise<RestaurantRecord | null> {
    const res = await this.client.query('SELECT * FROM restaurant WHERE id = $1', [restaurantId]);
    return res.rows[0] ? mapRestaurantRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async listDishesByRestaurant(restaurantId: string): Promise<DishRecord[]> {
    const res = await this.client.query(
      'SELECT * FROM dish WHERE active = TRUE AND restaurant_id = $1 ORDER BY id ASC',
      [restaurantId]
    );
    return res.rows.map((d) => mapDishRow(d as Record<string, unknown>));
  }

  async getDishById(dishId: string): Promise<DishRecord | null> {
    const res = await this.client.query('SELECT * FROM dish WHERE id = $1', [dishId]);
    return res.rows[0] ? mapDishRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async getActiveCartByOwner(owner: string): Promise<CartRecord | null> {
    const res = await this.client.query(
      "SELECT * FROM cart WHERE owner = $1 AND state = 'ACTIVE'",
      [owner]
    );
    return res.rows[0] ? mapCartRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async getCartById(owner: string, cartId: string): Promise<CartRecord | null> {
    const res = await this.client.query('SELECT * FROM cart WHERE owner = $1 AND id = $2', [
      owner,
      cartId
    ]);
    return res.rows[0] ? mapCartRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async insertCart(cart: CartRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO cart (
         id, owner, state, rev, restaurant_id, constraints,
         validation_state, checked_profile_rev, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)`,
      [
        cart.id,
        cart.owner,
        cart.state,
        cart.rev,
        cart.restaurantId,
        JSON.stringify(cart.constraints),
        cart.validationState,
        cart.checkedProfileRev,
        cart.createdAt,
        cart.updatedAt
      ]
    );
  }

  async updateCart(cart: CartRecord): Promise<void> {
    const res = await this.client.query(
      `UPDATE cart
       SET state = $3, rev = $4, restaurant_id = $5, constraints = $6::jsonb,
           validation_state = $7, checked_profile_rev = $8, updated_at = $9
       WHERE owner = $1 AND id = $2`,
      [
        cart.owner,
        cart.id,
        cart.state,
        cart.rev,
        cart.restaurantId,
        JSON.stringify(cart.constraints),
        cart.validationState,
        cart.checkedProfileRev,
        cart.updatedAt
      ]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new DomainError('NOT_FOUND', `Cart ${cart.id} not found`);
    }
  }

  async listCartLines(cartId: string): Promise<CartLineRecord[]> {
    const res = await this.client.query(
      'SELECT * FROM cart_line WHERE cart_id = $1 ORDER BY dish_id ASC',
      [cartId]
    );
    return res.rows.map((r) => mapCartLineRow(r as Record<string, unknown>));
  }

  async clearCartLines(cartId: string): Promise<void> {
    await this.client.query('DELETE FROM cart_line WHERE cart_id = $1', [cartId]);
  }

  async insertCartLines(lines: CartLineRecord[]): Promise<void> {
    for (const line of lines) {
      await this.client.query(
        `INSERT INTO cart_line (cart_id, restaurant_id, dish_id, quantity)
         VALUES ($1, $2, $3, $4)`,
        [line.cartId, line.restaurantId, line.dishId, line.quantity]
      );
    }
  }

  async getPreviewById(owner: string, previewId: string): Promise<PreviewRecord | null> {
    const res = await this.client.query('SELECT * FROM preview WHERE owner = $1 AND id = $2', [
      owner,
      previewId
    ]);
    return res.rows[0] ? mapPreviewRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async listPreviewsByCart(
    owner: string,
    cartId: string,
    cartRev?: number
  ): Promise<PreviewRecord[]> {
    const res =
      cartRev !== undefined
        ? await this.client.query(
            'SELECT * FROM preview WHERE owner = $1 AND cart_id = $2 AND cart_rev = $3 ORDER BY id ASC',
            [owner, cartId, cartRev]
          )
        : await this.client.query(
            'SELECT * FROM preview WHERE owner = $1 AND cart_id = $2 ORDER BY id ASC',
            [owner, cartId]
          );
    return res.rows.map((r) => mapPreviewRow(r as Record<string, unknown>));
  }

  async insertPreview(preview: PreviewRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO preview (
         id, owner, cart_id, cart_rev, profile_rev, restaurant_id, restaurant_rev,
         policy_rev, origin, conversation_id, stage, issued_at, expires_at,
         subtotal, fees, total, eta_minutes, snapshot, challenge_digest, challenge_expires_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20)`,
      [
        preview.id,
        preview.owner,
        preview.cartId,
        preview.cartRev,
        preview.profileRev,
        preview.restaurantId,
        preview.restaurantRev,
        preview.policyRev,
        preview.origin,
        preview.conversationId,
        preview.stage,
        preview.issuedAt,
        preview.expiresAt,
        preview.subtotal,
        preview.fees,
        preview.total,
        preview.etaMinutes,
        JSON.stringify(preview.snapshot),
        preview.challengeDigest,
        preview.challengeExpiresAt
      ]
    );
  }

  async updatePreview(preview: PreviewRecord): Promise<void> {
    const res = await this.client.query(
      `UPDATE preview
       SET stage = $3, challenge_digest = $4, challenge_expires_at = $5
       WHERE owner = $1 AND id = $2`,
      [
        preview.owner,
        preview.id,
        preview.stage,
        preview.challengeDigest,
        preview.challengeExpiresAt
      ]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new DomainError('NOT_FOUND', `Preview ${preview.id} not found`);
    }
  }

  async listApprovalsByPreview(previewId: string): Promise<ApprovalRecord[]> {
    const res = await this.client.query(
      'SELECT * FROM approval WHERE preview_id = $1 ORDER BY step ASC',
      [previewId]
    );
    return res.rows.map((r) => mapApprovalRow(r as Record<string, unknown>));
  }

  async insertApproval(approval: ApprovalRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO approval (preview_id, question_id, step, evidence_kind, evidence_ref, recorded_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        approval.previewId,
        approval.questionId,
        approval.step,
        approval.evidenceKind,
        approval.evidenceRef,
        approval.recordedAt
      ]
    );
  }

  async getReceipt(
    owner: string,
    operation: string,
    requestKey: string
  ): Promise<ReceiptRecord | null> {
    const res = await this.client.query(
      'SELECT * FROM receipt WHERE owner = $1 AND operation = $2 AND request_key = $3',
      [owner, operation, requestKey]
    );
    return res.rows[0] ? mapReceiptRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async upsertReceipt(receipt: ReceiptRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO receipt (
         owner, origin, operation, request_key, payload_digest,
         resource_id, outcome_code, safe_result, expires_at, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
       ON CONFLICT (owner, operation, request_key) DO UPDATE
       SET origin = EXCLUDED.origin,
           payload_digest = EXCLUDED.payload_digest,
           resource_id = EXCLUDED.resource_id,
           outcome_code = EXCLUDED.outcome_code,
           safe_result = EXCLUDED.safe_result,
           expires_at = EXCLUDED.expires_at,
           created_at = EXCLUDED.created_at
       WHERE receipt.expires_at <= EXCLUDED.created_at`,
      [
        receipt.owner,
        receipt.origin,
        receipt.operation,
        receipt.requestKey,
        receipt.payloadDigest,
        receipt.resourceId,
        receipt.outcomeCode,
        JSON.stringify(receipt.safeResult),
        receipt.expiresAt,
        receipt.createdAt
      ]
    );
  }

  async getPurchaseById(owner: string, purchaseId: string): Promise<PurchaseRecord | null> {
    const res = await this.client.query('SELECT * FROM purchase WHERE owner = $1 AND id = $2', [
      owner,
      purchaseId
    ]);
    return res.rows[0] ? mapPurchaseRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async getPurchaseByIdInternal(purchaseId: string): Promise<PurchaseRecord | null> {
    const res = await this.client.query('SELECT * FROM purchase WHERE id = $1', [purchaseId]);
    return res.rows[0] ? mapPurchaseRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async getPurchaseByPreviewId(owner: string, previewId: string): Promise<PurchaseRecord | null> {
    const res = await this.client.query(
      'SELECT * FROM purchase WHERE owner = $1 AND preview_id = $2',
      [owner, previewId]
    );
    return res.rows[0] ? mapPurchaseRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async getPurchaseByCartId(owner: string, cartId: string): Promise<PurchaseRecord | null> {
    const res = await this.client.query(
      'SELECT * FROM purchase WHERE owner = $1 AND cart_id = $2',
      [owner, cartId]
    );
    return res.rows[0] ? mapPurchaseRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async insertPurchase(purchase: PurchaseRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO purchase (
         id, owner, cart_id, cart_rev, preview_id, restaurant_id, restaurant_name,
         address_snapshot, subtotal, fees, total, eta_minutes, placed_at,
         state, seq, next_due_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        purchase.id,
        purchase.owner,
        purchase.cartId,
        purchase.cartRev,
        purchase.previewId,
        purchase.restaurantId,
        purchase.restaurantName,
        JSON.stringify(purchase.addressSnapshot),
        purchase.subtotal,
        purchase.fees,
        purchase.total,
        purchase.etaMinutes,
        purchase.placedAt,
        purchase.state,
        purchase.seq,
        purchase.nextDueAt
      ]
    );
  }

  async updatePurchase(purchase: PurchaseRecord): Promise<void> {
    const res = await this.client.query(
      `UPDATE purchase
       SET state = $3, seq = $4, next_due_at = $5
       WHERE owner = $1 AND id = $2`,
      [purchase.owner, purchase.id, purchase.state, purchase.seq, purchase.nextDueAt]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new DomainError('NOT_FOUND', `Purchase ${purchase.id} not found`);
    }
  }

  async listPurchaseLines(purchaseId: string): Promise<PurchaseLineRecord[]> {
    const res = await this.client.query(
      'SELECT * FROM purchase_line WHERE purchase_id = $1 ORDER BY line_no ASC',
      [purchaseId]
    );
    return res.rows.map((r) => mapPurchaseLineRow(r as Record<string, unknown>));
  }

  async insertPurchaseLines(lines: PurchaseLineRecord[]): Promise<void> {
    for (const line of lines) {
      await this.client.query(
        `INSERT INTO purchase_line (
           purchase_id, line_no, source_dish_id, name,
           quantity, unit_price, line_total, food_facts
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [
          line.purchaseId,
          line.lineNo,
          line.sourceDishId,
          line.name,
          line.quantity,
          line.unitPrice,
          line.lineTotal,
          JSON.stringify(line.foodFacts)
        ]
      );
    }
  }

  async listOrderEvents(purchaseId: string, afterSeq?: number): Promise<OrderEventRecord[]> {
    const res =
      afterSeq !== undefined
        ? await this.client.query(
            'SELECT * FROM order_event WHERE purchase_id = $1 AND seq > $2 ORDER BY seq ASC',
            [purchaseId, afterSeq]
          )
        : await this.client.query(
            'SELECT * FROM order_event WHERE purchase_id = $1 ORDER BY seq ASC',
            [purchaseId]
          );
    return res.rows.map((r) => mapOrderEventRow(r as Record<string, unknown>));
  }

  async insertOrderEvent(event: OrderEventRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO order_event (purchase_id, seq, state, occurred_at, cause)
       VALUES ($1, $2, $3, $4, $5)`,
      [event.purchaseId, event.seq, event.state, event.occurredAt, event.cause]
    );
  }

  async listDuePurchaseIds(
    nowIso: string,
    limit: number
  ): Promise<Array<{ id: string; owner: string; seq: number; nextDueAt: string }>> {
    const res = await this.client.query(
      `SELECT id, owner, seq, next_due_at
       FROM purchase
       WHERE state NOT IN ('DELIVERED', 'CANCELLED')
         AND next_due_at IS NOT NULL
         AND next_due_at <= $1
       ORDER BY next_due_at ASC, id ASC
       LIMIT $2`,
      [nowIso, limit]
    );
    return res.rows.map((r) => {
      const row = r as Record<string, unknown>;
      return {
        id: String(row['id']),
        owner: String(row['owner']),
        seq: Number(row['seq']),
        nextDueAt: toIso(row['next_due_at'])
      };
    });
  }

  async getConversationById(
    owner: string,
    conversationId: string
  ): Promise<ConversationRecord | null> {
    const res = await this.client.query(
      'SELECT * FROM conversation WHERE owner = $1 AND id = $2',
      [owner, conversationId]
    );
    return res.rows[0] ? mapConversationRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async insertConversation(conversation: ConversationRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO conversation (
         id, owner, rev, current_turn_id, current_question_id,
         pending_kind, pending_preview_id, pending_cart_id, expected_cart_rev,
         "references", task_context, expires_at, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14)`,
      [
        conversation.id,
        conversation.owner,
        conversation.rev,
        conversation.currentTurnId,
        conversation.currentQuestionId,
        conversation.pendingKind,
        conversation.pendingPreviewId,
        conversation.pendingCartId,
        conversation.expectedCartRev,
        conversation.references !== null ? JSON.stringify(conversation.references) : null,
        conversation.taskContext !== null ? JSON.stringify(conversation.taskContext) : null,
        conversation.expiresAt,
        conversation.createdAt,
        conversation.updatedAt
      ]
    );
  }

  async updateConversation(conversation: ConversationRecord): Promise<void> {
    const res = await this.client.query(
      `UPDATE conversation
       SET rev = $3, current_turn_id = $4, current_question_id = $5,
           pending_kind = $6, pending_preview_id = $7, pending_cart_id = $8,
           expected_cart_rev = $9, "references" = $10::jsonb, task_context = $11::jsonb,
           expires_at = $12, updated_at = $13
       WHERE owner = $1 AND id = $2`,
      [
        conversation.owner,
        conversation.id,
        conversation.rev,
        conversation.currentTurnId,
        conversation.currentQuestionId,
        conversation.pendingKind,
        conversation.pendingPreviewId,
        conversation.pendingCartId,
        conversation.expectedCartRev,
        conversation.references !== null ? JSON.stringify(conversation.references) : null,
        conversation.taskContext !== null ? JSON.stringify(conversation.taskContext) : null,
        conversation.expiresAt,
        conversation.updatedAt
      ]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new DomainError('NOT_FOUND', `Conversation ${conversation.id} not found`);
    }
  }

  async getQuestionById(owner: string, questionId: string): Promise<QuestionRecord | null> {
    const res = await this.client.query('SELECT * FROM question WHERE owner = $1 AND id = $2', [
      owner,
      questionId
    ]);
    return res.rows[0] ? mapQuestionRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async getActiveQuestionByConversation(
    owner: string,
    conversationId: string
  ): Promise<QuestionRecord | null> {
    const res = await this.client.query(
      `SELECT * FROM question
       WHERE owner = $1 AND conversation_id = $2 AND status IN ('PENDING', 'DISPLAYED')
       LIMIT 1`,
      [owner, conversationId]
    );
    return res.rows[0] ? mapQuestionRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async insertQuestion(question: QuestionRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO question (
         id, owner, conversation_id, preview_id, step,
         displayed_at, expires_at, status, answer_turn_id, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        question.id,
        question.owner,
        question.conversationId,
        question.previewId,
        question.step,
        question.displayedAt,
        question.expiresAt,
        question.status,
        question.answerTurnId,
        question.createdAt
      ]
    );
  }

  async updateQuestion(question: QuestionRecord): Promise<void> {
    const res = await this.client.query(
      `UPDATE question
       SET displayed_at = $3, status = $4, answer_turn_id = $5
       WHERE owner = $1 AND id = $2`,
      [question.owner, question.id, question.displayedAt, question.status, question.answerTurnId]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new DomainError('NOT_FOUND', `Question ${question.id} not found`);
    }
  }

  async getTurnById(owner: string, turnId: string): Promise<TurnRecord | null> {
    const res = await this.client.query('SELECT * FROM turn WHERE owner = $1 AND id = $2', [
      owner,
      turnId
    ]);
    return res.rows[0] ? mapTurnRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async getTurnByClientKey(
    conversationId: string,
    clientTurnKey: string
  ): Promise<TurnRecord | null> {
    const res = await this.client.query(
      'SELECT * FROM turn WHERE conversation_id = $1 AND client_turn_key = $2',
      [conversationId, clientTurnKey]
    );
    return res.rows[0] ? mapTurnRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async listTurnsByConversation(owner: string, conversationId: string): Promise<TurnRecord[]> {
    const res = await this.client.query(
      'SELECT * FROM turn WHERE owner = $1 AND conversation_id = $2 ORDER BY ordinal ASC',
      [owner, conversationId]
    );
    return res.rows.map((r) => mapTurnRow(r as Record<string, unknown>));
  }

  async insertTurn(turn: TurnRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO turn (
         id, owner, conversation_id, ordinal, client_turn_key, submitted_question_id,
         input_fingerprint, attempted_preview_id, checkout_state, resulting_order_id,
         state, input_text, display_result, tool_summary, lease_until, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15,$16,$17)`,
      [
        turn.id,
        turn.owner,
        turn.conversationId,
        turn.ordinal,
        turn.clientTurnKey,
        turn.submittedQuestionId,
        turn.inputFingerprint,
        turn.attemptedPreviewId,
        turn.checkoutState,
        turn.resultingOrderId,
        turn.state,
        turn.inputText,
        turn.displayResult !== null ? JSON.stringify(turn.displayResult) : null,
        turn.toolSummary !== null ? JSON.stringify(turn.toolSummary) : null,
        turn.leaseUntil,
        turn.createdAt,
        turn.updatedAt
      ]
    );
  }

  async updateTurn(turn: TurnRecord): Promise<void> {
    const res = await this.client.query(
      `UPDATE turn
       SET attempted_preview_id = $3, checkout_state = $4, resulting_order_id = $5,
           state = $6, display_result = $7::jsonb, tool_summary = $8::jsonb,
           lease_until = $9, updated_at = $10
       WHERE owner = $1 AND id = $2`,
      [
        turn.owner,
        turn.id,
        turn.attemptedPreviewId,
        turn.checkoutState,
        turn.resultingOrderId,
        turn.state,
        turn.displayResult !== null ? JSON.stringify(turn.displayResult) : null,
        turn.toolSummary !== null ? JSON.stringify(turn.toolSummary) : null,
        turn.leaseUntil,
        turn.updatedAt
      ]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new DomainError('NOT_FOUND', `Turn ${turn.id} not found`);
    }
  }
}

function isRetryablePgError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = String((err as { code?: unknown }).code);
    return code === '40P01' || code === '40001';
  }
  return false;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface PostgresDatabaseOptions {
  connectionString: string;
  poolMax?: number;
  config?: AppConfig;
}

export class PostgresDatabaseStore implements DbStoreContract {
  readonly pool: pg.Pool;
  private lastRetentionNowIso: string | null = null;

  constructor(options: PostgresDatabaseOptions) {
    const max = options.poolMax ?? options.config?.DB_POOL_MAX ?? 5;
    this.pool = new Pool({
      connectionString: options.connectionString,
      max
    });
  }

  async withTransaction<T>(
    lockKeys: string[],
    fn: (tx: TransactionContext) => Promise<T>
  ): Promise<T> {
    const sortedKeys = [...new Set(lockKeys)].sort();
    const maxRetries = 2;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const client = await this.pool.connect();
      let committed = false;
      try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await client.query("SET LOCAL lock_timeout = '2000ms'");
        for (const key of sortedKeys) {
          await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [
            lockKeyToInt64String(key)
          ]);
        }
        const tx = new PostgresTransactionContext(client);
        const result = await fn(tx);
        await client.query('COMMIT');
        committed = true;
        return result;
      } catch (err) {
        if (!committed) {
          try {
            await client.query('ROLLBACK');
          } catch {
            // Ignore rollback error
          }
        }
        if (isRetryablePgError(err) && attempt < maxRetries) {
          await sleepMs(10 + Math.random() * 40);
          continue;
        }
        if (
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code?: unknown }).code === '55P03'
        ) {
          throw new DomainError('TEMPORARY_FAILURE', 'Database lock timeout', {
            retryable: true,
            cause: err
          });
        }
        throw err;
      } finally {
        client.release();
      }
    }

    throw new DomainError('TEMPORARY_FAILURE', 'Exhausted transaction retries');
  }

  async read<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
      const tx = new PostgresTransactionContext(client);
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async applyMigrations(migrationsDir: string): Promise<{ appliedFiles: string[] }> {
    const files = loadMigrationFiles(migrationsDir);
    return this.withTransaction(['migrations:apply'], async (tx) => {
      const client = (tx as PostgresTransactionContext).client;
      await client.query(
        `CREATE TABLE IF NOT EXISTS _schema_migrations (
           filename TEXT PRIMARY KEY,
           applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
         )`
      );
      const appliedRes = await client.query('SELECT filename FROM _schema_migrations');
      const alreadyApplied = new Set(
        appliedRes.rows.map((r) => String((r as Record<string, unknown>)['filename']))
      );

      const appliedFiles: string[] = [];
      for (const file of files) {
        if (!alreadyApplied.has(file.filename)) {
          await client.query(file.sql);
          await client.query('INSERT INTO _schema_migrations (filename) VALUES ($1)', [
            file.filename
          ]);
          appliedFiles.push(file.filename);
        }
      }
      return { appliedFiles };
    });
  }

  async seedCatalogue(input: {
    sourceRevision: string;
    restaurants: RawSeedRestaurant[];
    dishes: RawSeedDish[];
  }): Promise<SeedCatalogueResult> {
    const batch = validateAndNormalizeSeed(input);
    const nowIso = new Date().toISOString();

    return this.withTransaction(['catalogue:seed'], async (tx) => {
      const client = (tx as PostgresTransactionContext).client;
      const importRes = await client.query(
        'SELECT fingerprints FROM catalogue_import WHERE source_revision = $1',
        [batch.sourceRevision]
      );
      if (importRes.rows[0]) {
        const fp = (importRes.rows[0] as Record<string, unknown>)['fingerprints'] as
          | Record<string, string>
          | undefined;
        if (fp?.['combined'] === batch.combinedFingerprint) {
          return {
            sourceRevision: batch.sourceRevision,
            restaurantsUpserted: batch.restaurants.length,
            dishesUpserted: batch.dishes.length,
            zeroSpiceDishes: batch.zeroSpiceCount,
            revisionsIncremented: 0,
            importApplied: false
          };
        }
      }

      const existingRestRes = await client.query(
        'SELECT * FROM restaurant ORDER BY id ASC FOR UPDATE'
      );
      const existingRests = new Map<string, RestaurantRecord>();
      for (const row of existingRestRes.rows) {
        const mapped = mapRestaurantRow(row as Record<string, unknown>);
        existingRests.set(mapped.id, mapped);
      }

      const existingDishRes = await client.query('SELECT * FROM dish ORDER BY id ASC FOR UPDATE');
      const existingDishes = new Map<string, DishRecord>();
      for (const row of existingDishRes.rows) {
        const mapped = mapDishRow(row as Record<string, unknown>);
        existingDishes.set(mapped.id, mapped);
      }

      let revisionsIncremented = 0;
      const incomingRestIds = new Set<string>();
      const newRestaurants: typeof batch.restaurants = [];
      for (const r of batch.restaurants) {
        incomingRestIds.add(r.id);
        const existing = existingRests.get(r.id);
        if (!existing) {
          newRestaurants.push(r);
        } else if (!restaurantFactsEqual(existing, r)) {
          revisionsIncremented += 1;
          await client.query(
            `UPDATE restaurant
             SET name=$2, city=$3, cuisine=$4, description=$5, lat=$6, lng=$7,
                 rating=$8, open_hours=$9, is_open=$10, price_band=$11, active=$12, rev=$13
             WHERE id=$1`,
            [
              r.id,
              r.name,
              r.city,
              r.cuisine,
              r.description,
              r.lat,
              r.lng,
              r.rating,
              r.openHours,
              r.isOpen,
              r.priceBand,
              r.active,
              existing.rev + 1
            ]
          );
        }
      }

      for (let i = 0; i < newRestaurants.length; i += 250) {
        const chunk = newRestaurants.slice(i, i + 250);
        const values: unknown[] = [];
        const placeholders: string[] = [];
        chunk.forEach((r, idx) => {
          const base = idx * 13;
          placeholders.push(
            `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12},$${base + 13})`
          );
          values.push(
            r.id,
            r.name,
            r.city,
            r.cuisine,
            r.description,
            r.lat,
            r.lng,
            r.rating,
            r.openHours,
            r.isOpen,
            r.priceBand,
            r.active,
            1
          );
        });
        await client.query(
          `INSERT INTO restaurant (
             id, name, city, cuisine, description, lat, lng,
             rating, open_hours, is_open, price_band, active, rev
           ) VALUES ${placeholders.join(',')}`,
          values
        );
      }

      for (const existing of existingRests.values()) {
        if (!incomingRestIds.has(existing.id) && existing.active) {
          revisionsIncremented += 1;
          await client.query('UPDATE restaurant SET active = FALSE, rev = $2 WHERE id = $1', [
            existing.id,
            existing.rev + 1
          ]);
        }
      }

      const incomingDishIds = new Set<string>();
      const newDishes: typeof batch.dishes = [];
      for (const d of batch.dishes) {
        incomingDishIds.add(d.id);
        const existing = existingDishes.get(d.id);
        if (!existing) {
          newDishes.push(d);
        } else if (!dishFactsEqual(existing, d)) {
          revisionsIncremented += 1;
          await client.query(
            `UPDATE dish
             SET restaurant_id=$2, name=$3, veg_type=$4, jain_friendly=$5, spice_level=$6,
                 allergens=$7, unit_price=$8, prep_minutes=$9, rating=$10, active=$11, rev=$12
             WHERE id=$1`,
            [
              d.id,
              d.restaurantId,
              d.name,
              d.vegType,
              d.jainFriendly,
              d.spiceLevel,
              d.allergens,
              d.unitPricePaise,
              d.prepMinutes,
              d.rating,
              d.active,
              existing.rev + 1
            ]
          );
        }
      }

      for (let i = 0; i < newDishes.length; i += 250) {
        const chunk = newDishes.slice(i, i + 250);
        const values: unknown[] = [];
        const placeholders: string[] = [];
        chunk.forEach((d, idx) => {
          const base = idx * 12;
          placeholders.push(
            `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12})`
          );
          values.push(
            d.id,
            d.restaurantId,
            d.name,
            d.vegType,
            d.jainFriendly,
            d.spiceLevel,
            d.allergens,
            d.unitPricePaise,
            d.prepMinutes,
            d.rating,
            d.active,
            1
          );
        });
        await client.query(
          `INSERT INTO dish (
             id, restaurant_id, name, veg_type, jain_friendly, spice_level,
             allergens, unit_price, prep_minutes, rating, active, rev
           ) VALUES ${placeholders.join(',')}`,
          values
        );
      }

      for (const existing of existingDishes.values()) {
        if (!incomingDishIds.has(existing.id) && existing.active) {
          revisionsIncremented += 1;
          await client.query('UPDATE dish SET active = FALSE, rev = $2 WHERE id = $1', [
            existing.id,
            existing.rev + 1
          ]);
        }
      }

      await client.query(
        `INSERT INTO catalogue_import (id, source_revision, fingerprints, counts, applied_at)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)
         ON CONFLICT (source_revision) DO UPDATE
         SET fingerprints = EXCLUDED.fingerprints,
             counts = EXCLUDED.counts,
             applied_at = EXCLUDED.applied_at`,
        [
          `import_${batch.sourceRevision}`,
          batch.sourceRevision,
          JSON.stringify({
            restaurants: batch.restaurantsFingerprint,
            dishes: batch.dishesFingerprint,
            combined: batch.combinedFingerprint
          }),
          JSON.stringify({
            restaurants: batch.restaurants.length,
            dishes: batch.dishes.length,
            zeroSpiceDishes: batch.zeroSpiceCount
          }),
          nowIso
        ]
      );

      return {
        sourceRevision: batch.sourceRevision,
        restaurantsUpserted: batch.restaurants.length,
        dishesUpserted: batch.dishes.length,
        zeroSpiceDishes: batch.zeroSpiceCount,
        revisionsIncremented,
        importApplied: true
      };
    });
  }

  async countCatalogueRows(): Promise<CatalogueCountsReport> {
    return this.read(async (tx) => {
      const client = (tx as PostgresTransactionContext).client;
      const restRes = await client.query(
        'SELECT id FROM restaurant WHERE active = TRUE ORDER BY id ASC'
      );
      const dishRes = await client.query(
        'SELECT id, restaurant_id, spice_level, allergens, unit_price FROM dish WHERE active = TRUE ORDER BY id ASC'
      );
      const countsByRest = new Map<string, number>();
      const restaurantIds = restRes.rows.map((r) => String((r as Record<string, unknown>)['id']));
      for (const rid of restaurantIds) {
        countsByRest.set(rid, 0);
      }

      const dishIds: string[] = [];
      const dishPaiseById: Record<string, number> = {};
      const preservedZeroSpiceIds: string[] = [];
      let emptyAllergenDishes = 0;

      for (const row of dishRes.rows as Array<Record<string, unknown>>) {
        const id = String(row['id']);
        const rid = String(row['restaurant_id']);
        const spice = Number(row['spice_level']);
        const allergens = Array.isArray(row['allergens']) ? (row['allergens'] as string[]) : [];
        const unitPrice = Number(row['unit_price']);

        dishIds.push(id);
        dishPaiseById[id] = unitPrice;
        countsByRest.set(rid, (countsByRest.get(rid) ?? 0) + 1);
        if (spice === 0) {
          preservedZeroSpiceIds.push(id);
        }
        if (allergens.length === 0) {
          emptyAllergenDishes += 1;
        }
      }

      const counts = [...countsByRest.values()];
      return {
        restaurants: restaurantIds.length,
        dishes: dishIds.length,
        zeroSpiceDishes: preservedZeroSpiceIds.length,
        minDishesPerRestaurant: counts.length > 0 ? Math.min(...counts) : 0,
        maxDishesPerRestaurant: counts.length > 0 ? Math.max(...counts) : 0,
        restaurantIds,
        dishIds,
        dishPaiseById,
        emptyAllergenDishes,
        preservedZeroSpiceIds
      };
    });
  }

  async createSimulatedEvalProfile(input: {
    owner: string;
    city: City;
    diet: Diet;
    allergens: CanonicalAllergen[];
    budgetPaise: number;
  }): Promise<SimulatedProfileDestination> {
    const nowIso = new Date().toISOString();
    return this.withTransaction([`owner:${input.owner}`], async (tx) => {
      const mean = await tx.getCityMean(input.city);
      if (!mean) {
        throw new DomainError('INVALID_INPUT', `No restaurants seeded for city ${input.city}`);
      }

      await tx.insertAccount({
        id: input.owner,
        kind: 'EVAL',
        issuer: null,
        subject: null,
        state: 'ACTIVE',
        purgeAfter: null,
        createdAt: nowIso,
        updatedAt: nowIso
      });

      const profile = await tx.upsertProfile({
        owner: input.owner,
        rev: 1,
        onboarded: true,
        diet: input.diet,
        allergens: [...new Set(input.allergens)].sort() as CanonicalAllergen[],
        city: input.city,
        addressLabel: `${input.city} (simulated)`,
        lat: mean.lat,
        lng: mean.lng,
        locationKind: 'SIMULATED',
        defaultBudgetPaise: input.budgetPaise,
        createdAt: nowIso,
        updatedAt: nowIso
      });

      return {
        owner: profile.owner,
        city: profile.city!,
        lat: profile.lat!,
        lng: profile.lng!,
        locationKind: profile.locationKind,
        profileRev: profile.rev
      };
    });
  }

  async getProfileDestination(owner: string): Promise<SimulatedProfileDestination> {
    return this.read(async (tx) => {
      const profile = await tx.getProfileByOwner(owner);
      if (!profile || !profile.city || profile.lat === null || profile.lng === null) {
        throw new DomainError('NOT_FOUND', `Profile destination not found for ${owner}`);
      }
      return {
        owner: profile.owner,
        city: profile.city,
        lat: profile.lat,
        lng: profile.lng,
        locationKind: profile.locationKind,
        profileRev: profile.rev
      };
    });
  }

  async runRetentionCleanup(nowIso: string): Promise<{
    scrub: ScrubReport;
    purge: PurgeReport;
  }> {
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(nowMs)) {
      throw new DomainError('INVALID_INPUT', `Invalid retention timestamp: ${nowIso}`);
    }
    this.lastRetentionNowIso = nowIso;
    const cutoff24h = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    const cutoff7d = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
    const cutoff30d = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();

    const scrub: ScrubReport = {
      conversationsScrubbed: 0,
      reconciliationRefsRetained: 0,
      turnsDeleted: 0
    };
    const purge: PurgeReport = {
      evalAccountsPurged: 0,
      memberOrdersPurged: 0,
      memberAccountsPurged: 0,
      liveOrderGroupsDeferred: 0
    };

    const convRows = await this.pool.query(
      `SELECT id, owner FROM conversation
       WHERE expires_at <= $1 OR updated_at <= $2
       ORDER BY id ASC`,
      [nowIso, cutoff24h]
    );

    for (const row of convRows.rows as Array<Record<string, unknown>>) {
      const convId = String(row['id']);
      const owner = String(row['owner']);
      await this.withTransaction([`owner:${owner}`, `conv:${convId}`], async (tx) => {
        const client = (tx as PostgresTransactionContext).client;
        const retainedRes = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM turn
           WHERE conversation_id = $1
             AND checkout_state IN ('PENDING', 'AWAITING_NEXT', 'UNKNOWN')`,
          [convId]
        );
        scrub.reconciliationRefsRetained += Number(
          (retainedRes.rows[0] as Record<string, unknown>)['cnt'] ?? 0
        );

        const convClearRes = await client.query(
          `UPDATE conversation
           SET current_turn_id = NULL, current_question_id = NULL, pending_kind = NULL,
               pending_preview_id = NULL, pending_cart_id = NULL, expected_cart_rev = NULL,
               "references" = NULL, task_context = NULL,
               expires_at = LEAST(expires_at, $2::timestamptz)
           WHERE id = $1
             AND (
               current_turn_id IS NOT NULL OR current_question_id IS NOT NULL OR
               pending_kind IS NOT NULL OR pending_preview_id IS NOT NULL OR
               pending_cart_id IS NOT NULL OR expected_cart_rev IS NOT NULL OR
               "references" IS NOT NULL OR task_context IS NOT NULL
             )`,
          [convId, nowIso]
        );
        await client.query(
          `UPDATE conversation
           SET expires_at = LEAST(expires_at, $2::timestamptz)
           WHERE id = $1`,
          [convId, nowIso]
        );

        const delRes = await client.query(
          `DELETE FROM turn t
           WHERE t.conversation_id = $1
             AND (t.checkout_state IS NULL OR t.checkout_state = 'RESOLVED')
             AND NOT EXISTS (SELECT 1 FROM question q WHERE q.answer_turn_id = t.id)
             AND NOT EXISTS (
               SELECT 1 FROM approval a
               WHERE a.evidence_kind = 'USER_TURN' AND a.evidence_ref = t.id
             )`,
          [convId]
        );
        scrub.turnsDeleted += delRes.rowCount ?? 0;

        const turnScrubRes = await client.query(
          `UPDATE turn
           SET input_text = NULL, display_result = NULL, tool_summary = NULL
           WHERE conversation_id = $1
             AND (input_text IS NOT NULL OR display_result IS NOT NULL OR tool_summary IS NOT NULL)`,
          [convId]
        );
        if (
          (convClearRes.rowCount ?? 0) > 0 ||
          (delRes.rowCount ?? 0) > 0 ||
          (turnScrubRes.rowCount ?? 0) > 0
        ) {
          scrub.conversationsScrubbed += 1;
        }
      });
    }

    const acctRows = await this.pool.query('SELECT id, kind FROM account ORDER BY id ASC');
    for (const row of acctRows.rows as Array<Record<string, unknown>>) {
      const owner = String(row['id']);
      const kind = row['kind'] as 'MEMBER' | 'EVAL';
      await this.withTransaction([`owner:${owner}`], async (tx) => {
        const client = (tx as PostgresTransactionContext).client;
        const liveRes = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM purchase
           WHERE owner = $1 AND state NOT IN ('DELIVERED', 'CANCELLED')`,
          [owner]
        );
        const hasLiveOrder = Number((liveRes.rows[0] as Record<string, unknown>)['cnt']) > 0;

        const actRes = await client.query(
          `SELECT GREATEST(
             (SELECT updated_at FROM account WHERE id = $1),
             COALESCE((SELECT MAX(updated_at) FROM conversation WHERE owner = $1), '-infinity'::timestamptz),
             COALESCE((SELECT MAX(updated_at) FROM cart WHERE owner = $1), '-infinity'::timestamptz),
             COALESCE((SELECT MAX(placed_at) FROM purchase WHERE owner = $1), '-infinity'::timestamptz),
             COALESCE((
               SELECT MAX(oe.occurred_at)
               FROM order_event oe
               JOIN purchase p ON p.id = oe.purchase_id
               WHERE p.owner = $1
             ), '-infinity'::timestamptz)
           ) AS last_activity`,
          [owner]
        );
        const lastActivity = toIso((actRes.rows[0] as Record<string, unknown>)['last_activity']);

        if (kind === 'EVAL') {
          const acctRes = await client.query('SELECT purge_after FROM account WHERE id = $1', [
            owner
          ]);
          const purgeAfter = toNullableIso(
            (acctRes.rows[0] as Record<string, unknown> | undefined)?.['purge_after']
          );
          const due =
            (purgeAfter !== null && purgeAfter <= nowIso) || lastActivity <= cutoff7d;
          if (!due) return;

          if (hasLiveOrder) {
            purge.liveOrderGroupsDeferred += 1;
            return;
          }

          await deleteOwnerInFkOrder(client, owner);
          purge.evalAccountsPurged += 1;
          return;
        }

        const oldTermRes = await client.query(
          `SELECT p.id, p.cart_id, p.preview_id
           FROM purchase p
           JOIN cart c ON c.id = p.cart_id
           WHERE p.owner = $1
             AND p.state IN ('DELIVERED', 'CANCELLED')
             AND c.state <> 'ACTIVE'
             AND GREATEST(
               p.placed_at,
               COALESCE((SELECT MAX(oe.occurred_at) FROM order_event oe WHERE oe.purchase_id = p.id), p.placed_at)
             ) <= $2`,
          [owner, cutoff30d]
        );
        for (const pRow of oldTermRes.rows as Array<Record<string, unknown>>) {
          await deleteOrderGroupInFkOrder(
            client,
            owner,
            String(pRow['id']),
            String(pRow['cart_id']),
            String(pRow['preview_id'])
          );
          purge.memberOrdersPurged += 1;
        }

        if (lastActivity <= cutoff30d) {
          const remPur = await client.query(
            'SELECT COUNT(*)::int AS cnt FROM purchase WHERE owner = $1',
            [owner]
          );
          const remLive = await client.query(
            `SELECT COUNT(*)::int AS cnt FROM purchase
             WHERE owner = $1 AND state NOT IN ('DELIVERED', 'CANCELLED')`,
            [owner]
          );
          if (Number((remLive.rows[0] as Record<string, unknown>)['cnt']) > 0) {
            purge.liveOrderGroupsDeferred += 1;
          } else if (Number((remPur.rows[0] as Record<string, unknown>)['cnt']) === 0) {
            const activeCredOrCart = await client.query(
              `SELECT
                 (SELECT COUNT(*)::int FROM credential WHERE owner = $1 AND revoked_at IS NULL AND expires_at > $2) +
                 (SELECT COUNT(*)::int FROM cart WHERE owner = $1 AND state = 'ACTIVE') AS active_cnt`,
              [owner, nowIso]
            );
            if (Number((activeCredOrCart.rows[0] as Record<string, unknown>)['active_cnt']) === 0) {
              await deleteOwnerInFkOrder(client, owner);
              purge.memberAccountsPurged += 1;
            }
          }
        }
      });
    }

    return { scrub, purge };
  }

  async inspectConversationForTest(
    conversationId: string
  ): Promise<ConversationRetentionSnapshot | null> {
    return this.read(async (tx) => {
      const client = (tx as PostgresTransactionContext).client;
      const convRes = await client.query('SELECT * FROM conversation WHERE id = $1', [
        conversationId
      ]);
      const conv = convRes.rows[0] as Record<string, unknown> | undefined;
      if (!conv) return null;

      const turnRes = await client.query(
        'SELECT * FROM turn WHERE conversation_id = $1 ORDER BY ordinal ASC',
        [conversationId]
      );
      const turns = turnRes.rows.map((t) => {
        const row = t as Record<string, unknown>;
        return {
          turnId: String(row['id']),
          checkoutState: (row['checkout_state'] as TurnCheckoutState | null) ?? null,
          attemptedPreviewId: (row['attempted_preview_id'] as string | null) ?? null,
          submittedQuestionId: (row['submitted_question_id'] as string | null) ?? null,
          inputFingerprint: String(row['input_fingerprint']),
          resultingOrderId: (row['resulting_order_id'] as string | null) ?? null,
          inputText: (row['input_text'] as string | null) ?? null,
          displayResult: row['display_result'] ?? null,
          toolSummary: row['tool_summary'] ?? null
        };
      });

      const latestInput = [...turns].reverse().find((t) => t.inputText !== null);
      const latestDisplay = [...turns].reverse().find((t) => t.displayResult !== null);
      const latestTool = [...turns].reverse().find((t) => t.toolSummary !== null);

      const refMs =
        this.lastRetentionNowIso !== null ? Date.parse(this.lastRetentionNowIso) : Date.now();
      return {
        conversationId: String(conv['id']),
        owner: String(conv['owner']),
        expired: Date.parse(toIso(conv['expires_at'])) <= refMs,
        inputText: latestInput?.inputText ?? null,
        displayResult: latestDisplay?.displayResult ?? null,
        toolSummary: latestTool?.toolSummary ?? null,
        taskContext: conv['task_context'] ?? null,
        references: conv['references'] ?? null,
        turns
      };
    });
  }

  async accountExistsForTest(owner: string): Promise<boolean> {
    return this.read(async (tx) => (await tx.getAccountById(owner)) !== null);
  }

  async purchaseExistsForTest(purchaseId: string): Promise<boolean> {
    return this.read(async (tx) => {
      const client = (tx as PostgresTransactionContext).client;
      const res = await client.query('SELECT 1 FROM purchase WHERE id = $1', [purchaseId]);
      return res.rows.length > 0;
    });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

async function deleteOrderGroupInFkOrder(
  client: PoolClient,
  owner: string,
  purchaseId: string,
  cartId: string,
  previewId: string
): Promise<void> {
  await client.query(
    `UPDATE conversation
     SET current_turn_id = NULL, current_question_id = NULL, pending_kind = NULL,
         pending_preview_id = NULL, pending_cart_id = NULL, expected_cart_rev = NULL
     WHERE owner = $1 AND (pending_preview_id = $2 OR pending_cart_id = $3)`,
    [owner, previewId, cartId]
  );
  await client.query(
    `UPDATE turn
     SET resulting_order_id = NULL, submitted_question_id = NULL, attempted_preview_id = NULL
     WHERE owner = $1 AND (resulting_order_id = $2 OR attempted_preview_id = $3)`,
    [owner, purchaseId, previewId]
  );
  await client.query(
    `UPDATE turn
     SET submitted_question_id = NULL
     WHERE owner = $1
       AND submitted_question_id IN (SELECT id FROM question WHERE preview_id = $2)`,
    [owner, previewId]
  );
  await client.query('UPDATE question SET answer_turn_id = NULL WHERE preview_id = $1', [
    previewId
  ]);
  await client.query('DELETE FROM order_event WHERE purchase_id = $1', [purchaseId]);
  await client.query('DELETE FROM purchase_line WHERE purchase_id = $1', [purchaseId]);
  await client.query('DELETE FROM purchase WHERE id = $1', [purchaseId]);
  await client.query('DELETE FROM approval WHERE preview_id = $1', [previewId]);
  await client.query('DELETE FROM question WHERE preview_id = $1', [previewId]);
  await client.query(
    `DELETE FROM preview p
     WHERE p.id = $1
       AND NOT EXISTS (SELECT 1 FROM purchase pur WHERE pur.preview_id = p.id)
       AND NOT EXISTS (SELECT 1 FROM turn t WHERE t.attempted_preview_id = p.id)`,
    [previewId]
  );
  await client.query(
    `DELETE FROM cart_line cl
     WHERE cl.cart_id = $1
       AND NOT EXISTS (SELECT 1 FROM purchase pur WHERE pur.cart_id = cl.cart_id)
       AND NOT EXISTS (SELECT 1 FROM preview pr WHERE pr.cart_id = cl.cart_id)`,
    [cartId]
  );
  await client.query(
    `DELETE FROM cart c
     WHERE c.id = $1
       AND NOT EXISTS (SELECT 1 FROM purchase pur WHERE pur.cart_id = c.id)
       AND NOT EXISTS (SELECT 1 FROM preview pr WHERE pr.cart_id = c.id)`,
    [cartId]
  );
}

async function deleteOwnerInFkOrder(client: PoolClient, owner: string): Promise<void> {
  await client.query(
    `UPDATE conversation
     SET current_turn_id = NULL, current_question_id = NULL, pending_kind = NULL,
         pending_preview_id = NULL, pending_cart_id = NULL, expected_cart_rev = NULL
     WHERE owner = $1`,
    [owner]
  );
  await client.query(
    'UPDATE credential SET parent_session_id = NULL, eval_conversation_id = NULL WHERE owner = $1',
    [owner]
  );
  await client.query(
    `UPDATE turn
     SET resulting_order_id = NULL, submitted_question_id = NULL, attempted_preview_id = NULL
     WHERE owner = $1`,
    [owner]
  );
  await client.query('UPDATE question SET answer_turn_id = NULL WHERE owner = $1', [owner]);

  await client.query('DELETE FROM receipt WHERE owner = $1', [owner]);
  await client.query(
    'DELETE FROM order_event WHERE purchase_id IN (SELECT id FROM purchase WHERE owner = $1)',
    [owner]
  );
  await client.query(
    'DELETE FROM purchase_line WHERE purchase_id IN (SELECT id FROM purchase WHERE owner = $1)',
    [owner]
  );
  await client.query('DELETE FROM purchase WHERE owner = $1', [owner]);
  await client.query(
    'DELETE FROM approval WHERE preview_id IN (SELECT id FROM preview WHERE owner = $1)',
    [owner]
  );
  await client.query('DELETE FROM question WHERE owner = $1', [owner]);
  await client.query('DELETE FROM turn WHERE owner = $1', [owner]);
  await client.query('DELETE FROM preview WHERE owner = $1', [owner]);
  await client.query(
    'DELETE FROM cart_line WHERE cart_id IN (SELECT id FROM cart WHERE owner = $1)',
    [owner]
  );
  await client.query('DELETE FROM cart WHERE owner = $1', [owner]);
  await client.query("DELETE FROM credential WHERE owner = $1 AND client_kind <> 'BROWSER'", [
    owner
  ]);
  await client.query("DELETE FROM credential WHERE owner = $1 AND client_kind = 'BROWSER'", [
    owner
  ]);
  await client.query('DELETE FROM conversation WHERE owner = $1', [owner]);
  await client.query('DELETE FROM profile WHERE owner = $1', [owner]);
  await client.query('DELETE FROM account WHERE id = $1', [owner]);
}

export function createPostgresDatabase(options: PostgresDatabaseOptions): PostgresDatabaseStore {
  return new PostgresDatabaseStore(options);
}
