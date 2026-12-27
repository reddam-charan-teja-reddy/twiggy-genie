import type { CanonicalAllergen } from '../../contracts/src/index.js';
import type {
  AccountRecord,
  ActorChannel,
  ApprovalRecord,
  CartLineRecord,
  CartRecord,
  City,
  ConversationRecord,
  CredentialRecord,
  DatabaseStore,
  Diet,
  DishRecord,
  OrderEventRecord,
  OrderState,
  PreviewRecord,
  PreviewStage,
  ProfileRecord,
  PurchaseLineRecord,
  PurchaseRecord,
  QuestionRecord,
  QuestionStatus,
  QuestionStep,
  RawSeedDish,
  RawSeedRestaurant,
  ReceiptRecord,
  RestaurantRecord,
  SeedCatalogueResult,
  TransactionContext,
  TurnCheckoutState,
  TurnRecord,
  TurnState,
  VegType
} from '../../core/src/index.js';

export type {
  AccountRecord,
  ActorChannel,
  ApprovalRecord,
  CartLineRecord,
  CartRecord,
  City,
  ConversationRecord,
  CredentialRecord,
  DatabaseStore,
  Diet,
  DishRecord,
  OrderEventRecord,
  OrderState,
  PreviewRecord,
  PreviewStage,
  ProfileRecord,
  PurchaseLineRecord,
  PurchaseRecord,
  QuestionRecord,
  QuestionStatus,
  QuestionStep,
  RawSeedDish,
  RawSeedRestaurant,
  ReceiptRecord,
  RestaurantRecord,
  SeedCatalogueResult,
  TransactionContext,
  TurnCheckoutState,
  TurnRecord,
  TurnState,
  VegType
};

export interface CatalogueImportRecord {
  id: string;
  sourceRevision: string;
  fingerprints: Record<string, string>;
  counts: Record<string, number>;
  appliedAt: string;
}

export interface SeedSummary {
  sourceRevision: string;
  restaurantsUpserted: number;
  dishesUpserted: number;
  zeroSpiceDishes: number;
  revisionsIncremented: number;
  importApplied: boolean;
}

export interface SimulatedProfileDestination {
  owner: string;
  city: City;
  lat: number;
  lng: number;
  locationKind: 'UNSET' | 'USER' | 'SIMULATED';
  profileRev: number;
}

export interface ScrubReport {
  conversationsScrubbed: number;
  reconciliationRefsRetained: number;
  turnsDeleted: number;
}

export interface PurgeReport {
  evalAccountsPurged: number;
  memberOrdersPurged: number;
  memberAccountsPurged: number;
  liveOrderGroupsDeferred: number;
}

export interface ConversationRetentionSnapshot {
  conversationId: string;
  owner: string;
  expired: boolean;
  inputText: string | null;
  displayResult: unknown | null;
  toolSummary: unknown | null;
  taskContext: unknown | null;
  references: unknown | null;
  turns: Array<{
    turnId: string;
    checkoutState: TurnCheckoutState | null;
    attemptedPreviewId: string | null;
    submittedQuestionId: string | null;
    inputFingerprint: string;
    resultingOrderId: string | null;
    inputText: string | null;
    displayResult: unknown | null;
    toolSummary: unknown | null;
  }>;
}

export interface CatalogueCountsReport {
  restaurants: number;
  dishes: number;
  zeroSpiceDishes: number;
  minDishesPerRestaurant: number;
  maxDishesPerRestaurant: number;
  restaurantIds: string[];
  dishIds: string[];
  dishPaiseById: Record<string, number>;
  emptyAllergenDishes: number;
  preservedZeroSpiceIds: string[];
}

export interface DbStoreContract extends DatabaseStore {
  applyMigrations(migrationsDir: string): Promise<{ appliedFiles: string[] }>;
  seedCatalogue(input: {
    sourceRevision: string;
    restaurants: RawSeedRestaurant[];
    dishes: RawSeedDish[];
  }): Promise<SeedSummary>;
  countCatalogueRows(): Promise<CatalogueCountsReport>;
  createSimulatedEvalProfile(input: {
    owner: string;
    city: City;
    diet: Diet;
    allergens: CanonicalAllergen[];
    budgetPaise: number;
  }): Promise<SimulatedProfileDestination>;
  getProfileDestination(owner: string): Promise<SimulatedProfileDestination>;
  runRetentionCleanup(nowIso: string): Promise<{
    scrub: ScrubReport;
    purge: PurgeReport;
  }>;
  inspectConversationForTest(conversationId: string): Promise<ConversationRetentionSnapshot | null>;
  accountExistsForTest(owner: string): Promise<boolean>;
  purchaseExistsForTest(purchaseId: string): Promise<boolean>;
}
