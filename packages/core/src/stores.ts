import type {
  CanonicalAllergen,
  CITIES,
  DIETS,
  VEG_TYPES
} from '../../contracts/src/index.js';
import type { ActorChannel } from './ports.js';

export type City = (typeof CITIES)[number];
export type Diet = (typeof DIETS)[number];
export type VegType = (typeof VEG_TYPES)[number];

export interface AccountRecord {
  id: string;
  kind: 'MEMBER' | 'EVAL';
  issuer: string | null;
  subject: string | null;
  state: 'ACTIVE' | 'DISABLED';
  purgeAfter: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CredentialRecord {
  id: string;
  owner: string;
  digest: string;
  audience: string;
  clientKind: ActorChannel;
  parentSessionId: string | null;
  evalConversationId: string | null;
  csrfToken: string | null;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface ProfileRecord {
  owner: string;
  rev: number;
  onboarded: boolean;
  diet: Diet | null;
  allergens: CanonicalAllergen[];
  city: City | null;
  addressLabel: string | null;
  lat: number | null;
  lng: number | null;
  locationKind: 'UNSET' | 'USER' | 'SIMULATED';
  defaultBudgetPaise: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface RestaurantRecord {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
  active: boolean;
  rev: number;
}

export interface DishRecord {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: CanonicalAllergen[];
  unitPricePaise: number;
  prepMinutes: number;
  rating: number;
  active: boolean;
  rev: number;
}

export interface RawSeedRestaurant {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface RawSeedDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface SeedCatalogueResult {
  sourceRevision: string;
  restaurantsUpserted: number;
  dishesUpserted: number;
  zeroSpiceDishes: number;
  revisionsIncremented: number;
  importApplied: boolean;
}

export interface CartRecord {
  id: string;
  owner: string;
  state: 'ACTIVE' | 'PURCHASED' | 'ABANDONED';
  rev: number;
  restaurantId: string | null;
  constraints: Record<string, unknown>;
  validationState: 'CURRENT' | 'REVIEW';
  checkedProfileRev: number;
  createdAt: string;
  updatedAt: string;
}

export interface CartLineRecord {
  cartId: string;
  restaurantId: string;
  dishId: string;
  quantity: number;
}

export type PreviewStage =
  | 'NEED_BUDGET'
  | 'NEED_NORMAL'
  | 'NEED_HIGH'
  | 'CONSUMED'
  | 'DECLINED'
  | 'INVALID';

export interface PreviewRecord {
  id: string;
  owner: string;
  cartId: string;
  cartRev: number;
  profileRev: number;
  restaurantId: string;
  restaurantRev: number;
  policyRev: string;
  origin: 'GENIE' | 'EXTERNAL';
  conversationId: string | null;
  stage: PreviewStage;
  issuedAt: string;
  expiresAt: string;
  subtotal: number;
  fees: number;
  total: number;
  etaMinutes: number;
  snapshot: Record<string, unknown>;
  challengeDigest: string | null;
  challengeExpiresAt: string | null;
}

export type QuestionStep = 'BUDGET' | 'NORMAL' | 'HIGH';
export type QuestionStatus = 'PENDING' | 'DISPLAYED' | 'ANSWERED' | 'VOID';

export interface QuestionRecord {
  id: string;
  owner: string;
  conversationId: string;
  previewId: string;
  step: QuestionStep;
  displayedAt: string | null;
  expiresAt: string;
  status: QuestionStatus;
  answerTurnId: string | null;
  createdAt: string;
}

export interface ApprovalRecord {
  previewId: string;
  questionId: string | null;
  step: QuestionStep;
  evidenceKind: 'USER_TURN' | 'CLIENT_ATTESTATION';
  evidenceRef: string;
  recordedAt: string;
}

export interface ReceiptRecord {
  owner: string;
  origin: ActorChannel;
  operation: string;
  requestKey: string;
  payloadDigest: string;
  resourceId: string | null;
  outcomeCode: string;
  safeResult: unknown;
  expiresAt: string;
  createdAt: string;
}

export type OrderState =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface PurchaseRecord {
  id: string;
  owner: string;
  cartId: string;
  cartRev: number;
  previewId: string;
  restaurantId: string;
  restaurantName: string;
  addressSnapshot: Record<string, unknown>;
  subtotal: number;
  fees: number;
  total: number;
  etaMinutes: number;
  placedAt: string;
  state: OrderState;
  seq: number;
  nextDueAt: string | null;
}

export interface PurchaseLineRecord {
  purchaseId: string;
  lineNo: number;
  sourceDishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  foodFacts: Record<string, unknown>;
}

export interface OrderEventRecord {
  purchaseId: string;
  seq: number;
  state: OrderState;
  occurredAt: string;
  cause: 'PLACE' | 'SIMULATE' | 'CANCEL';
}

export interface ConversationRecord {
  id: string;
  owner: string;
  rev: number;
  currentTurnId: string | null;
  currentQuestionId: string | null;
  pendingKind: string | null;
  pendingPreviewId: string | null;
  pendingCartId: string | null;
  expectedCartRev: number | null;
  references: unknown | null;
  taskContext: unknown | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export type TurnCheckoutState =
  | 'PENDING'
  | 'AWAITING_NEXT'
  | 'UNKNOWN'
  | 'PLACED'
  | 'RESOLVED';

export type TurnState = 'RECEIVED' | 'RUNNING' | 'COMPLETE' | 'FAILED' | 'SUPERSEDED';

export interface TurnRecord {
  id: string;
  owner: string;
  conversationId: string;
  ordinal: number;
  clientTurnKey: string;
  submittedQuestionId: string | null;
  inputFingerprint: string;
  attemptedPreviewId: string | null;
  checkoutState: TurnCheckoutState | null;
  resultingOrderId: string | null;
  state: TurnState;
  inputText: string | null;
  displayResult: unknown | null;
  toolSummary: unknown | null;
  leaseUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TransactionContext {
  getAccountById(owner: string): Promise<AccountRecord | null>;
  getAccountByIssuerSubject(issuer: string, subject: string): Promise<AccountRecord | null>;
  insertAccount(account: AccountRecord): Promise<void>;
  getProfileByOwner(owner: string): Promise<ProfileRecord | null>;
  upsertProfile(profile: ProfileRecord, expectedRev?: number): Promise<ProfileRecord>;
  getCredentialByDigest(digest: string): Promise<CredentialRecord | null>;
  getCredentialById(owner: string, credentialId: string): Promise<CredentialRecord | null>;
  insertCredential(credential: CredentialRecord): Promise<void>;
  revokeCredentialById(owner: string, credentialId: string, revokedAt: string): Promise<boolean>;
  revokeSessionChildren(owner: string, parentSessionId: string, revokedAt: string): Promise<void>;
  getCityMean(city: City): Promise<{ lat: number; lng: number } | null>;
  listRestaurantsByCity(city: City, options?: { openOnly?: boolean }): Promise<RestaurantRecord[]>;
  getRestaurantById(restaurantId: string): Promise<RestaurantRecord | null>;
  listDishesByRestaurant(restaurantId: string): Promise<DishRecord[]>;
  getDishById(dishId: string): Promise<DishRecord | null>;

  // Cart
  getActiveCartByOwner(owner: string): Promise<CartRecord | null>;
  getCartById(owner: string, cartId: string): Promise<CartRecord | null>;
  insertCart(cart: CartRecord): Promise<void>;
  updateCart(cart: CartRecord): Promise<void>;
  listCartLines(cartId: string): Promise<CartLineRecord[]>;
  clearCartLines(cartId: string): Promise<void>;
  insertCartLines(lines: CartLineRecord[]): Promise<void>;

  // Preview & Approval
  getPreviewById(owner: string, previewId: string): Promise<PreviewRecord | null>;
  listPreviewsByCart(owner: string, cartId: string, cartRev?: number): Promise<PreviewRecord[]>;
  insertPreview(preview: PreviewRecord): Promise<void>;
  updatePreview(preview: PreviewRecord): Promise<void>;
  listApprovalsByPreview(previewId: string): Promise<ApprovalRecord[]>;
  insertApproval(approval: ApprovalRecord): Promise<void>;

  // Receipt
  getReceipt(owner: string, operation: string, requestKey: string): Promise<ReceiptRecord | null>;
  upsertReceipt(receipt: ReceiptRecord): Promise<void>;

  // Purchase & OrderEvent
  getPurchaseById(owner: string, purchaseId: string): Promise<PurchaseRecord | null>;
  getPurchaseByIdInternal(purchaseId: string): Promise<PurchaseRecord | null>;
  getPurchaseByPreviewId(owner: string, previewId: string): Promise<PurchaseRecord | null>;
  getPurchaseByCartId(owner: string, cartId: string): Promise<PurchaseRecord | null>;
  insertPurchase(purchase: PurchaseRecord): Promise<void>;
  updatePurchase(purchase: PurchaseRecord): Promise<void>;
  listPurchaseLines(purchaseId: string): Promise<PurchaseLineRecord[]>;
  insertPurchaseLines(lines: PurchaseLineRecord[]): Promise<void>;
  listOrderEvents(purchaseId: string, afterSeq?: number): Promise<OrderEventRecord[]>;
  insertOrderEvent(event: OrderEventRecord): Promise<void>;
  listDuePurchaseIds(
    nowIso: string,
    limit: number
  ): Promise<Array<{ id: string; owner: string; seq: number; nextDueAt: string }>>;

  // Conversation, Question, Turn
  getConversationById(owner: string, conversationId: string): Promise<ConversationRecord | null>;
  insertConversation(conversation: ConversationRecord): Promise<void>;
  updateConversation(conversation: ConversationRecord): Promise<void>;
  getQuestionById(owner: string, questionId: string): Promise<QuestionRecord | null>;
  getActiveQuestionByConversation(
    owner: string,
    conversationId: string
  ): Promise<QuestionRecord | null>;
  insertQuestion(question: QuestionRecord): Promise<void>;
  updateQuestion(question: QuestionRecord): Promise<void>;
  getTurnById(owner: string, turnId: string): Promise<TurnRecord | null>;
  getTurnByClientKey(conversationId: string, clientTurnKey: string): Promise<TurnRecord | null>;
  listTurnsByConversation(owner: string, conversationId: string): Promise<TurnRecord[]>;
  insertTurn(turn: TurnRecord): Promise<void>;
  updateTurn(turn: TurnRecord): Promise<void>;
}

export interface DatabaseStore {
  withTransaction<T>(
    lockKeys: string[],
    fn: (tx: TransactionContext) => Promise<T>
  ): Promise<T>;
  read<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T>;
  seedCatalogue(input: {
    sourceRevision: string;
    restaurants: RawSeedRestaurant[];
    dishes: RawSeedDish[];
  }): Promise<SeedCatalogueResult>;
  close(): Promise<void>;
}
