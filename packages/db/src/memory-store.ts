import {
  DomainError,
  type AccountRecord,
  type ApprovalRecord,
  type CartLineRecord,
  type CartRecord,
  type City,
  type ConversationRecord,
  type CredentialRecord,
  type Diet,
  type DishRecord,
  type OrderEventRecord,
  type PreviewRecord,
  type ProfileRecord,
  type PurchaseLineRecord,
  type PurchaseRecord,
  type QuestionRecord,
  type RawSeedDish,
  type RawSeedRestaurant,
  type ReceiptRecord,
  type RestaurantRecord,
  type SeedCatalogueResult,
  type TransactionContext,
  type TurnRecord
} from '../../core/src/index.js';
import type { CanonicalAllergen } from '../../contracts/src/index.js';
import { loadMigrationFiles } from './migrations.js';
import {
  dishFactsEqual,
  restaurantFactsEqual,
  validateAndNormalizeSeed
} from './seed-validation.js';
import type {
  CatalogueCountsReport,
  CatalogueImportRecord,
  ConversationRetentionSnapshot,
  DbStoreContract,
  PurgeReport,
  ScrubReport,
  SimulatedProfileDestination
} from './types.js';

class KeyedLockManager {
  private readonly held = new Set<string>();
  private readonly queues = new Map<string, Array<() => void>>();

  async acquire(keys: string[]): Promise<() => void> {
    const sorted = [...new Set(keys)].sort();
    const acquired: string[] = [];
    try {
      for (const key of sorted) {
        await this.acquireOne(key);
        acquired.push(key);
      }
    } catch (err) {
      for (let i = acquired.length - 1; i >= 0; i -= 1) {
        const key = acquired[i];
        if (key !== undefined) {
          this.releaseOne(key);
        }
      }
      throw err;
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (let i = acquired.length - 1; i >= 0; i -= 1) {
        const key = acquired[i];
        if (key !== undefined) {
          this.releaseOne(key);
        }
      }
    };
  }

  private acquireOne(key: string): Promise<void> {
    if (!this.held.has(key)) {
      this.held.add(key);
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const queue = this.queues.get(key) ?? [];
      queue.push(resolve);
      this.queues.set(key, queue);
    });
  }

  private releaseOne(key: string): void {
    const queue = this.queues.get(key);
    if (queue && queue.length > 0) {
      const next = queue.shift()!;
      if (queue.length === 0) {
        this.queues.delete(key);
      }
      next();
      return;
    }
    this.held.delete(key);
  }
}

interface MemoryTables {
  account: Map<string, AccountRecord>;
  profile: Map<string, ProfileRecord>;
  credential: Map<string, CredentialRecord>;
  restaurant: Map<string, RestaurantRecord>;
  dish: Map<string, DishRecord>;
  catalogueImport: Map<string, CatalogueImportRecord>;
  cart: Map<string, CartRecord>;
  cartLine: Map<string, CartLineRecord>;
  preview: Map<string, PreviewRecord>;
  question: Map<string, QuestionRecord>;
  approval: Map<string, ApprovalRecord>;
  receipt: Map<string, ReceiptRecord>;
  purchase: Map<string, PurchaseRecord>;
  purchaseLine: Map<string, PurchaseLineRecord>;
  orderEvent: Map<string, OrderEventRecord>;
  conversation: Map<string, ConversationRecord>;
  turn: Map<string, TurnRecord>;
}

type TableName = keyof MemoryTables;
type TableValue<K extends TableName> = MemoryTables[K] extends Map<string, infer V> ? V : never;

class TxOverlay {
  private readonly writes = new Map<TableName, Map<string, unknown>>();
  private readonly deletes = new Map<TableName, Set<string>>();

  constructor(
    private readonly base: MemoryTables,
    private readonly readOnly: boolean
  ) {}

  get<K extends TableName>(table: K, key: string): TableValue<K> | null {
    const deleted = this.deletes.get(table);
    if (deleted?.has(key)) {
      return null;
    }
    const staged = this.writes.get(table);
    if (staged?.has(key)) {
      return structuredClone(staged.get(key) as TableValue<K>);
    }
    const existing = this.base[table].get(key) as TableValue<K> | undefined;
    return existing !== undefined ? structuredClone(existing) : null;
  }

  values<K extends TableName>(table: K): Array<TableValue<K>> {
    return this.valuesWhere(table, () => true);
  }

  valuesWhere<K extends TableName>(
    table: K,
    predicate: (value: TableValue<K>) => boolean
  ): Array<TableValue<K>> {
    const deleted = this.deletes.get(table);
    const staged = this.writes.get(table);
    const result: Array<TableValue<K>> = [];

    for (const [k, v] of this.base[table].entries()) {
      if (deleted?.has(k)) continue;
      const candidate = staged?.has(k) ? (staged.get(k) as TableValue<K>) : (v as TableValue<K>);
      if (predicate(candidate)) {
        result.push(structuredClone(candidate));
      }
    }
    if (staged) {
      for (const [k, v] of staged.entries()) {
        if (!this.base[table].has(k) && !deleted?.has(k)) {
          const candidate = v as TableValue<K>;
          if (predicate(candidate)) {
            result.push(structuredClone(candidate));
          }
        }
      }
    }
    return result;
  }

  findWhere<K extends TableName>(
    table: K,
    predicate: (value: TableValue<K>) => boolean
  ): TableValue<K> | null {
    const deleted = this.deletes.get(table);
    const staged = this.writes.get(table);

    for (const [k, v] of this.base[table].entries()) {
      if (deleted?.has(k)) continue;
      const candidate = staged?.has(k) ? (staged.get(k) as TableValue<K>) : (v as TableValue<K>);
      if (predicate(candidate)) {
        return structuredClone(candidate);
      }
    }
    if (staged) {
      for (const [k, v] of staged.entries()) {
        if (!this.base[table].has(k) && !deleted?.has(k)) {
          const candidate = v as TableValue<K>;
          if (predicate(candidate)) {
            return structuredClone(candidate);
          }
        }
      }
    }
    return null;
  }

  set<K extends TableName>(table: K, key: string, value: TableValue<K>): void {
    this.assertWritable();
    const deleted = this.deletes.get(table);
    deleted?.delete(key);
    let staged = this.writes.get(table);
    if (!staged) {
      staged = new Map();
      this.writes.set(table, staged);
    }
    staged.set(key, structuredClone(value));
  }

  delete<K extends TableName>(table: K, key: string): boolean {
    this.assertWritable();
    const existed = this.get(table, key) !== null;
    this.writes.get(table)?.delete(key);
    let deleted = this.deletes.get(table);
    if (!deleted) {
      deleted = new Set();
      this.deletes.set(table, deleted);
    }
    deleted.add(key);
    return existed;
  }

  commit(): void {
    this.assertWritable();
    for (const [table, keys] of this.deletes.entries()) {
      const target = this.base[table] as Map<string, unknown>;
      for (const key of keys) {
        target.delete(key);
      }
    }
    for (const [table, entries] of this.writes.entries()) {
      const target = this.base[table] as Map<string, unknown>;
      for (const [key, val] of entries.entries()) {
        target.set(key, val);
      }
    }
  }

  private assertWritable(): void {
    if (this.readOnly) {
      throw new DomainError('TEMPORARY_FAILURE', 'Cannot perform writes inside a read-only transaction');
    }
  }
}

class MemoryTransactionContext implements TransactionContext {
  constructor(readonly overlay: TxOverlay) {}

  async getAccountById(owner: string): Promise<AccountRecord | null> {
    return this.overlay.get('account', owner);
  }

  async getAccountByIssuerSubject(issuer: string, subject: string): Promise<AccountRecord | null> {
    return this.overlay.findWhere(
      'account',
      (account) => account.issuer === issuer && account.subject === subject
    );
  }

  async insertAccount(account: AccountRecord): Promise<void> {
    if (this.overlay.get('account', account.id) !== null) {
      throw new DomainError('REQUEST_CONFLICT', `Account ${account.id} already exists`);
    }
    if (account.kind === 'MEMBER') {
      if (!account.issuer || !account.subject) {
        throw new DomainError('INVALID_INPUT', 'MEMBER account requires issuer and subject');
      }
      const existing = await this.getAccountByIssuerSubject(account.issuer, account.subject);
      if (existing) {
        throw new DomainError('REQUEST_CONFLICT', 'External subject already mapped');
      }
    } else if (account.issuer !== null || account.subject !== null) {
      throw new DomainError('INVALID_INPUT', 'EVAL account cannot have issuer or subject');
    }
    this.overlay.set('account', account.id, account);
  }

  async getProfileByOwner(owner: string): Promise<ProfileRecord | null> {
    return this.overlay.get('profile', owner);
  }

  async upsertProfile(profile: ProfileRecord, expectedRev?: number): Promise<ProfileRecord> {
    const account = this.overlay.get('account', profile.owner);
    if (!account) {
      throw new DomainError('NOT_FOUND', `Account ${profile.owner} not found`);
    }
    validateProfileInvariants(profile);

    const existing = this.overlay.get('profile', profile.owner);
    if (existing) {
      if (expectedRev !== undefined && existing.rev !== expectedRev) {
        throw new DomainError('REQUEST_CONFLICT', 'Profile revision mismatch');
      }
      const nextRev = profile.rev > existing.rev ? profile.rev : existing.rev + 1;
      const saved: ProfileRecord = { ...profile, rev: nextRev };
      this.overlay.set('profile', profile.owner, saved);
      return structuredClone(saved);
    }

    if (expectedRev !== undefined) {
      throw new DomainError('REQUEST_CONFLICT', 'Profile does not exist for expected revision');
    }
    const saved: ProfileRecord = {
      ...profile,
      rev: profile.rev >= 1 ? profile.rev : 1
    };
    this.overlay.set('profile', profile.owner, saved);
    return structuredClone(saved);
  }

  async getCredentialByDigest(digest: string): Promise<CredentialRecord | null> {
    return this.overlay.findWhere('credential', (cred) => cred.digest === digest);
  }

  async getCredentialById(owner: string, credentialId: string): Promise<CredentialRecord | null> {
    const cred = this.overlay.get('credential', credentialId);
    if (!cred || cred.owner !== owner) {
      return null;
    }
    return cred;
  }

  async insertCredential(credential: CredentialRecord): Promise<void> {
    if (!this.overlay.get('account', credential.owner)) {
      throw new DomainError('NOT_FOUND', `Account ${credential.owner} not found`);
    }
    if (this.overlay.get('credential', credential.id) !== null) {
      throw new DomainError('REQUEST_CONFLICT', `Credential ${credential.id} already exists`);
    }
    if ((await this.getCredentialByDigest(credential.digest)) !== null) {
      throw new DomainError('REQUEST_CONFLICT', 'Duplicate credential digest');
    }
    if (credential.clientKind === 'GENIE') {
      const hasParent = credential.parentSessionId !== null;
      const hasEvalConv = credential.evalConversationId !== null;
      if (hasParent === hasEvalConv) {
        throw new DomainError(
          'INVALID_INPUT',
          'GENIE credential requires exactly one of parentSessionId or evalConversationId'
        );
      }
      if (credential.parentSessionId !== null) {
        const parent = this.overlay.get('credential', credential.parentSessionId);
        if (!parent || parent.owner !== credential.owner || parent.clientKind !== 'BROWSER') {
          throw new DomainError('INVALID_INPUT', 'Invalid parent BROWSER session credential');
        }
      }
      if (credential.evalConversationId !== null) {
        const conv = this.overlay.get('conversation', credential.evalConversationId);
        if (!conv || conv.owner !== credential.owner) {
          throw new DomainError('INVALID_INPUT', 'Invalid evalConversationId for credential');
        }
      }
    } else if (credential.parentSessionId !== null || credential.evalConversationId !== null) {
      throw new DomainError(
        'INVALID_INPUT',
        'Non-GENIE credential cannot set parentSessionId or evalConversationId'
      );
    }

    this.overlay.set('credential', credential.id, credential);
  }

  async revokeCredentialById(
    owner: string,
    credentialId: string,
    revokedAt: string
  ): Promise<boolean> {
    const cred = this.overlay.get('credential', credentialId);
    if (!cred || cred.owner !== owner) {
      return false;
    }
    this.overlay.set('credential', credentialId, {
      ...cred,
      revokedAt: cred.revokedAt ?? revokedAt
    });
    return true;
  }

  async revokeSessionChildren(
    owner: string,
    parentSessionId: string,
    revokedAt: string
  ): Promise<void> {
    for (const cred of this.overlay.valuesWhere(
      'credential',
      (c) => c.owner === owner && c.parentSessionId === parentSessionId && c.revokedAt === null
    )) {
      this.overlay.set('credential', cred.id, { ...cred, revokedAt });
    }
  }

  async getCityMean(city: City): Promise<{ lat: number; lng: number } | null> {
    const inCity = this.overlay.valuesWhere('restaurant', (r) => r.active && r.city === city);
    if (inCity.length === 0) {
      return null;
    }
    const lat = inCity.reduce((sum, r) => sum + r.lat, 0) / inCity.length;
    const lng = inCity.reduce((sum, r) => sum + r.lng, 0) / inCity.length;
    return { lat, lng };
  }

  async listRestaurantsByCity(
    city: City,
    options?: { openOnly?: boolean }
  ): Promise<RestaurantRecord[]> {
    return this.overlay
      .valuesWhere(
        'restaurant',
        (r) => r.active && r.city === city && (!options?.openOnly || r.isOpen)
      )
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async getRestaurantById(restaurantId: string): Promise<RestaurantRecord | null> {
    return this.overlay.get('restaurant', restaurantId);
  }

  async listDishesByRestaurant(restaurantId: string): Promise<DishRecord[]> {
    return this.overlay
      .valuesWhere('dish', (d) => d.active && d.restaurantId === restaurantId)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async getDishById(dishId: string): Promise<DishRecord | null> {
    return this.overlay.get('dish', dishId);
  }

  async getActiveCartByOwner(owner: string): Promise<CartRecord | null> {
    return this.overlay.findWhere('cart', (c) => c.owner === owner && c.state === 'ACTIVE');
  }

  async getCartById(owner: string, cartId: string): Promise<CartRecord | null> {
    const c = this.overlay.get('cart', cartId);
    if (!c || c.owner !== owner) {
      return null;
    }
    return c;
  }

  async insertCart(cart: CartRecord): Promise<void> {
    if (!this.overlay.get('account', cart.owner)) {
      throw new DomainError('NOT_FOUND', `Account ${cart.owner} not found`);
    }
    if (this.overlay.get('cart', cart.id) !== null) {
      throw new DomainError('REQUEST_CONFLICT', `Cart ${cart.id} already exists`);
    }
    if (cart.state === 'ACTIVE') {
      const existingActive = await this.getActiveCartByOwner(cart.owner);
      if (existingActive) {
        throw new DomainError('REQUEST_CONFLICT', 'Only one ACTIVE cart per owner');
      }
    }
    if (cart.restaurantId !== null && !this.overlay.get('restaurant', cart.restaurantId)) {
      throw new DomainError('NOT_FOUND', `Restaurant ${cart.restaurantId} not found`);
    }
    this.overlay.set('cart', cart.id, cart);
  }

  async updateCart(cart: CartRecord): Promise<void> {
    const existing = this.overlay.get('cart', cart.id);
    if (!existing || existing.owner !== cart.owner) {
      throw new DomainError('NOT_FOUND', `Cart ${cart.id} not found`);
    }
    if (cart.state === 'ACTIVE' && existing.state !== 'ACTIVE') {
      const otherActive = await this.getActiveCartByOwner(cart.owner);
      if (otherActive && otherActive.id !== cart.id) {
        throw new DomainError('REQUEST_CONFLICT', 'Only one ACTIVE cart per owner');
      }
    }
    if (cart.restaurantId !== null && !this.overlay.get('restaurant', cart.restaurantId)) {
      throw new DomainError('NOT_FOUND', `Restaurant ${cart.restaurantId} not found`);
    }
    for (const line of this.overlay.valuesWhere('cartLine', (cl) => cl.cartId === cart.id)) {
      if (line.restaurantId !== cart.restaurantId) {
        throw new DomainError(
          'INVALID_INPUT',
          'Cart lines must match cart restaurantId before updating restaurantId'
        );
      }
    }
    this.overlay.set('cart', cart.id, cart);
  }

  async listCartLines(cartId: string): Promise<CartLineRecord[]> {
    return this.overlay
      .valuesWhere('cartLine', (cl) => cl.cartId === cartId)
      .sort((a, b) => a.dishId.localeCompare(b.dishId));
  }

  async clearCartLines(cartId: string): Promise<void> {
    for (const cl of this.overlay.valuesWhere('cartLine', (c) => c.cartId === cartId)) {
      this.overlay.delete('cartLine', `${cl.cartId}::${cl.dishId}`);
    }
  }

  async insertCartLines(lines: CartLineRecord[]): Promise<void> {
    for (const line of lines) {
      const cart = this.overlay.get('cart', line.cartId);
      if (!cart || cart.restaurantId !== line.restaurantId) {
        throw new DomainError('INVALID_INPUT', 'Cart line restaurant mismatch');
      }
      const dish = this.overlay.get('dish', line.dishId);
      if (!dish || dish.restaurantId !== line.restaurantId) {
        throw new DomainError('INVALID_INPUT', 'Cart line dish mismatch');
      }
      if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 100) {
        throw new DomainError('INVALID_INPUT', 'Cart line quantity out of bounds');
      }
      const key = `${line.cartId}::${line.dishId}`;
      if (this.overlay.get('cartLine', key) !== null) {
        throw new DomainError('REQUEST_CONFLICT', `Duplicate cart line ${key}`);
      }
      this.overlay.set('cartLine', key, line);
    }
  }

  async getPreviewById(owner: string, previewId: string): Promise<PreviewRecord | null> {
    const p = this.overlay.get('preview', previewId);
    if (!p || p.owner !== owner) {
      return null;
    }
    return p;
  }

  async listPreviewsByCart(
    owner: string,
    cartId: string,
    cartRev?: number
  ): Promise<PreviewRecord[]> {
    return this.overlay
      .valuesWhere(
        'preview',
        (p) =>
          p.owner === owner &&
          p.cartId === cartId &&
          (cartRev === undefined || p.cartRev === cartRev)
      )
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async insertPreview(preview: PreviewRecord): Promise<void> {
    if (!this.overlay.get('account', preview.owner)) {
      throw new DomainError('NOT_FOUND', `Account ${preview.owner} not found`);
    }
    const cart = await this.getCartById(preview.owner, preview.cartId);
    if (!cart) {
      throw new DomainError('NOT_FOUND', `Cart ${preview.cartId} not found`);
    }
    if (!this.overlay.get('restaurant', preview.restaurantId)) {
      throw new DomainError('NOT_FOUND', `Restaurant ${preview.restaurantId} not found`);
    }
    if (preview.origin === 'GENIE') {
      if (!preview.conversationId) {
        throw new DomainError('INVALID_INPUT', 'GENIE preview requires conversationId');
      }
      const conv = await this.getConversationById(preview.owner, preview.conversationId);
      if (!conv) {
        throw new DomainError('NOT_FOUND', `Conversation ${preview.conversationId} not found`);
      }
    }
    if (preview.total !== preview.subtotal + preview.fees) {
      throw new DomainError('INVALID_INPUT', 'Preview total invariant violated');
    }
    if (Date.parse(preview.expiresAt) <= Date.parse(preview.issuedAt)) {
      throw new DomainError('INVALID_INPUT', 'Preview expiry must exceed issue timestamp');
    }
    if (this.overlay.get('preview', preview.id) !== null) {
      throw new DomainError('REQUEST_CONFLICT', `Preview ${preview.id} already exists`);
    }
    this.overlay.set('preview', preview.id, preview);
  }

  async updatePreview(preview: PreviewRecord): Promise<void> {
    const existing = await this.getPreviewById(preview.owner, preview.id);
    if (!existing) {
      throw new DomainError('NOT_FOUND', `Preview ${preview.id} not found`);
    }
    this.overlay.set('preview', preview.id, preview);
  }

  async listApprovalsByPreview(previewId: string): Promise<ApprovalRecord[]> {
    return this.overlay
      .valuesWhere('approval', (a) => a.previewId === previewId)
      .sort((a, b) => a.step.localeCompare(b.step));
  }

  async insertApproval(approval: ApprovalRecord): Promise<void> {
    if (!this.overlay.get('preview', approval.previewId)) {
      throw new DomainError('NOT_FOUND', `Preview ${approval.previewId} not found`);
    }
    const pk = `${approval.previewId}::${approval.step}`;
    if (this.overlay.get('approval', pk) !== null) {
      throw new DomainError('ALREADY_PROCESSED', 'Approval step already recorded');
    }
    for (const existing of this.overlay.values('approval')) {
      if (
        existing.previewId === approval.previewId &&
        existing.evidenceRef === approval.evidenceRef
      ) {
        throw new DomainError('INVALID_STEP', 'Duplicate evidenceRef for preview');
      }
      if (
        approval.evidenceKind === 'USER_TURN' &&
        existing.evidenceKind === 'USER_TURN' &&
        existing.evidenceRef === approval.evidenceRef
      ) {
        throw new DomainError('INVALID_STEP', 'USER_TURN approval evidence already used');
      }
    }
    if (approval.evidenceKind === 'USER_TURN') {
      if (approval.questionId === null) {
        throw new DomainError('INVALID_STEP', 'USER_TURN approval requires questionId');
      }
      const q = this.overlay.get('question', approval.questionId);
      if (
        !q ||
        q.previewId !== approval.previewId ||
        q.step !== approval.step ||
        q.answerTurnId !== approval.evidenceRef
      ) {
        throw new DomainError('INVALID_STEP', 'USER_TURN approval question mismatch');
      }
    } else if (approval.questionId !== null) {
      throw new DomainError('INVALID_STEP', 'CLIENT_ATTESTATION cannot carry questionId');
    }
    this.overlay.set('approval', pk, approval);
  }

  async getReceipt(
    owner: string,
    operation: string,
    requestKey: string
  ): Promise<ReceiptRecord | null> {
    return this.overlay.get('receipt', `${owner}::${operation}::${requestKey}`);
  }

  async upsertReceipt(receipt: ReceiptRecord): Promise<void> {
    if (!this.overlay.get('account', receipt.owner)) {
      throw new DomainError('NOT_FOUND', `Account ${receipt.owner} not found`);
    }
    const key = `${receipt.owner}::${receipt.operation}::${receipt.requestKey}`;
    this.overlay.set('receipt', key, receipt);
  }

  async getPurchaseById(owner: string, purchaseId: string): Promise<PurchaseRecord | null> {
    const p = this.overlay.get('purchase', purchaseId);
    if (!p || p.owner !== owner) {
      return null;
    }
    return p;
  }

  async getPurchaseByIdInternal(purchaseId: string): Promise<PurchaseRecord | null> {
    return this.overlay.get('purchase', purchaseId);
  }

  async getPurchaseByPreviewId(owner: string, previewId: string): Promise<PurchaseRecord | null> {
    return this.overlay.findWhere(
      'purchase',
      (p) => p.owner === owner && p.previewId === previewId
    );
  }

  async getPurchaseByCartId(owner: string, cartId: string): Promise<PurchaseRecord | null> {
    return this.overlay.findWhere('purchase', (p) => p.owner === owner && p.cartId === cartId);
  }

  async insertPurchase(purchase: PurchaseRecord): Promise<void> {
    const preview = await this.getPreviewById(purchase.owner, purchase.previewId);
    if (
      !preview ||
      preview.cartId !== purchase.cartId ||
      preview.cartRev !== purchase.cartRev
    ) {
      throw new DomainError('STALE_PREVIEW', 'Purchase preview mismatch');
    }
    if (purchase.total !== purchase.subtotal + purchase.fees) {
      throw new DomainError('INVALID_INPUT', 'Purchase total invariant violated');
    }
    if (this.overlay.get('purchase', purchase.id) !== null) {
      throw new DomainError('ALREADY_PROCESSED', `Purchase ${purchase.id} already exists`);
    }
    for (const existing of this.overlay.values('purchase')) {
      if (existing.cartId === purchase.cartId || existing.previewId === purchase.previewId) {
        throw new DomainError('ALREADY_PROCESSED', 'Purchase already exists for cart or preview');
      }
    }
    this.overlay.set('purchase', purchase.id, purchase);
  }

  async updatePurchase(purchase: PurchaseRecord): Promise<void> {
    const existing = this.overlay.get('purchase', purchase.id);
    if (!existing || existing.owner !== purchase.owner) {
      throw new DomainError('NOT_FOUND', `Purchase ${purchase.id} not found`);
    }
    this.overlay.set('purchase', purchase.id, purchase);
  }

  async listPurchaseLines(purchaseId: string): Promise<PurchaseLineRecord[]> {
    return this.overlay
      .valuesWhere('purchaseLine', (pl) => pl.purchaseId === purchaseId)
      .sort((a, b) => a.lineNo - b.lineNo);
  }

  async insertPurchaseLines(lines: PurchaseLineRecord[]): Promise<void> {
    for (const line of lines) {
      if (!this.overlay.get('purchase', line.purchaseId)) {
        throw new DomainError('NOT_FOUND', `Purchase ${line.purchaseId} not found`);
      }
      if (line.lineTotal !== line.unitPrice * line.quantity) {
        throw new DomainError('INVALID_INPUT', 'Purchase line total invariant violated');
      }
      const key = `${line.purchaseId}::${line.lineNo}`;
      if (this.overlay.get('purchaseLine', key) !== null) {
        throw new DomainError('REQUEST_CONFLICT', `Duplicate purchase line ${key}`);
      }
      this.overlay.set('purchaseLine', key, line);
    }
  }

  async listOrderEvents(purchaseId: string, afterSeq?: number): Promise<OrderEventRecord[]> {
    return this.overlay
      .valuesWhere(
        'orderEvent',
        (ev) => ev.purchaseId === purchaseId && (afterSeq === undefined || ev.seq > afterSeq)
      )
      .sort((a, b) => a.seq - b.seq);
  }

  async insertOrderEvent(event: OrderEventRecord): Promise<void> {
    if (!this.overlay.get('purchase', event.purchaseId)) {
      throw new DomainError('NOT_FOUND', `Purchase ${event.purchaseId} not found`);
    }
    const key = `${event.purchaseId}::${event.seq}`;
    if (this.overlay.get('orderEvent', key) !== null) {
      throw new DomainError('REQUEST_CONFLICT', `Duplicate order event ${key}`);
    }
    this.overlay.set('orderEvent', key, event);
  }

  async listDuePurchaseIds(
    nowIso: string,
    limit: number
  ): Promise<Array<{ id: string; owner: string; seq: number; nextDueAt: string }>> {
    const nowMs = Date.parse(nowIso);
    return this.overlay
      .valuesWhere(
        'purchase',
        (p) =>
          p.state !== 'DELIVERED' &&
          p.state !== 'CANCELLED' &&
          p.nextDueAt !== null &&
          Date.parse(p.nextDueAt) <= nowMs
      )
      .sort((a, b) => {
        const diff = Date.parse(a.nextDueAt!) - Date.parse(b.nextDueAt!);
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      })
      .slice(0, limit)
      .map((p) => ({
        id: p.id,
        owner: p.owner,
        seq: p.seq,
        nextDueAt: p.nextDueAt!
      }));
  }

  async getConversationById(
    owner: string,
    conversationId: string
  ): Promise<ConversationRecord | null> {
    const conv = this.overlay.get('conversation', conversationId);
    if (!conv || conv.owner !== owner) {
      return null;
    }
    return conv;
  }

  async insertConversation(conversation: ConversationRecord): Promise<void> {
    if (!this.overlay.get('account', conversation.owner)) {
      throw new DomainError('NOT_FOUND', `Account ${conversation.owner} not found`);
    }
    if (this.overlay.get('conversation', conversation.id) !== null) {
      throw new DomainError('REQUEST_CONFLICT', `Conversation ${conversation.id} already exists`);
    }
    this.overlay.set('conversation', conversation.id, conversation);
  }

  async updateConversation(conversation: ConversationRecord): Promise<void> {
    const existing = await this.getConversationById(conversation.owner, conversation.id);
    if (!existing) {
      throw new DomainError('NOT_FOUND', `Conversation ${conversation.id} not found`);
    }
    this.overlay.set('conversation', conversation.id, conversation);
  }

  async getQuestionById(owner: string, questionId: string): Promise<QuestionRecord | null> {
    const q = this.overlay.get('question', questionId);
    if (!q || q.owner !== owner) {
      return null;
    }
    return q;
  }

  async getActiveQuestionByConversation(
    owner: string,
    conversationId: string
  ): Promise<QuestionRecord | null> {
    return this.overlay.findWhere(
      'question',
      (q) =>
        q.owner === owner &&
        q.conversationId === conversationId &&
        (q.status === 'PENDING' || q.status === 'DISPLAYED')
    );
  }

  async insertQuestion(question: QuestionRecord): Promise<void> {
    if (this.overlay.get('question', question.id) !== null) {
      throw new DomainError('REQUEST_CONFLICT', `Question ${question.id} already exists`);
    }
    const preview = await this.getPreviewById(question.owner, question.previewId);
    if (!preview || preview.conversationId !== question.conversationId) {
      throw new DomainError('INVALID_INPUT', 'Question preview/conversation mismatch');
    }
    if (question.status === 'PENDING' || question.status === 'DISPLAYED') {
      const existingActive = await this.getActiveQuestionByConversation(
        question.owner,
        question.conversationId
      );
      if (existingActive) {
        throw new DomainError('REQUEST_CONFLICT', 'Only one active question per conversation');
      }
    }
    this.overlay.set('question', question.id, question);
  }

  async updateQuestion(question: QuestionRecord): Promise<void> {
    const existing = await this.getQuestionById(question.owner, question.id);
    if (!existing) {
      throw new DomainError('NOT_FOUND', `Question ${question.id} not found`);
    }
    if (
      (question.status === 'PENDING' || question.status === 'DISPLAYED') &&
      existing.status !== 'PENDING' &&
      existing.status !== 'DISPLAYED'
    ) {
      const otherActive = await this.getActiveQuestionByConversation(
        question.owner,
        question.conversationId
      );
      if (otherActive && otherActive.id !== question.id) {
        throw new DomainError('REQUEST_CONFLICT', 'Only one active question per conversation');
      }
    }
    this.overlay.set('question', question.id, question);
  }

  async getTurnById(owner: string, turnId: string): Promise<TurnRecord | null> {
    const t = this.overlay.get('turn', turnId);
    if (!t || t.owner !== owner) {
      return null;
    }
    return t;
  }

  async getTurnByClientKey(
    conversationId: string,
    clientTurnKey: string
  ): Promise<TurnRecord | null> {
    return this.overlay.findWhere(
      'turn',
      (t) => t.conversationId === conversationId && t.clientTurnKey === clientTurnKey
    );
  }

  async listTurnsByConversation(owner: string, conversationId: string): Promise<TurnRecord[]> {
    return this.overlay
      .valuesWhere('turn', (t) => t.owner === owner && t.conversationId === conversationId)
      .sort((a, b) => a.ordinal - b.ordinal);
  }

  async insertTurn(turn: TurnRecord): Promise<void> {
    if (this.overlay.get('turn', turn.id) !== null) {
      throw new DomainError('REQUEST_CONFLICT', `Turn ${turn.id} already exists`);
    }
    if (!(await this.getConversationById(turn.owner, turn.conversationId))) {
      throw new DomainError('NOT_FOUND', `Conversation ${turn.conversationId} not found`);
    }
    for (const existing of this.overlay.values('turn')) {
      if (existing.conversationId === turn.conversationId) {
        if (existing.ordinal === turn.ordinal) {
          throw new DomainError('REQUEST_CONFLICT', 'Duplicate turn ordinal');
        }
        if (existing.clientTurnKey === turn.clientTurnKey) {
          throw new DomainError('REQUEST_CONFLICT', 'Duplicate client_turn_key');
        }
      }
    }
    this.overlay.set('turn', turn.id, turn);
  }

  async updateTurn(turn: TurnRecord): Promise<void> {
    const existing = await this.getTurnById(turn.owner, turn.id);
    if (!existing) {
      throw new DomainError('NOT_FOUND', `Turn ${turn.id} not found`);
    }
    this.overlay.set('turn', turn.id, turn);
  }
}

function validateProfileInvariants(profile: ProfileRecord): void {
  const hasLat = profile.lat !== null;
  const hasLng = profile.lng !== null;
  if (hasLat !== hasLng) {
    throw new DomainError('INVALID_INPUT', 'lat and lng must both be present or both be null');
  }
  if (profile.lat !== null && (!Number.isFinite(profile.lat) || profile.lat < -90 || profile.lat > 90)) {
    throw new DomainError('INVALID_INPUT', 'Invalid latitude');
  }
  if (profile.lng !== null && (!Number.isFinite(profile.lng) || profile.lng < -180 || profile.lng > 180)) {
    throw new DomainError('INVALID_INPUT', 'Invalid longitude');
  }
  if (profile.locationKind === 'UNSET' && (hasLat || hasLng)) {
    throw new DomainError('INVALID_INPUT', 'UNSET locationKind cannot carry coordinates');
  }
  if ((profile.locationKind === 'USER' || profile.locationKind === 'SIMULATED') && !hasLat) {
    throw new DomainError('INVALID_INPUT', `${profile.locationKind} locationKind requires coordinates`);
  }
  if (profile.locationKind === 'USER' && !profile.addressLabel) {
    throw new DomainError('INVALID_INPUT', 'USER locationKind requires addressLabel');
  }
  if (profile.onboarded && (!profile.diet || !profile.city)) {
    throw new DomainError('INVALID_INPUT', 'Onboarded profile requires diet and city');
  }
  if (
    profile.defaultBudgetPaise !== null &&
    (!Number.isSafeInteger(profile.defaultBudgetPaise) || profile.defaultBudgetPaise < 0)
  ) {
    throw new DomainError('INVALID_INPUT', 'Invalid defaultBudgetPaise');
  }
}

export class MemoryDatabaseStore implements DbStoreContract {
  private readonly lockManager = new KeyedLockManager();
  private readonly tables: MemoryTables = {
    account: new Map(),
    profile: new Map(),
    credential: new Map(),
    restaurant: new Map(),
    dish: new Map(),
    catalogueImport: new Map(),
    cart: new Map(),
    cartLine: new Map(),
    preview: new Map(),
    question: new Map(),
    approval: new Map(),
    receipt: new Map(),
    purchase: new Map(),
    purchaseLine: new Map(),
    orderEvent: new Map(),
    conversation: new Map(),
    turn: new Map()
  };
  private lastRetentionNowIso: string | null = null;
  private appliedMigrations: string[] = [];

  async withTransaction<T>(
    lockKeys: string[],
    fn: (tx: TransactionContext) => Promise<T>
  ): Promise<T> {
    const release = await this.lockManager.acquire(lockKeys);
    const overlay = new TxOverlay(this.tables, false);
    const tx = new MemoryTransactionContext(overlay);
    try {
      const result = await fn(tx);
      overlay.commit();
      return result;
    } finally {
      release();
    }
  }

  async read<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T> {
    const overlay = new TxOverlay(this.tables, true);
    const tx = new MemoryTransactionContext(overlay);
    return fn(tx);
  }

  async applyMigrations(migrationsDir: string): Promise<{ appliedFiles: string[] }> {
    const files = loadMigrationFiles(migrationsDir);
    const appliedFiles: string[] = [];
    for (const f of files) {
      if (!this.appliedMigrations.includes(f.filename)) {
        this.appliedMigrations.push(f.filename);
        appliedFiles.push(f.filename);
      }
    }
    return { appliedFiles };
  }

  async seedCatalogue(input: {
    sourceRevision: string;
    restaurants: RawSeedRestaurant[];
    dishes: RawSeedDish[];
  }): Promise<SeedCatalogueResult> {
    const batch = validateAndNormalizeSeed(input);
    const nowIso = new Date().toISOString();

    return this.withTransaction(['catalogue:seed'], async (tx) => {
      const overlay = (tx as MemoryTransactionContext).overlay;
      const existingImport = overlay.get('catalogueImport', batch.sourceRevision);
      if (existingImport && existingImport.fingerprints['combined'] === batch.combinedFingerprint) {
        return {
          sourceRevision: batch.sourceRevision,
          restaurantsUpserted: batch.restaurants.length,
          dishesUpserted: batch.dishes.length,
          zeroSpiceDishes: batch.zeroSpiceCount,
          revisionsIncremented: 0,
          importApplied: false
        };
      }

      let revisionsIncremented = 0;
      const incomingRestaurantIds = new Set<string>();
      for (const r of batch.restaurants) {
        incomingRestaurantIds.add(r.id);
        const existing = overlay.get('restaurant', r.id);
        if (!existing) {
          overlay.set('restaurant', r.id, { ...r, rev: 1 });
        } else if (!restaurantFactsEqual(existing, r)) {
          revisionsIncremented += 1;
          overlay.set('restaurant', r.id, { ...r, rev: existing.rev + 1 });
        }
      }
      for (const existing of overlay.values('restaurant')) {
        if (!incomingRestaurantIds.has(existing.id) && existing.active) {
          revisionsIncremented += 1;
          overlay.set('restaurant', existing.id, {
            ...existing,
            active: false,
            rev: existing.rev + 1
          });
        }
      }

      const incomingDishIds = new Set<string>();
      for (const d of batch.dishes) {
        incomingDishIds.add(d.id);
        const existing = overlay.get('dish', d.id);
        if (!existing) {
          overlay.set('dish', d.id, { ...d, rev: 1 });
        } else if (!dishFactsEqual(existing, d)) {
          revisionsIncremented += 1;
          overlay.set('dish', d.id, { ...d, rev: existing.rev + 1 });
        }
      }
      for (const existing of overlay.values('dish')) {
        if (!incomingDishIds.has(existing.id) && existing.active) {
          revisionsIncremented += 1;
          overlay.set('dish', existing.id, {
            ...existing,
            active: false,
            rev: existing.rev + 1
          });
        }
      }

      overlay.set('catalogueImport', batch.sourceRevision, {
        id: `import_${batch.sourceRevision}`,
        sourceRevision: batch.sourceRevision,
        fingerprints: {
          restaurants: batch.restaurantsFingerprint,
          dishes: batch.dishesFingerprint,
          combined: batch.combinedFingerprint
        },
        counts: {
          restaurants: batch.restaurants.length,
          dishes: batch.dishes.length,
          zeroSpiceDishes: batch.zeroSpiceCount
        },
        appliedAt: nowIso
      });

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
      const overlay = (tx as MemoryTransactionContext).overlay;
      const restaurants = overlay
        .values('restaurant')
        .filter((r) => r.active)
        .sort((a, b) => a.id.localeCompare(b.id));
      const dishes = overlay
        .values('dish')
        .filter((d) => d.active)
        .sort((a, b) => a.id.localeCompare(b.id));

      const countsByRest = new Map<string, number>();
      for (const r of restaurants) {
        countsByRest.set(r.id, 0);
      }
      const dishPaiseById: Record<string, number> = {};
      const preservedZeroSpiceIds: string[] = [];
      let emptyAllergenDishes = 0;

      for (const d of dishes) {
        countsByRest.set(d.restaurantId, (countsByRest.get(d.restaurantId) ?? 0) + 1);
        dishPaiseById[d.id] = d.unitPricePaise;
        if (d.spiceLevel === 0) {
          preservedZeroSpiceIds.push(d.id);
        }
        if (d.allergens.length === 0) {
          emptyAllergenDishes += 1;
        }
      }

      const restCounts = [...countsByRest.values()];
      const minDishesPerRestaurant = restCounts.length > 0 ? Math.min(...restCounts) : 0;
      const maxDishesPerRestaurant = restCounts.length > 0 ? Math.max(...restCounts) : 0;

      return {
        restaurants: restaurants.length,
        dishes: dishes.length,
        zeroSpiceDishes: preservedZeroSpiceIds.length,
        minDishesPerRestaurant,
        maxDishesPerRestaurant,
        restaurantIds: restaurants.map((r) => r.id),
        dishIds: dishes.map((d) => d.id),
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

    const cutoff24h = nowMs - 24 * 60 * 60 * 1000;
    const cutoff7d = nowMs - 7 * 24 * 60 * 60 * 1000;
    const cutoff30d = nowMs - 30 * 24 * 60 * 60 * 1000;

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

    const convIds = [...this.tables.conversation.keys()].sort();
    for (const convId of convIds) {
      const snapshotConv = this.tables.conversation.get(convId);
      if (!snapshotConv) continue;

      const isIdleOrExpired =
        Date.parse(snapshotConv.expiresAt) <= nowMs ||
        Date.parse(snapshotConv.updatedAt) <= cutoff24h;
      if (!isIdleOrExpired) continue;

      await this.withTransaction([`owner:${snapshotConv.owner}`, `conv:${convId}`], async (tx) => {
        const overlay = (tx as MemoryTransactionContext).overlay;
        const conv = overlay.get('conversation', convId);
        if (!conv) return;

        const turns = overlay
          .values('turn')
          .filter((t) => t.conversationId === convId)
          .sort((a, b) => a.ordinal - b.ordinal);
        const questions = overlay
          .values('question')
          .filter((q) => q.conversationId === convId);
        const approvals = overlay.values('approval');

        const referencedTurnIds = new Set<string>();
        for (const q of questions) {
          if (q.answerTurnId) {
            referencedTurnIds.add(q.answerTurnId);
          }
        }
        for (const a of approvals) {
          if (a.evidenceKind === 'USER_TURN') {
            referencedTurnIds.add(a.evidenceRef);
          }
        }

        let didScrub =
          conv.taskContext !== null ||
          conv.references !== null ||
          conv.currentTurnId !== null ||
          conv.currentQuestionId !== null ||
          conv.pendingPreviewId !== null ||
          conv.pendingKind !== null;

        for (const t of turns) {
          const needsReconciliation =
            t.checkoutState === 'PENDING' ||
            t.checkoutState === 'AWAITING_NEXT' ||
            t.checkoutState === 'UNKNOWN';
          const keepTurn =
            needsReconciliation ||
            t.checkoutState === 'PLACED' ||
            referencedTurnIds.has(t.id);

          if (keepTurn) {
            if (needsReconciliation) {
              scrub.reconciliationRefsRetained += 1;
            }
            if (t.inputText !== null || t.displayResult !== null || t.toolSummary !== null) {
              didScrub = true;
              overlay.set('turn', t.id, {
                ...t,
                inputText: null,
                displayResult: null,
                toolSummary: null
              });
            }
          } else {
            didScrub = true;
            overlay.delete('turn', t.id);
            scrub.turnsDeleted += 1;
          }
        }

        const expiredAt = Date.parse(conv.expiresAt) <= nowMs ? conv.expiresAt : nowIso;
        overlay.set('conversation', conv.id, {
          ...conv,
          currentTurnId: null,
          currentQuestionId: null,
          pendingKind: null,
          pendingPreviewId: null,
          pendingCartId: null,
          expectedCartRev: null,
          references: null,
          taskContext: null,
          expiresAt: expiredAt
        });

        if (didScrub) {
          scrub.conversationsScrubbed += 1;
        }
      });
    }

    const accountIds = [...this.tables.account.keys()].sort();
    for (const owner of accountIds) {
      await this.withTransaction([`owner:${owner}`], async (tx) => {
        const overlay = (tx as MemoryTransactionContext).overlay;
        const account = overlay.get('account', owner);
        if (!account) return;

        const purchases = overlay.values('purchase').filter((p) => p.owner === owner);
        const orderEvents = overlay.values('orderEvent');
        const conversations = overlay.values('conversation').filter((c) => c.owner === owner);
        const carts = overlay.values('cart').filter((c) => c.owner === owner);
        const credentials = overlay.values('credential').filter((c) => c.owner === owner);

        const hasLiveOrder = purchases.some(
          (p) => p.state !== 'DELIVERED' && p.state !== 'CANCELLED'
        );

        const lastActivityMs = computeOwnerLastActivityMs(
          account,
          conversations,
          carts,
          purchases,
          orderEvents
        );

        if (account.kind === 'EVAL') {
          const purgeDue =
            (account.purgeAfter !== null && Date.parse(account.purgeAfter) <= nowMs) ||
            lastActivityMs <= cutoff7d;
          if (!purgeDue) return;

          if (hasLiveOrder) {
            purge.liveOrderGroupsDeferred += 1;
            return;
          }

          this.purgeEntireOwnerInOrder(overlay, owner);
          purge.evalAccountsPurged += 1;
          return;
        }

        // MEMBER account: purge terminal order groups older than 30 days
        const terminalOldPurchases = purchases.filter((p) => {
          if (p.state !== 'DELIVERED' && p.state !== 'CANCELLED') {
            return false;
          }
          const latestEventMs = latestPurchaseActivityMs(p, orderEvents);
          return latestEventMs <= cutoff30d;
        });

        for (const p of terminalOldPurchases) {
          const cart = overlay.get('cart', p.cartId);
          if (cart && cart.state === 'ACTIVE') {
            continue;
          }
          this.purgeOrderGroupInOrder(overlay, owner, p);
          purge.memberOrdersPurged += 1;
        }

        const remainingPurchases = overlay.values('purchase').filter((p) => p.owner === owner);
        const remainingLive = remainingPurchases.some(
          (p) => p.state !== 'DELIVERED' && p.state !== 'CANCELLED'
        );
        const hasActiveCredential = credentials.some(
          (c) => c.revokedAt === null && Date.parse(c.expiresAt) > nowMs
        );
        const hasActiveCart = overlay
          .values('cart')
          .some((c) => c.owner === owner && c.state === 'ACTIVE');

        if (lastActivityMs <= cutoff30d) {
          if (remainingLive) {
            purge.liveOrderGroupsDeferred += 1;
          } else if (
            remainingPurchases.length === 0 &&
            !hasActiveCredential &&
            !hasActiveCart
          ) {
            this.purgeEntireOwnerInOrder(overlay, owner);
            purge.memberAccountsPurged += 1;
          }
        }
      });
    }

    return { scrub, purge };
  }

  private purgeOrderGroupInOrder(overlay: TxOverlay, owner: string, purchase: PurchaseRecord): void {
    // 1. Clear optional pointers referencing this purchase/preview/questions/turns
    for (const conv of overlay.values('conversation')) {
      if (conv.owner !== owner) continue;
      if (conv.pendingPreviewId === purchase.previewId || conv.pendingCartId === purchase.cartId) {
        overlay.set('conversation', conv.id, {
          ...conv,
          currentTurnId: null,
          currentQuestionId: null,
          pendingKind: null,
          pendingPreviewId: null,
          pendingCartId: null,
          expectedCartRev: null
        });
      }
    }

    const previewQuestions = overlay
      .values('question')
      .filter((q) => q.previewId === purchase.previewId);
    const previewQuestionIds = new Set(previewQuestions.map((q) => q.id));

    for (const turn of overlay.values('turn')) {
      if (turn.owner !== owner) continue;
      const matchesPurchaseOrPreview =
        turn.resultingOrderId === purchase.id || turn.attemptedPreviewId === purchase.previewId;
      const matchesQuestion =
        turn.submittedQuestionId !== null && previewQuestionIds.has(turn.submittedQuestionId);
      if (matchesPurchaseOrPreview || matchesQuestion) {
        overlay.set('turn', turn.id, {
          ...turn,
          resultingOrderId: matchesPurchaseOrPreview ? null : turn.resultingOrderId,
          attemptedPreviewId: matchesPurchaseOrPreview ? null : turn.attemptedPreviewId,
          submittedQuestionId: null
        });
      }
    }

    for (const q of previewQuestions) {
      if (q.answerTurnId !== null) {
        overlay.set('question', q.id, { ...q, answerTurnId: null });
      }
    }

    // 2. Delete order events, purchase lines, purchase
    for (const ev of overlay.values('orderEvent')) {
      if (ev.purchaseId === purchase.id) {
        overlay.delete('orderEvent', `${ev.purchaseId}::${ev.seq}`);
      }
    }
    for (const pl of overlay.values('purchaseLine')) {
      if (pl.purchaseId === purchase.id) {
        overlay.delete('purchaseLine', `${pl.purchaseId}::${pl.lineNo}`);
      }
    }
    overlay.delete('purchase', purchase.id);

    // 3. Delete approvals, questions, previews, cart_lines, cart for this closed group
    for (const a of overlay.values('approval')) {
      if (a.previewId === purchase.previewId) {
        overlay.delete('approval', `${a.previewId}::${a.step}`);
      }
    }
    for (const q of previewQuestions) {
      overlay.delete('question', q.id);
    }

    const previewStillReferenced =
      overlay.values('purchase').some((p) => p.previewId === purchase.previewId) ||
      overlay.values('turn').some((t) => t.attemptedPreviewId === purchase.previewId);
    if (!previewStillReferenced) {
      overlay.delete('preview', purchase.previewId);
    }

    const cartStillReferenced =
      overlay.values('purchase').some((p) => p.cartId === purchase.cartId) ||
      overlay.values('preview').some((pr) => pr.cartId === purchase.cartId);
    if (!cartStillReferenced) {
      for (const cl of overlay.values('cartLine')) {
        if (cl.cartId === purchase.cartId) {
          overlay.delete('cartLine', `${cl.cartId}::${cl.dishId}`);
        }
      }
      overlay.delete('cart', purchase.cartId);
    }
  }

  private purgeEntireOwnerInOrder(overlay: TxOverlay, owner: string): void {
    // 1. Clear optional pointers first
    for (const conv of overlay.values('conversation')) {
      if (conv.owner === owner) {
        overlay.set('conversation', conv.id, {
          ...conv,
          currentTurnId: null,
          currentQuestionId: null,
          pendingKind: null,
          pendingPreviewId: null,
          pendingCartId: null,
          expectedCartRev: null
        });
      }
    }
    for (const cred of overlay.values('credential')) {
      if (cred.owner === owner) {
        overlay.set('credential', cred.id, {
          ...cred,
          parentSessionId: null,
          evalConversationId: null
        });
      }
    }
    for (const turn of overlay.values('turn')) {
      if (turn.owner === owner) {
        overlay.set('turn', turn.id, {
          ...turn,
          resultingOrderId: null,
          submittedQuestionId: null,
          attemptedPreviewId: null
        });
      }
    }
    for (const q of overlay.values('question')) {
      if (q.owner === owner && q.answerTurnId !== null) {
        overlay.set('question', q.id, { ...q, answerTurnId: null });
      }
    }

    // 2. Delete receipts, order events, purchase lines, purchases
    for (const r of overlay.values('receipt')) {
      if (r.owner === owner) {
        overlay.delete('receipt', `${r.owner}::${r.operation}::${r.requestKey}`);
      }
    }
    const ownedPurchaseIds = new Set(
      overlay
        .values('purchase')
        .filter((p) => p.owner === owner)
        .map((p) => p.id)
    );
    for (const ev of overlay.values('orderEvent')) {
      if (ownedPurchaseIds.has(ev.purchaseId)) {
        overlay.delete('orderEvent', `${ev.purchaseId}::${ev.seq}`);
      }
    }
    for (const pl of overlay.values('purchaseLine')) {
      if (ownedPurchaseIds.has(pl.purchaseId)) {
        overlay.delete('purchaseLine', `${pl.purchaseId}::${pl.lineNo}`);
      }
    }
    for (const pid of ownedPurchaseIds) {
      overlay.delete('purchase', pid);
    }

    // 3. Delete approvals, questions, turns, previews
    const ownedPreviewIds = new Set(
      overlay
        .values('preview')
        .filter((p) => p.owner === owner)
        .map((p) => p.id)
    );
    for (const a of overlay.values('approval')) {
      if (ownedPreviewIds.has(a.previewId)) {
        overlay.delete('approval', `${a.previewId}::${a.step}`);
      }
    }
    for (const q of overlay.values('question')) {
      if (q.owner === owner) {
        overlay.delete('question', q.id);
      }
    }
    for (const t of overlay.values('turn')) {
      if (t.owner === owner) {
        overlay.delete('turn', t.id);
      }
    }
    for (const pid of ownedPreviewIds) {
      overlay.delete('preview', pid);
    }

    // 4. Delete cart lines and carts
    const ownedCartIds = new Set(
      overlay
        .values('cart')
        .filter((c) => c.owner === owner)
        .map((c) => c.id)
    );
    for (const cl of overlay.values('cartLine')) {
      if (ownedCartIds.has(cl.cartId)) {
        overlay.delete('cartLine', `${cl.cartId}::${cl.dishId}`);
      }
    }
    for (const cid of ownedCartIds) {
      overlay.delete('cart', cid);
    }

    // 5. Delete child credentials before parent sessions, then conversations
    const ownedCreds = overlay.values('credential').filter((c) => c.owner === owner);
    for (const c of ownedCreds) {
      if (c.clientKind !== 'BROWSER') {
        overlay.delete('credential', c.id);
      }
    }
    for (const c of ownedCreds) {
      if (c.clientKind === 'BROWSER') {
        overlay.delete('credential', c.id);
      }
    }
    for (const conv of overlay.values('conversation')) {
      if (conv.owner === owner) {
        overlay.delete('conversation', conv.id);
      }
    }

    // 6. Delete profile and account last
    overlay.delete('profile', owner);
    overlay.delete('account', owner);
  }

  async inspectConversationForTest(
    conversationId: string
  ): Promise<ConversationRetentionSnapshot | null> {
    return this.read(async (tx) => {
      const overlay = (tx as MemoryTransactionContext).overlay;
      const conv = overlay.get('conversation', conversationId);
      if (!conv) return null;

      const turns = overlay
        .values('turn')
        .filter((t) => t.conversationId === conversationId)
        .sort((a, b) => a.ordinal - b.ordinal);

      const refMs =
        this.lastRetentionNowIso !== null ? Date.parse(this.lastRetentionNowIso) : Date.now();
      const expired = Date.parse(conv.expiresAt) <= refMs;

      const latestWithInput = [...turns].reverse().find((t) => t.inputText !== null);
      const latestWithDisplay = [...turns].reverse().find((t) => t.displayResult !== null);
      const latestWithTool = [...turns].reverse().find((t) => t.toolSummary !== null);

      return {
        conversationId: conv.id,
        owner: conv.owner,
        expired,
        inputText: latestWithInput?.inputText ?? null,
        displayResult: latestWithDisplay?.displayResult ?? null,
        toolSummary: latestWithTool?.toolSummary ?? null,
        taskContext: conv.taskContext,
        references: conv.references,
        turns: turns.map((t) => ({
          turnId: t.id,
          checkoutState: t.checkoutState,
          attemptedPreviewId: t.attemptedPreviewId,
          submittedQuestionId: t.submittedQuestionId,
          inputFingerprint: t.inputFingerprint,
          resultingOrderId: t.resultingOrderId,
          inputText: t.inputText,
          displayResult: t.displayResult,
          toolSummary: t.toolSummary
        }))
      };
    });
  }

  async accountExistsForTest(owner: string): Promise<boolean> {
    return this.read(async (tx) => (await tx.getAccountById(owner)) !== null);
  }

  async purchaseExistsForTest(purchaseId: string): Promise<boolean> {
    return this.read(async (tx) => {
      const overlay = (tx as MemoryTransactionContext).overlay;
      return overlay.get('purchase', purchaseId) !== null;
    });
  }

  // Test fixture helpers using transactional overlay (preserving all invariants)
  async seedFixtureBundleForTest(bundle: {
    accounts?: AccountRecord[];
    profiles?: ProfileRecord[];
    credentials?: CredentialRecord[];
    carts?: CartRecord[];
    cartLines?: CartLineRecord[];
    conversations?: ConversationRecord[];
    previews?: PreviewRecord[];
    questions?: QuestionRecord[];
    turns?: TurnRecord[];
    approvals?: ApprovalRecord[];
    receipts?: ReceiptRecord[];
    purchases?: PurchaseRecord[];
    purchaseLines?: PurchaseLineRecord[];
    orderEvents?: OrderEventRecord[];
  }): Promise<void> {
    const owners = new Set<string>();
    for (const a of bundle.accounts ?? []) owners.add(`owner:${a.id}`);
    for (const p of bundle.profiles ?? []) owners.add(`owner:${p.owner}`);
    for (const c of bundle.carts ?? []) owners.add(`owner:${c.owner}`);
    for (const conv of bundle.conversations ?? []) owners.add(`owner:${conv.owner}`);

    await this.withTransaction([...owners], async (tx) => {
      const overlay = (tx as MemoryTransactionContext).overlay;
      for (const a of bundle.accounts ?? []) {
        await tx.insertAccount(a);
      }
      for (const p of bundle.profiles ?? []) {
        await tx.upsertProfile(p);
      }
      for (const c of bundle.carts ?? []) {
        if (c.state === 'ACTIVE') {
          const existingActive = overlay
            .values('cart')
            .find((other) => other.owner === c.owner && other.state === 'ACTIVE');
          if (existingActive) {
            throw new DomainError('REQUEST_CONFLICT', 'Only one ACTIVE cart per owner');
          }
        }
        overlay.set('cart', c.id, c);
      }
      for (const cl of bundle.cartLines ?? []) {
        overlay.set('cartLine', `${cl.cartId}::${cl.dishId}`, cl);
      }
      for (const conv of bundle.conversations ?? []) {
        overlay.set('conversation', conv.id, {
          ...conv,
          currentTurnId: null,
          currentQuestionId: null,
          pendingPreviewId: null
        });
      }
      for (const cred of bundle.credentials ?? []) {
        await tx.insertCredential(cred);
      }
      for (const pr of bundle.previews ?? []) {
        overlay.set('preview', pr.id, pr);
      }
      for (const q of bundle.questions ?? []) {
        overlay.set('question', q.id, { ...q, answerTurnId: null });
      }
      for (const t of bundle.turns ?? []) {
        overlay.set('turn', t.id, { ...t, resultingOrderId: null });
      }
      for (const q of bundle.questions ?? []) {
        if (q.answerTurnId !== null) {
          overlay.set('question', q.id, q);
        }
      }
      for (const ap of bundle.approvals ?? []) {
        overlay.set('approval', `${ap.previewId}::${ap.step}`, ap);
      }
      for (const rec of bundle.receipts ?? []) {
        overlay.set('receipt', `${rec.owner}::${rec.operation}::${rec.requestKey}`, rec);
      }
      for (const pur of bundle.purchases ?? []) {
        overlay.set('purchase', pur.id, pur);
      }
      for (const pl of bundle.purchaseLines ?? []) {
        overlay.set('purchaseLine', `${pl.purchaseId}::${pl.lineNo}`, pl);
      }
      for (const ev of bundle.orderEvents ?? []) {
        overlay.set('orderEvent', `${ev.purchaseId}::${ev.seq}`, ev);
      }
      for (const t of bundle.turns ?? []) {
        if (t.resultingOrderId !== null) {
          overlay.set('turn', t.id, t);
        }
      }
      for (const conv of bundle.conversations ?? []) {
        overlay.set('conversation', conv.id, conv);
      }
    });
  }

  async close(): Promise<void> {
    // No external pool to close
  }
}

function latestPurchaseActivityMs(p: PurchaseRecord, events: OrderEventRecord[]): number {
  let maxMs = Date.parse(p.placedAt);
  for (const ev of events) {
    if (ev.purchaseId === p.id) {
      const evMs = Date.parse(ev.occurredAt);
      if (evMs > maxMs) {
        maxMs = evMs;
      }
    }
  }
  return maxMs;
}

function computeOwnerLastActivityMs(
  account: AccountRecord,
  conversations: ConversationRecord[],
  carts: CartRecord[],
  purchases: PurchaseRecord[],
  events: OrderEventRecord[]
): number {
  let maxMs = Date.parse(account.updatedAt);
  for (const c of conversations) {
    maxMs = Math.max(maxMs, Date.parse(c.updatedAt));
  }
  for (const c of carts) {
    maxMs = Math.max(maxMs, Date.parse(c.updatedAt));
  }
  for (const p of purchases) {
    maxMs = Math.max(maxMs, latestPurchaseActivityMs(p, events));
  }
  return maxMs;
}

export function createMemoryDatabase(): MemoryDatabaseStore {
  return new MemoryDatabaseStore();
}
