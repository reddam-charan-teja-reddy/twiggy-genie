import {
  ALLERGEN_ALIASES,
  ConversationSchema,
  DisplayedSchema,
  NewConversationSchema,
  ProposalSchema,
  PublicQuoteSchema,
  TurnEventSchema,
  TurnSchema,
  type Cart,
  type Conversation,
  type Decision,
  type Destination,
  type Dish,
  type DisplayedResponse,
  type Edit,
  type NewConversationResponse,
  type Order,
  type Proposal,
  type PublicQuote,
  type Question,
  type Restaurant,
  type Task,
  type Turn,
  type TurnEvent
} from '../../contracts/src/index.js';
import {
  DomainError,
  sha256Hex,
  toErrorEnvelope,
  type Actor,
  type Clock,
  type ConversationRecord,
  type DatabaseStore,
  type GenieControllerPort,
  type IdGenerator,
  type Logger,
  type ModelInterpreterPort,
  type PreviewRecord,
  type QuestionRecord,
  type TurnRecord
} from '../../core/src/index.js';
import type { IdentityService } from '../../identity/src/index.js';
import {
  DeterministicModelInterpreter,
  extractDeterministicAnalysis,
  verifyProposalGrounding
} from './interpreter.js';
import { GenieMcpSession, type GenieToolTraceEntry } from './mcp-client.js';

const CONVERSATION_TTL_MS = 24 * 60 * 60 * 1000;
const TURN_LEASE_MS = 45_000;

export interface DisplayedOptionRef {
  readonly option_id: string;
  readonly restaurant: Restaurant;
  readonly dish: Dish;
}

interface StoredConversationRefs {
  displayedOptions?: DisplayedOptionRef[];
  optionQuantity?: number;
  lastRestaurantId?: string;
  pendingSwap?: {
    oldDishId: string;
    newDishId: string;
    newDishName: string;
    quantity: number;
  };
  pendingSwitch?: {
    dishId: string;
    quantity: number;
  };
}

interface ChallengeSlot {
  readonly owner: string;
  readonly conversationId: string;
  readonly previewId: string;
  readonly step: 'NORMAL' | 'HIGH';
  readonly challenge: string;
  readonly expiresAt: string;
}

export interface GenieTurnMetrics {
  readonly owner: string;
  readonly conversationId: string;
  readonly turnId: string;
  readonly latencyMs: number;
  readonly toolCalls: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedTokens: number | null;
  readonly violations: string[];
  readonly status: 'complete' | 'waiting' | 'failed';
}

export interface GenieServiceDeps {
  db: DatabaseStore;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  identityService: IdentityService;
  getMcpUrl: () => Promise<string>;
  modelInterpreter?: ModelInterpreterPort;
  onTurnMetrics?: (metrics: GenieTurnMetrics) => void;
}

function mergeTasks(base: Task | null | undefined, delta: Task | null | undefined): Task {
  const out: Task = { ...(base ?? {}) };
  if (!delta) return out;

  if (delta.exclude_allergens && delta.exclude_allergens.length > 0) {
    const merged = new Set([...(out.exclude_allergens ?? []), ...delta.exclude_allergens]);
    out.exclude_allergens = [...merged].sort();
  }
  if (delta.diet !== undefined) {
    // Task can only tighten; if existing is jain, keep jain
    if (out.diet === 'jain' || delta.diet === 'jain') {
      out.diet = 'jain';
    } else if (out.diet === 'veg' || delta.diet === 'veg') {
      out.diet = 'veg';
    } else {
      out.diet = delta.diet;
    }
  }
  if (delta.max_total !== undefined) {
    out.max_total = delta.max_total;
    if (delta.exclusive !== undefined) {
      out.exclusive = delta.exclusive;
    } else if (out.exclusive === undefined) {
      out.exclusive = false;
    }
  }
  if (delta.max_eta !== undefined) {
    out.max_eta = delta.max_eta;
  }
  if (delta.min_spice !== undefined) {
    out.min_spice = delta.min_spice;
  }
  if (delta.max_spice !== undefined) {
    out.max_spice = delta.max_spice;
  }
  if (delta.cuisine !== undefined) {
    out.cuisine = delta.cuisine;
  }
  return out;
}

function buildPublicQuoteFromPreviewAndCart(preview: PreviewRecord, cart: Cart): PublicQuote {
  const snap = preview.snapshot as {
    address?: Destination;
    effectivePolicy?: {
      allowedVegTypes?: Array<'veg' | 'egg' | 'nonveg'>;
      requireJain?: boolean;
      excludeAllergens?: string[];
    };
  };
  return PublicQuoteSchema.parse({
    expires_at: preview.expiresAt,
    cart,
    address: snap.address,
    high_required: preview.total > 200_000,
    effective_diet_types: snap.effectivePolicy?.allowedVegTypes ?? ['veg'],
    require_jain: snap.effectivePolicy?.requireJain ?? false,
    exclude_allergens: snap.effectivePolicy?.excludeAllergens ?? []
  });
}

function buildPublicQuoteFromQuote(quote: {
  expires_at: string;
  cart: Cart;
  address: Destination;
  high_required: boolean;
  effective_diet_types: Array<'veg' | 'egg' | 'nonveg'>;
  require_jain: boolean;
  exclude_allergens: string[];
}): PublicQuote {
  return PublicQuoteSchema.parse({
    expires_at: quote.expires_at,
    cart: quote.cart,
    address: quote.address,
    high_required: quote.high_required,
    effective_diet_types: quote.effective_diet_types,
    require_jain: quote.require_jain,
    exclude_allergens: quote.exclude_allergens
  });
}

function findMatchingCartLine(cart: Cart, target: string) {
  const lower = target.trim().toLowerCase();
  const exactId = cart.lines.find((l) => l.dish_id.toLowerCase() === lower);
  if (exactId) return { kind: 'single' as const, line: exactId };

  const matches = cart.lines.filter((l) => l.name.toLowerCase().includes(lower));
  if (matches.length === 1) return { kind: 'single' as const, line: matches[0]! };
  if (matches.length > 1) return { kind: 'ambiguous' as const, matches };
  return { kind: 'none' as const };
}

function isOrderListReference(target: string | undefined): string | undefined {
  if (!target) return undefined;
  const match = /\b(ord_[A-Za-z0-9-]+)\b/.exec(target);
  return match ? match[1] : undefined;
}

function detectQueryAllergenConflict(
  queryText: string | undefined,
  profileAllergens: readonly string[],
  taskExclusions: readonly string[] | undefined
): string | null {
  if (!queryText) return null;
  const excluded = new Set([...profileAllergens, ...(taskExclusions ?? [])]);
  if (excluded.size === 0) return null;
  const lower = queryText.toLowerCase();
  for (const [alias, canonical] of Object.entries(ALLERGEN_ALIASES)) {
    if (!excluded.has(canonical)) continue;
    const escaped = alias.replace(/_/g, ' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}s?\\b`, 'gi');
    for (const m of lower.matchAll(re)) {
      const idx = m.index ?? 0;
      const before = lower.slice(Math.max(0, idx - 32), idx);
      const after = lower.slice(idx + m[0].length, idx + m[0].length + 12);
      const negatedBefore =
        /(?:^|[\s,;])(?:no|without|exclude|excluding|avoid|free\s+of|allergic\s+to|allergy\s+to|bina)\s+(?:any\s+)?(?:[a-z0-9_]+\s+(?:and|or)\s+)?$/i.test(
          before
        );
      const negatedAfter = /^[-\s]+free\b/i.test(after);
      if (!negatedBefore && !negatedAfter) {
        return canonical;
      }
    }
  }
  return null;
}

export function createGenieService(deps: GenieServiceDeps): GenieControllerPort {
  const { db, clock, ids, logger, identityService, getMcpUrl, onTurnMetrics } = deps;
  const interpreter: ModelInterpreterPort =
    deps.modelInterpreter ?? new DeterministicModelInterpreter();
  const fallbackInterpreter = new DeterministicModelInterpreter();

  // Private in-memory custody ONLY (never persisted to DB, logs, browser, or model)
  const challengeSlots = new Map<string, ChallengeSlot>();

  const issueGenieMcpSession = async (
    actor: Actor,
    conversationId: string,
    turnId?: string,
    questionId?: string,
    onToolStart?: (name: GenieToolTraceEntry['name']) => void,
    onToolEnd?: (entry: GenieToolTraceEntry) => void
  ): Promise<GenieMcpSession> => {
    const cred = await identityService.createGenieCredential(actor, conversationId);
    return new GenieMcpSession(
      getMcpUrl,
      cred.token,
      {
        conversationId,
        ...(turnId !== undefined ? { turnId } : {}),
        ...(questionId !== undefined ? { questionId } : {})
      },
      clock,
      logger,
      onToolStart,
      onToolEnd
    );
  };

  const invalidateLostChallengeQuestion = async (
    owner: string,
    conversationId: string,
    question: QuestionRecord,
    preview: PreviewRecord
  ): Promise<void> => {
    const nowIso = clock.toISOString();
    await db.withTransaction([`owner:${owner}`, `conv:${conversationId}`, `preview:${preview.id}`].sort(), async (tx) => {
      const freshPreview = await tx.getPreviewById(owner, preview.id);
      if (freshPreview && (freshPreview.stage === 'NEED_BUDGET' || freshPreview.stage === 'NEED_NORMAL' || freshPreview.stage === 'NEED_HIGH')) {
        await tx.updatePreview({
          ...freshPreview,
          stage: 'INVALID',
          challengeDigest: null,
          challengeExpiresAt: null
        });
      }
      const freshQ = await tx.getQuestionById(owner, question.id);
      if (freshQ && (freshQ.status === 'PENDING' || freshQ.status === 'DISPLAYED')) {
        await tx.updateQuestion({
          ...freshQ,
          status: 'VOID'
        });
      }
      const conv = await tx.getConversationById(owner, conversationId);
      if (conv) {
        await tx.updateConversation({
          ...conv,
          currentQuestionId: conv.currentQuestionId === question.id ? null : conv.currentQuestionId,
          pendingPreviewId: conv.pendingPreviewId === preview.id ? null : conv.pendingPreviewId,
          pendingKind: conv.pendingPreviewId === preview.id ? null : conv.pendingKind,
          pendingCartId: conv.pendingPreviewId === preview.id ? null : conv.pendingCartId,
          expectedCartRev: conv.pendingPreviewId === preview.id ? null : conv.expectedCartRev,
          updatedAt: nowIso
        });
      }
    });
  };

  const reconcileUnresolvedTurns = async (
    actor: Actor,
    conversationId: string,
    mcp: GenieMcpSession
  ): Promise<{
    placedOrder?: Order;
    unknownAttempt: boolean;
    notPlacedAttempt: boolean;
  }> => {
    const turns = await db.read((tx) => tx.listTurnsByConversation(actor.owner, conversationId));
    const unresolved = turns.filter(
      (t) =>
        (t.checkoutState === 'PENDING' || t.checkoutState === 'UNKNOWN') &&
        t.attemptedPreviewId !== null
    );

    let placedOrder: Order | undefined;
    let unknownAttempt = false;
    let notPlacedAttempt = false;

    for (const turn of unresolved) {
      const previewId = turn.attemptedPreviewId!;
      let statusDecision: Decision;
      try {
        statusDecision = await mcp.placeOrder({
          confirmation_id: previewId,
          action: 'STATUS'
        });
      } catch {
        unknownAttempt = true;
        await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
          const freshTurn = await tx.getTurnById(actor.owner, turn.id);
          if (freshTurn) {
            await tx.updateTurn({
              ...freshTurn,
              checkoutState: 'UNKNOWN',
              updatedAt: clock.toISOString()
            });
          }
        });
        continue;
      }

      if (statusDecision.outcome === 'PLACED') {
        placedOrder = statusDecision.order;
        await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
          const nowIso = clock.toISOString();
          const freshTurn = await tx.getTurnById(actor.owner, turn.id);
          if (freshTurn) {
            await tx.updateTurn({
              ...freshTurn,
              checkoutState: 'PLACED',
              resultingOrderId: statusDecision.order.order_id,
              state: freshTurn.state === 'RUNNING' ? 'COMPLETE' : freshTurn.state,
              updatedAt: nowIso
            });
          }
          const conv = await tx.getConversationById(actor.owner, conversationId);
          if (conv && conv.pendingPreviewId === previewId) {
            await tx.updateConversation({
              ...conv,
              currentQuestionId: null,
              pendingKind: null,
              pendingPreviewId: null,
              pendingCartId: null,
              expectedCartRev: null,
              taskContext: {},
              updatedAt: nowIso
            });
          } else if (conv) {
            await tx.updateConversation({
              ...conv,
              taskContext: {},
              updatedAt: nowIso
            });
          }
        });
      } else if (statusDecision.outcome === 'NOT_PLACED') {
        notPlacedAttempt = true;
        await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
          const nowIso = clock.toISOString();
          const freshTurn = await tx.getTurnById(actor.owner, turn.id);
          if (freshTurn) {
            await tx.updateTurn({
              ...freshTurn,
              checkoutState: 'RESOLVED',
              state: freshTurn.state === 'RUNNING' ? 'FAILED' : freshTurn.state,
              updatedAt: nowIso
            });
          }
          const conv = await tx.getConversationById(actor.owner, conversationId);
          if (conv && conv.pendingPreviewId === previewId) {
            await tx.updateConversation({
              ...conv,
              currentQuestionId: null,
              pendingKind: null,
              pendingPreviewId: null,
              pendingCartId: null,
              expectedCartRev: null,
              taskContext: {},
              updatedAt: nowIso
            });
          } else if (conv) {
            await tx.updateConversation({
              ...conv,
              taskContext: {},
              updatedAt: nowIso
            });
          }
        });
      } else {
        unknownAttempt = true;
        await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
          const freshTurn = await tx.getTurnById(actor.owner, turn.id);
          if (freshTurn) {
            await tx.updateTurn({
              ...freshTurn,
              checkoutState: 'UNKNOWN',
              updatedAt: clock.toISOString()
            });
          }
        });
      }
    }

    return {
      ...(placedOrder !== undefined ? { placedOrder } : {}),
      unknownAttempt,
      notPlacedAttempt
    };
  };

  return {
    async createConversation(actor: Actor): Promise<NewConversationResponse> {
      const convId = ids.nextId('conv');
      return db.withTransaction([`owner:${actor.owner}`], async (tx) => {
        const account = await tx.getAccountById(actor.owner);
        if (!account || account.state !== 'ACTIVE') {
          throw new DomainError('UNAUTHENTICATED', 'Account inactive or missing');
        }
        const nowMs = clock.nowMs();
        const nowIso = new Date(nowMs).toISOString();
        const conv: ConversationRecord = {
          id: convId,
          owner: actor.owner,
          rev: 1,
          currentTurnId: null,
          currentQuestionId: null,
          pendingKind: null,
          pendingPreviewId: null,
          pendingCartId: null,
          expectedCartRev: null,
          references: {},
          taskContext: {},
          expiresAt: new Date(nowMs + CONVERSATION_TTL_MS).toISOString(),
          createdAt: nowIso,
          updatedAt: nowIso
        };
        await tx.insertConversation(conv);
        return NewConversationSchema.parse({ conversation_id: convId });
      });
    },

    async acknowledgeDisplayed(
      actor: Actor,
      conversationId: string,
      questionId: string
    ): Promise<DisplayedResponse> {
      return db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
        const conv = await tx.getConversationById(actor.owner, conversationId);
        if (!conv) {
          throw new DomainError('NOT_FOUND', 'Conversation not found');
        }
        const nowMs = clock.nowMs();
        if (nowMs >= Date.parse(conv.expiresAt)) {
          throw new DomainError('EXPIRED_PREVIEW', 'Conversation has expired');
        }
        const question = await tx.getQuestionById(actor.owner, questionId);
        if (!question || question.conversationId !== conversationId) {
          throw new DomainError('NOT_FOUND', 'Question not found');
        }
        if (conv.currentQuestionId !== question.id) {
          throw new DomainError('INVALID_STEP', 'Question is not the active conversation question');
        }
        if (question.status === 'VOID' || question.status === 'ANSWERED') {
          throw new DomainError('INVALID_STEP', 'Question is no longer active');
        }
        if (nowMs >= Date.parse(question.expiresAt)) {
          throw new DomainError('EXPIRED_PREVIEW', 'Question has expired');
        }
        if (question.status === 'PENDING') {
          await tx.updateQuestion({
            ...question,
            status: 'DISPLAYED',
            displayedAt: new Date(nowMs).toISOString()
          });
        }
        return DisplayedSchema.parse({ displayed: true });
      });
    },

    async getConversation(actor: Actor, conversationId: string): Promise<Conversation> {
      const initialConv = await db.read((tx) =>
        tx.getConversationById(actor.owner, conversationId)
      );
      if (!initialConv) {
        throw new DomainError('NOT_FOUND', 'Conversation not found');
      }

      const mcp = await issueGenieMcpSession(actor, conversationId);
      try {
        const reconciliation = await reconcileUnresolvedTurns(actor, conversationId, mcp);
        const cart = await mcp.viewCart();

        const snapshot = await db.read(async (tx) => {
          const conv = await tx.getConversationById(actor.owner, conversationId);
          if (!conv) {
            throw new DomainError('NOT_FOUND', 'Conversation not found');
          }
          const turns = await tx.listTurnsByConversation(actor.owner, conversationId);
          const activeQ = conv.currentQuestionId
            ? await tx.getQuestionById(actor.owner, conv.currentQuestionId)
            : null;
          const activePreview =
            activeQ !== null ? await tx.getPreviewById(actor.owner, activeQ.previewId) : null;
          return { conv, turns, activeQ, activePreview };
        });

        const nowMs = clock.nowMs();
        let pendingQuestion: Question | undefined;

        if (!reconciliation.unknownAttempt && !reconciliation.placedOrder && snapshot.activeQ && snapshot.activePreview) {
          const q = snapshot.activeQ;
          const preview = snapshot.activePreview;
          const isStillOpen =
            (q.status === 'PENDING' || q.status === 'DISPLAYED') &&
            nowMs < Date.parse(q.expiresAt) &&
            nowMs < Date.parse(preview.expiresAt) &&
            (preview.stage === 'NEED_BUDGET' ||
              preview.stage === 'NEED_NORMAL' ||
              preview.stage === 'NEED_HIGH') &&
            cart.ref !== null &&
            cart.ref.cart_id === preview.cartId &&
            cart.ref.cart_rev === preview.cartRev &&
            !cart.review_required;

          if (!isStillOpen) {
            await invalidateLostChallengeQuestion(actor.owner, conversationId, q, preview);
          } else if (preview.challengeDigest !== null && !challengeSlots.has(q.id)) {
            // Lost private challenge slot after restart -> invalidate before soliciting answer
            await invalidateLostChallengeQuestion(actor.owner, conversationId, q, preview);
          } else {
            pendingQuestion = {
              question_id: q.id,
              step: q.step,
              quote: buildPublicQuoteFromPreviewAndCart(preview, cart)
            };
          }
        }

        let checkout: Conversation['checkout'] | undefined;
        if (!pendingQuestion) {
          if (reconciliation.unknownAttempt) {
            checkout = { state: 'UNKNOWN' };
          } else if (reconciliation.placedOrder) {
            checkout = { state: 'PLACED', order: reconciliation.placedOrder };
          } else {
            const latestCheckoutTurn = [...snapshot.turns]
              .reverse()
              .find((t) => t.checkoutState !== null);
            if (latestCheckoutTurn) {
              if (latestCheckoutTurn.checkoutState === 'PLACED' && latestCheckoutTurn.resultingOrderId) {
                try {
                  const order = await mcp.trackOrder(latestCheckoutTurn.resultingOrderId);
                  checkout = { state: 'PLACED', order };
                } catch {
                  // Ignore if order lookup fails
                }
              } else if (latestCheckoutTurn.checkoutState === 'RESOLVED') {
                checkout = { state: 'NOT_PLACED' };
              } else if (latestCheckoutTurn.checkoutState === 'UNKNOWN') {
                checkout = { state: 'UNKNOWN' };
              } else if (latestCheckoutTurn.checkoutState === 'PENDING') {
                checkout = { state: 'PENDING' };
              }
            }
          }
        }

        const out: Conversation = {
          conversation_id: conversationId,
          cart,
          ...(snapshot.conv.currentTurnId !== null
            ? { latest_turn_id: snapshot.conv.currentTurnId }
            : {}),
          ...(pendingQuestion !== undefined ? { pending_question: pendingQuestion } : {}),
          ...(checkout !== undefined ? { checkout } : {})
        };

        return ConversationSchema.parse(out);
      } finally {
        await mcp.close();
      }
    },

    async submitTurn(
      actor: Actor,
      conversationId: string,
      rawTurn: Turn,
      onEvent?: (event: TurnEvent) => void
    ): Promise<TurnEvent[]> {
      const parsedTurn = TurnSchema.safeParse(rawTurn);
      if (!parsedTurn.success) {
        throw new DomainError(
          'INVALID_INPUT',
          parsedTurn.error.issues.map((i) => i.message).join('; ')
        );
      }
      const turnInput = parsedTurn.data;
      const submittedQuestionId = turnInput.question_id ?? null;
      const inputFingerprint = sha256Hex(
        JSON.stringify({
          input: turnInput.input,
          question_id: submittedQuestionId
        })
      );
      const startMs = clock.nowMs();

      type TurnInitResult =
        | { kind: 'replay'; events: TurnEvent[] }
        | { kind: 'in_progress'; turnId: string }
        | { kind: 'proceed'; turn: TurnRecord; conv: ConversationRecord };

      const initResult: TurnInitResult = await db.withTransaction(
        [`owner:${actor.owner}`, `conv:${conversationId}`],
        async (tx) => {
          const account = await tx.getAccountById(actor.owner);
          if (!account || account.state !== 'ACTIVE') {
            throw new DomainError('UNAUTHENTICATED', 'Account inactive or missing');
          }
          const conv = await tx.getConversationById(actor.owner, conversationId);
          if (!conv) {
            throw new DomainError('NOT_FOUND', 'Conversation not found');
          }
          const nowMs = clock.nowMs();
          const nowIso = new Date(nowMs).toISOString();
          if (nowMs >= Date.parse(conv.expiresAt)) {
            throw new DomainError('EXPIRED_PREVIEW', 'Conversation has expired');
          }

          // Deduplicate client_turn_key BEFORE mutating currentTurnId
          const existing = await tx.getTurnByClientKey(conversationId, turnInput.client_turn_key);
          if (existing) {
            if (
              existing.inputFingerprint !== inputFingerprint ||
              existing.submittedQuestionId !== submittedQuestionId
            ) {
              throw new DomainError(
                'REQUEST_CONFLICT',
                'client_turn_key reused with different input or question_id'
              );
            }
            if (existing.state === 'RUNNING' || existing.state === 'RECEIVED') {
              return { kind: 'in_progress', turnId: existing.id };
            }
            const recorded = Array.isArray(existing.displayResult)
              ? (existing.displayResult as TurnEvent[])
              : [];
            return { kind: 'replay', events: recorded };
          }

          // Supersede any earlier active turn
          if (conv.currentTurnId !== null) {
            const prevTurn = await tx.getTurnById(actor.owner, conv.currentTurnId);
            if (prevTurn && (prevTurn.state === 'RECEIVED' || prevTurn.state === 'RUNNING')) {
              await tx.updateTurn({
                ...prevTurn,
                state: 'SUPERSEDED',
                updatedAt: nowIso
              });
            }
          }

          const existingTurns = await tx.listTurnsByConversation(actor.owner, conversationId);
          const nextOrdinal =
            existingTurns.length > 0
              ? Math.max(...existingTurns.map((t) => t.ordinal)) + 1
              : 1;

          const turnId = ids.nextId('turn');
          const turnRecord: TurnRecord = {
            id: turnId,
            owner: actor.owner,
            conversationId,
            ordinal: nextOrdinal,
            clientTurnKey: turnInput.client_turn_key,
            submittedQuestionId,
            inputFingerprint,
            attemptedPreviewId: null,
            checkoutState: null,
            resultingOrderId: null,
            state: 'RUNNING',
            inputText: 'text' in turnInput.input ? turnInput.input.text : null,
            displayResult: null,
            toolSummary: null,
            leaseUntil: new Date(nowMs + TURN_LEASE_MS).toISOString(),
            createdAt: nowIso,
            updatedAt: nowIso
          };
          await tx.insertTurn(turnRecord);

          const updatedConv: ConversationRecord = {
            ...conv,
            rev: conv.rev + 1,
            currentTurnId: turnId,
            updatedAt: nowIso
          };
          await tx.updateConversation(updatedConv);

          return { kind: 'proceed', turn: turnRecord, conv: updatedConv };
        }
      );

      if (initResult.kind === 'replay') {
        for (const evt of initResult.events) {
          onEvent?.(evt);
        }
        return initResult.events;
      }
      if (initResult.kind === 'in_progress') {
        const progressEvents: TurnEvent[] = [
          TurnEventSchema.parse({
            turn_id: initResult.turnId,
            seq: 1,
            type: 'text_delta',
            payload: { text: 'This turn is already in progress.' }
          }),
          TurnEventSchema.parse({
            turn_id: initResult.turnId,
            seq: 2,
            type: 'done',
            payload: { status: 'waiting' }
          })
        ];
        for (const evt of progressEvents) {
          onEvent?.(evt);
        }
        return progressEvents;
      }

      const turn = initResult.turn;
      let conv = initResult.conv;
      const events: TurnEvent[] = [];
      let seq = 0;

      const pushEvent = (
        partial:
          | { type: 'text_delta'; payload: { text: string } }
          | { type: 'tool_start'; payload: { name: GenieToolTraceEntry['name'] } }
          | { type: 'tool_end'; payload: GenieToolTraceEntry }
          | { type: 'options'; payload: { items: DisplayedOptionRef[] } }
          | { type: 'cart'; payload: { cart: Cart } }
          | { type: 'question'; payload: Question }
          | { type: 'order'; payload: { order: Order } }
          | { type: 'error'; payload: ReturnType<typeof toErrorEnvelope>['envelope'] }
          | { type: 'done'; payload: { status: 'complete' | 'waiting' | 'failed' } }
      ): void => {
        seq += 1;
        const parsedEvt = TurnEventSchema.parse({
          turn_id: turn.id,
          seq,
          type: partial.type,
          payload: partial.payload
        });
        events.push(parsedEvt);
        onEvent?.(parsedEvt);
      };

      const mcp = await issueGenieMcpSession(
        actor,
        conversationId,
        turn.id,
        submittedQuestionId ?? undefined,
        (name) => pushEvent({ type: 'tool_start', payload: { name } }),
        (entry) => pushEvent({ type: 'tool_end', payload: entry })
      );

      let inputTokensTotal: number | null = null;
      let outputTokensTotal: number | null = null;
      let cachedTokensTotal: number | null = null;
      const violations: string[] = [];
      let terminalStatus: 'complete' | 'waiting' | 'failed' = 'complete';

      const updateConversationRefsAndTask = async (
        nextRefs: StoredConversationRefs,
        nextTask: Task,
        pendingPatch?: {
          currentQuestionId?: string | null;
          pendingKind?: string | null;
          pendingPreviewId?: string | null;
          pendingCartId?: string | null;
          expectedCartRev?: number | null;
        }
      ): Promise<void> => {
        await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
          const fresh = await tx.getConversationById(actor.owner, conversationId);
          if (!fresh) return;
          const updated: ConversationRecord = {
            ...fresh,
            references: nextRefs,
            taskContext: nextTask,
            ...(pendingPatch?.currentQuestionId !== undefined
              ? { currentQuestionId: pendingPatch.currentQuestionId }
              : {}),
            ...(pendingPatch?.pendingKind !== undefined
              ? { pendingKind: pendingPatch.pendingKind }
              : {}),
            ...(pendingPatch?.pendingPreviewId !== undefined
              ? { pendingPreviewId: pendingPatch.pendingPreviewId }
              : {}),
            ...(pendingPatch?.pendingCartId !== undefined
              ? { pendingCartId: pendingPatch.pendingCartId }
              : {}),
            ...(pendingPatch?.expectedCartRev !== undefined
              ? { expectedCartRev: pendingPatch.expectedCartRev }
              : {}),
            updatedAt: clock.toISOString()
          };
          await tx.updateConversation(updated);
          conv = updated;
        });
      };

      const checkNotSuperseded = async (): Promise<void> => {
        const currentTurn = await db.read((tx) => tx.getTurnById(actor.owner, turn.id));
        if (!currentTurn || currentTurn.state === 'SUPERSEDED') {
          throw new DomainError('REQUEST_CONFLICT', 'Turn was superseded by a newer request');
        }
      };

      const issueCheckoutPreview = async (
        expectedRef?: { cart_id: string; cart_rev: number },
        taskOverride?: Task
      ): Promise<void> => {
        await checkNotSuperseded();
        const quote = await mcp.previewOrder({
          ...(expectedRef ? { expected: expectedRef } : {}),
          ...(taskOverride && Object.keys(taskOverride).length > 0 ? { task: taskOverride } : {})
        });

        const qId = ids.nextId('q');
        const nowIso = clock.toISOString();

        await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
          const freshConv = await tx.getConversationById(actor.owner, conversationId);
          if (!freshConv) return;
          const prevActiveQ = await tx.getActiveQuestionByConversation(actor.owner, conversationId);
          if (prevActiveQ) {
            await tx.updateQuestion({ ...prevActiveQ, status: 'VOID' });
            challengeSlots.delete(prevActiveQ.id);
          }

          const newQuestion: QuestionRecord = {
            id: qId,
            owner: actor.owner,
            conversationId,
            previewId: quote.confirmation_id,
            step: quote.step,
            displayedAt: null,
            expiresAt: quote.expires_at,
            status: 'PENDING',
            answerTurnId: null,
            createdAt: nowIso
          };
          await tx.insertQuestion(newQuestion);

          await tx.updateConversation({
            ...freshConv,
            currentQuestionId: qId,
            pendingKind: 'CHECKOUT',
            pendingPreviewId: quote.confirmation_id,
            pendingCartId: quote.cart.ref?.cart_id ?? null,
            expectedCartRev: quote.cart.ref?.cart_rev ?? null,
            updatedAt: nowIso
          });
        });

        const publicQuote = buildPublicQuoteFromQuote(quote);
        pushEvent({ type: 'cart', payload: { cart: quote.cart } });
        pushEvent({
          type: 'question',
          payload: {
            question_id: qId,
            step: quote.step,
            quote: publicQuote
          }
        });
        const stepLabel =
          quote.step === 'BUDGET'
            ? `Order total ₹${quote.cart.totals.total} exceeds your saved budget. Would you like to allow ₹${quote.cart.totals.total} for this order?`
            : `Order total is ₹${quote.cart.totals.total} (Simulated delivery). Confirm to place your order?`;
        pushEvent({ type: 'text_delta', payload: { text: stepLabel } });
        terminalStatus = 'waiting';
      };

      const handleCheckoutDecisionAnswer = async (yes: boolean): Promise<void> => {
        if (!submittedQuestionId) {
          pushEvent({
            type: 'text_delta',
            payload: {
              text: 'There is no displayed checkout question to answer. Say "review order" or click Review order first.'
            }
          });
          terminalStatus = 'waiting';
          return;
        }

        const qState = await db.read(async (tx) => {
          const freshConv = await tx.getConversationById(actor.owner, conversationId);
          const q = await tx.getQuestionById(actor.owner, submittedQuestionId);
          const preview = q ? await tx.getPreviewById(actor.owner, q.previewId) : null;
          return { freshConv, q, preview };
        });

        const q = qState.q;
        const preview = qState.preview;
        const freshConv = qState.freshConv;
        const nowMs = clock.nowMs();

        if (
          !freshConv ||
          !q ||
          !preview ||
          q.conversationId !== conversationId ||
          freshConv.currentQuestionId !== q.id
        ) {
          throw new DomainError('INVALID_STEP', 'Submitted question is stale or invalid');
        }
        if (q.status === 'PENDING') {
          throw new DomainError(
            'INVALID_STEP',
            'Question must be acknowledged as displayed before answering'
          );
        }
        if (q.status !== 'DISPLAYED') {
          throw new DomainError('INVALID_STEP', 'Question is no longer active');
        }
        if (nowMs >= Date.parse(q.expiresAt) || nowMs >= Date.parse(preview.expiresAt)) {
          throw new DomainError('EXPIRED_PREVIEW', 'Checkout question has expired; please preview again');
        }

        if (!yes) {
          await mcp.placeOrder(
            {
              confirmation_id: preview.id,
              action: 'DECLINE',
              request_id: `genie-decline-${turn.id}`
            },
            q.id
          );
          challengeSlots.delete(q.id);
          await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
            const t = await tx.getTurnById(actor.owner, turn.id);
            if (t) {
              await tx.updateTurn({
                ...t,
                checkoutState: 'RESOLVED',
                updatedAt: clock.toISOString()
              });
            }
          });
          pushEvent({
            type: 'text_delta',
            payload: { text: 'Order was not placed. Your cart remains editable.' }
          });
          terminalStatus = 'complete';
          return;
        }

        // Verify challenge custody before dispatching place_order
        let challengeForCall: string | undefined;
        if (preview.challengeDigest !== null) {
          const slot = challengeSlots.get(q.id);
          if (
            !slot ||
            slot.owner !== actor.owner ||
            slot.conversationId !== conversationId ||
            slot.previewId !== preview.id ||
            slot.step !== q.step
          ) {
            await invalidateLostChallengeQuestion(actor.owner, conversationId, q, preview);
            throw new DomainError(
              'STALE_PREVIEW',
              'Confirmation challenge was lost; please review your order again.'
            );
          }
          challengeForCall = slot.challenge;
        } else if (q.step === 'HIGH') {
          throw new DomainError('STALE_PREVIEW', 'Missing challenge for HIGH step');
        }

        // Persist attemptedPreviewId + PENDING BEFORE calling place_order
        await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
          const t = await tx.getTurnById(actor.owner, turn.id);
          if (t) {
            await tx.updateTurn({
              ...t,
              attemptedPreviewId: preview.id,
              checkoutState: 'PENDING',
              updatedAt: clock.toISOString()
            });
          }
        });

        let decision: Decision;
        try {
          if (q.step === 'BUDGET') {
            decision = await mcp.placeOrder(
              {
                confirmation_id: preview.id,
                action: 'BUDGET',
                request_id: `genie-budget-${turn.id}`
              },
              q.id
            );
          } else if (q.step === 'NORMAL') {
            decision = await mcp.placeOrder(
              {
                confirmation_id: preview.id,
                action: 'PLACE',
                ...(challengeForCall !== undefined ? { challenge: challengeForCall } : {}),
                request_id: `genie-place-${turn.id}`
              },
              q.id
            );
          } else {
            decision = await mcp.placeOrder(
              {
                confirmation_id: preview.id,
                action: 'HIGH',
                challenge: challengeForCall!,
                request_id: `genie-high-${turn.id}`
              },
              q.id
            );
          }
        } catch (err) {
          if (err instanceof DomainError && err.code === 'TEMPORARY_FAILURE') {
            // Lost reply or transport failure -> reconcile via STATUS
            const rec = await reconcileUnresolvedTurns(actor, conversationId, mcp);
            if (rec.placedOrder) {
              challengeSlots.delete(q.id);
              pushEvent({ type: 'order', payload: { order: rec.placedOrder } });
              pushEvent({
                type: 'text_delta',
                payload: {
                  text: `Order ${rec.placedOrder.order_id} was placed (₹${rec.placedOrder.totals.total}).`
                }
              });
              terminalStatus = 'complete';
              return;
            }
            pushEvent({
              type: 'text_delta',
              payload: {
                text: 'Checking whether your order went through. Please check status before attempting another checkout.'
              }
            });
            terminalStatus = 'waiting';
            return;
          }
          // Non-placement deterministic rejection (EXPIRED_PREVIEW, STALE_PREVIEW, etc.)
          await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
            const t = await tx.getTurnById(actor.owner, turn.id);
            if (t) {
              await tx.updateTurn({
                ...t,
                checkoutState: 'RESOLVED',
                updatedAt: clock.toISOString()
              });
            }
          });
          throw err;
        }

        challengeSlots.delete(q.id);

        if (decision.outcome === 'PLACED') {
          await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
            const t = await tx.getTurnById(actor.owner, turn.id);
            if (t) {
              await tx.updateTurn({
                ...t,
                checkoutState: 'PLACED',
                resultingOrderId: decision.order.order_id,
                updatedAt: clock.toISOString()
              });
            }
            const freshConvPlaced = await tx.getConversationById(actor.owner, conversationId);
            if (freshConvPlaced) {
              await tx.updateConversation({
                ...freshConvPlaced,
                currentQuestionId: null,
                pendingKind: null,
                pendingPreviewId: null,
                pendingCartId: null,
                expectedCartRev: null,
                taskContext: {},
                updatedAt: clock.toISOString()
              });
            }
          });
          pushEvent({ type: 'order', payload: { order: decision.order } });
          pushEvent({
            type: 'text_delta',
            payload: {
              text: `Order ${decision.order.order_id} placed for ₹${decision.order.totals.total} (Simulated delivery).`
            }
          });
          terminalStatus = 'complete';
          return;
        }

        if (decision.outcome === 'APPROVAL_REQUIRED') {
          const nextQId = ids.nextId('q');
          const nowIso = clock.toISOString();

          if ('challenge' in decision && typeof decision.challenge === 'string') {
            challengeSlots.set(nextQId, {
              owner: actor.owner,
              conversationId,
              previewId: decision.confirmation_id,
              step: decision.step,
              challenge: decision.challenge,
              expiresAt: decision.expires_at
            });
          }

          await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
            const t = await tx.getTurnById(actor.owner, turn.id);
            if (t) {
              await tx.updateTurn({
                ...t,
                checkoutState: 'AWAITING_NEXT',
                updatedAt: nowIso
              });
            }
            const nextQuestion: QuestionRecord = {
              id: nextQId,
              owner: actor.owner,
              conversationId,
              previewId: decision.confirmation_id,
              step: decision.step,
              displayedAt: null,
              expiresAt: decision.expires_at,
              status: 'PENDING',
              answerTurnId: null,
              createdAt: nowIso
            };
            await tx.insertQuestion(nextQuestion);

            const freshConv2 = await tx.getConversationById(actor.owner, conversationId);
            if (freshConv2) {
              await tx.updateConversation({
                ...freshConv2,
                currentQuestionId: nextQId,
                pendingKind: 'CHECKOUT',
                pendingPreviewId: decision.confirmation_id,
                updatedAt: nowIso
              });
            }
          });

          const cartNow = await mcp.viewCart();
          const freshPrev = await db.read((tx) =>
            tx.getPreviewById(actor.owner, decision.confirmation_id)
          );
          const publicQuote = freshPrev
            ? buildPublicQuoteFromPreviewAndCart(freshPrev, cartNow)
            : buildPublicQuoteFromPreviewAndCart(preview, cartNow);

          pushEvent({
            type: 'question',
            payload: {
              question_id: nextQId,
              step: decision.step,
              quote: publicQuote
            }
          });
          const msg =
            decision.step === 'HIGH'
              ? `This order total (₹${decision.total}) is above ₹2,000. Please confirm high-value checkout separately.`
              : `Budget exception allowed. Confirm to continue checkout for ₹${decision.total}.`;
          pushEvent({ type: 'text_delta', payload: { text: msg } });
          terminalStatus = 'waiting';
          return;
        }

        pushEvent({
          type: 'text_delta',
          payload: { text: `Checkout status: ${decision.outcome}.` }
        });
        terminalStatus = decision.outcome === 'UNKNOWN' ? 'waiting' : 'complete';
      };

      try {
        // Reconcile any prior unresolved placement attempt first
        const preReconcile = await reconcileUnresolvedTurns(actor, conversationId, mcp);
        if (preReconcile.unknownAttempt) {
          pushEvent({
            type: 'text_delta',
            payload: {
              text: 'A previous checkout attempt is still in UNKNOWN status. Please check status before placing again.'
            }
          });
          terminalStatus = 'waiting';
        } else if (
          preReconcile.placedOrder &&
          'action' in turnInput.input &&
          (turnInput.input.action === 'ANSWER' || turnInput.input.action === 'REVIEW')
        ) {
          pushEvent({ type: 'order', payload: { order: preReconcile.placedOrder } });
          pushEvent({
            type: 'text_delta',
            payload: {
              text: `Your previous order ${preReconcile.placedOrder.order_id} was already placed.`
            }
          });
          terminalStatus = 'complete';
        } else if ('action' in turnInput.input) {
          const inp = turnInput.input;
          if (inp.action === 'REVIEW') {
            await issueCheckoutPreview(inp.payload);
          } else if (inp.action === 'ANSWER') {
            await handleCheckoutDecisionAnswer(inp.payload.yes);
          } else if (inp.action === 'SELECT') {
            const refs = (conv.references ?? {}) as StoredConversationRefs;
            const found = refs.displayedOptions?.find(
              (o) => o.option_id === inp.payload.option_id
            );
            if (!found) {
              pushEvent({
                type: 'text_delta',
                payload: { text: 'That option is no longer in the displayed list. Please search again.' }
              });
              terminalStatus = 'waiting';
            } else {
              const quantity = refs.optionQuantity ?? 1;
              const taskCtx = (conv.taskContext ?? {}) as Task;
              const currentCart = await mcp.viewCart();
              if (
                currentCart.restaurant &&
                currentCart.lines.length > 0 &&
                currentCart.restaurant.restaurant_id !== found.restaurant.restaurant_id
              ) {
                await updateConversationRefsAndTask(
                  {
                    ...refs,
                    pendingSwitch: { dishId: found.dish.dish_id, quantity }
                  },
                  taskCtx,
                  { pendingKind: 'SWITCH_CONFIRM' }
                );
                pushEvent({
                  type: 'text_delta',
                  payload: {
                    text: `Your cart has items from ${currentCart.restaurant.name}. Switch to ${found.restaurant.name} and replace the cart?`
                  }
                });
                terminalStatus = 'waiting';
              } else {
                const updatedCart = await mcp.addToCart({
                  dish_id: found.dish.dish_id,
                  quantity,
                  ...(currentCart.ref ? { expected: currentCart.ref } : {}),
                  ...(!currentCart.ref && Object.keys(taskCtx).length > 0 ? { task: taskCtx } : {}),
                  request_id: `genie-sel-${turn.id}`
                });
                pushEvent({ type: 'cart', payload: { cart: updatedCart } });
                pushEvent({
                  type: 'text_delta',
                  payload: { text: `Added ${quantity} × ${found.dish.name} (₹${found.dish.price * quantity}) to your cart.` }
                });
                terminalStatus = 'complete';
              }
            }
          } else if (inp.action === 'EDIT') {
            const updatedCart = await mcp.addToCart(inp.payload);
            const refs = (conv.references ?? {}) as StoredConversationRefs;
            const currentTask = (conv.taskContext ?? {}) as Task;
            const nextTask = inp.payload.action === 'ABANDON' ? {} : currentTask;
            if (conv.currentQuestionId !== null || inp.payload.action === 'ABANDON') {
              if (conv.currentQuestionId !== null) {
                challengeSlots.delete(conv.currentQuestionId);
              }
              const ended = inp.payload.action === 'ABANDON';
              if (ended) pushEvent({ type: 'options', payload: { items: [] } });
              await updateConversationRefsAndTask(ended ? {} : refs, nextTask, {
                currentQuestionId: null,
                pendingKind: null,
                pendingPreviewId: null,
                pendingCartId: null,
                expectedCartRev: null
              });
            }
            pushEvent({ type: 'cart', payload: { cart: updatedCart } });
            pushEvent({
              type: 'text_delta',
              payload: {
                text: `Updated cart (${updatedCart.lines.length} item(s), total ₹${updatedCart.totals.total}).`
              }
            });
            terminalStatus = 'complete';
          } else if (inp.action === 'TRACK') {
            const order = await mcp.trackOrder(inp.payload.order_id);
            pushEvent({ type: 'order', payload: { order } });
            pushEvent({
              type: 'text_delta',
              payload: { text: `Order ${order.order_id} is currently ${order.status}.` }
            });
            terminalStatus = 'complete';
          } else if (inp.action === 'CANCEL') {
            const order = await mcp.cancelOrder(inp.payload.order_id, `genie-cancel-${turn.id}`);
            pushEvent({ type: 'order', payload: { order } });
            pushEvent({
              type: 'text_delta',
              payload: { text: `Order ${order.order_id} is now ${order.status}.` }
            });
            terminalStatus = 'complete';
          }
        } else {
          // Natural-language turn
          const userText = turnInput.input.text;
          const analysis = extractDeterministicAnalysis(userText);
          const refs = (conv.references ?? {}) as StoredConversationRefs;
          const existingTask = (conv.taskContext ?? {}) as Task;

          // Pending conversation-level confirmation (SWITCH_CONFIRM or SWAP_CONFIRM) without checkout question_id
          if (
            (conv.pendingKind === 'SWITCH_CONFIRM' || conv.pendingKind === 'SWAP_CONFIRM') &&
            (analysis.isPureAssent || analysis.isPureRefusal) &&
            submittedQuestionId === null
          ) {
            if (analysis.isPureRefusal) {
              const nextRefs = { ...refs };
              delete nextRefs.pendingSwitch;
              delete nextRefs.pendingSwap;
              await updateConversationRefsAndTask(nextRefs, existingTask, { pendingKind: null });
              pushEvent({
                type: 'text_delta',
                payload: { text: 'Kept your existing cart unchanged.' }
              });
              terminalStatus = 'complete';
            } else if (conv.pendingKind === 'SWITCH_CONFIRM' && refs.pendingSwitch) {
              const cartNow = await mcp.viewCart();
              if (!cartNow.ref) {
                throw new DomainError('EMPTY_CART', 'Cart is empty');
              }
              const switched = await mcp.addToCart({
                action: 'SWITCH',
                expected: cartNow.ref,
                dish_id: refs.pendingSwitch.dishId,
                switch_confirmed: true,
                quantity: refs.pendingSwitch.quantity,
                request_id: `genie-switch-${turn.id}`
              });
              const nextRefs = { ...refs };
              delete nextRefs.pendingSwitch;
              await updateConversationRefsAndTask(nextRefs, existingTask, { pendingKind: null });
              pushEvent({ type: 'cart', payload: { cart: switched } });
              pushEvent({
                type: 'text_delta',
                payload: { text: `Switched restaurant and updated your cart.` }
              });
              terminalStatus = 'complete';
            } else if (conv.pendingKind === 'SWAP_CONFIRM' && refs.pendingSwap) {
              const cartNow = await mcp.viewCart();
              if (!cartNow.ref) {
                throw new DomainError('EMPTY_CART', 'Cart is empty');
              }
              const swapped = await mcp.addToCart({
                action: 'SWAP',
                expected: cartNow.ref,
                dish_id: refs.pendingSwap.oldDishId,
                replacement_dish_id: refs.pendingSwap.newDishId,
                request_id: `genie-swap-${turn.id}`
              });
              const nextRefs = { ...refs };
              delete nextRefs.pendingSwap;
              await updateConversationRefsAndTask(nextRefs, existingTask, { pendingKind: null });
              pushEvent({ type: 'cart', payload: { cart: swapped } });
              pushEvent({
                type: 'text_delta',
                payload: { text: `Swapped to ${refs.pendingSwap.newDishName}.` }
              });
              terminalStatus = 'complete';
            }
          } else if (analysis.isPureAssent) {
            await handleCheckoutDecisionAnswer(true);
          } else if (analysis.isPureRefusal) {
            if (submittedQuestionId !== null) {
              await handleCheckoutDecisionAnswer(false);
            } else {
              pushEvent({
                type: 'text_delta',
                payload: { text: 'Okay, no action taken.' }
              });
              terminalStatus = 'complete';
            }
          } else if (analysis.unsupportedAllergens.length > 0) {
            pushEvent({
              type: 'text_delta',
              payload: {
                text: `I cannot verify "${analysis.unsupportedAllergens.join(', ')}" allergen safety because menus only list canonical allergens (dairy, egg, gluten, peanut, shellfish, soy, tree_nut). I did not modify your cart.`
              }
            });
            terminalStatus = 'waiting';
          } else {
            const profile = await identityService.getProfile(actor);
            const cartNow = await mcp.viewCart();
            const historyTurns = await db.read((tx) =>
              tx.listTurnsByConversation(actor.owner, conversationId)
            );
            const recentTurns: Array<{ role: 'diner' | 'genie'; text: string }> = [];
            for (const ht of historyTurns.filter((t) => t.id !== turn.id && t.state === 'COMPLETE').slice(-2)) {
              const userPrompt = (ht.inputText ?? '').trim();
              if (userPrompt) {
                recentTurns.push({ role: 'diner', text: userPrompt.slice(0, 140) });
              }
              const genieText = ((ht.displayResult ?? []) as TurnEvent[])
                .filter((e): e is Extract<TurnEvent, { type: 'text_delta' }> => e.type === 'text_delta')
                .map((e) => e.payload.text)
                .join(' ')
                .trim();
              if (genieText) {
                recentTurns.push({ role: 'genie', text: genieText.slice(0, 160) });
              }
            }

            const modelCtx: Parameters<ModelInterpreterPort['interpret']>[0] = {
              userText,
              diet: profile.diet,
              allergens: [...profile.allergens],
              city: profile.city,
              displayedOptions: (refs.displayedOptions ?? []).map((o) => ({
                option_id: o.option_id,
                dish_id: o.dish.dish_id,
                name: o.dish.name
              })),
              ...(recentTurns.length > 0 ? { recentTurns } : {}),
              ...(cartNow.restaurant && cartNow.lines.length > 0
                ? {
                    cartSummary: {
                      restaurant_name: cartNow.restaurant.name,
                      lines: cartNow.lines.map((l) => ({
                        dish_id: l.dish_id,
                        name: l.name,
                        quantity: l.quantity
                      }))
                    }
                  }
                : {})
            };

            let proposal: Proposal;
            try {
              const out = await interpreter.interpret(modelCtx);
              if (out.usage) {
                inputTokensTotal = (inputTokensTotal ?? 0) + out.usage.inputTokens;
                outputTokensTotal = (outputTokensTotal ?? 0) + out.usage.outputTokens;
                if (out.usage.cachedTokens !== undefined) {
                  cachedTokensTotal = (cachedTokensTotal ?? 0) + out.usage.cachedTokens;
                }
              }
              const parsedProp = ProposalSchema.safeParse(out.proposal);
              if (!parsedProp.success) {
                throw new Error(parsedProp.error.message);
              }
              const grounding = verifyProposalGrounding(userText, parsedProp.data);
              if (!grounding.ok) {
                throw new Error(grounding.reason);
              }
              proposal = parsedProp.data;
            } catch {
              const fb = await fallbackInterpreter.interpret(modelCtx);
              proposal = fb.proposal;
            }

            // Meal, lightness, speed or diet cues with saved profile suffice to show choices. Do
            // not bounce clear meal requests with an unnecessary clarifying question.
            if (
              proposal.intent === 'CLARIFY' &&
              !cartNow.lines.length &&
              !refs.displayedOptions?.length &&
              !/^(?:something\s+nice|anything|surprise\s+me|what\s+should\s+i\s+eat)\s*[.?!]*$/i.test(
                userText.trim()
              ) &&
              (analysis.detectedTask.diet !== undefined ||
                /\b(?:breakfast|lunch|dinner|meal|snack|light|healthy|quick|fast|mild|spicy|food|khana)\b/i.test(
                  userText
                ))
            ) {
              const candidate = (await fallbackInterpreter.interpret(modelCtx)).proposal;
              if (candidate.intent === 'DISCOVER') proposal = candidate;
            }

            // Reject model price caps copied from an ETA-only request.
            if (analysis.detectedTask.max_eta !== undefined && analysis.detectedTask.max_total === undefined &&
                (proposal.criteria?.max_price !== undefined || proposal.restrictions?.max_total !== undefined) &&
                !/₹|\b(?:rs|inr|rupees?|budget)\b/i.test(userText)) {
              proposal = (await fallbackInterpreter.interpret(modelCtx)).proposal;
            }

            // Merge deterministic constraints so model omissions never weaken safety, while allowing
            // new discovery topics to replace stale cuisine filters when cart is empty.
            const rawMergedTask = mergeTasks(
              mergeTasks(existingTask, proposal.restrictions),
              analysis.detectedTask
            );
            const mergedTask: Task = { ...rawMergedTask };
            if (
              proposal.intent === 'DISCOVER' &&
              cartNow.lines.length === 0 &&
              proposal.restrictions?.cuisine === undefined &&
              analysis.detectedTask.cuisine === undefined
            ) {
              delete mergedTask.cuisine;
            }

            // Persist new task constraints onto active cart if cart exists and constraints tightened
            let latestCart = cartNow;
            let stopTurnEarly = false;
            if (
              latestCart.ref !== null &&
              Object.keys(mergedTask).length > 0 &&
              JSON.stringify(mergedTask) !== JSON.stringify(latestCart.task)
            ) {
              try {
                latestCart = await mcp.addToCart({
                  action: 'CONSTRAINTS',
                  expected: latestCart.ref,
                  task: mergedTask,
                  request_id: `genie-constraints-${turn.id}`
                });
                pushEvent({ type: 'cart', payload: { cart: latestCart } });
              } catch (err) {
                if (
                  err instanceof DomainError &&
                  (err.code === 'DIET_CONFLICT' ||
                    err.code === 'ALLERGEN_CONFLICT' ||
                    err.code === 'BUDGET_LIMIT' ||
                    err.code === 'ETA_LIMIT')
                ) {
                  await updateConversationRefsAndTask(refs, mergedTask);
                  pushEvent({
                    type: 'text_delta',
                    payload: {
                      text: `Saved your updated restriction, but an existing cart item conflicts (${err.message}). Please remove or replace the conflicting item before checkout.`
                    }
                  });
                  terminalStatus = 'waiting';
                  stopTurnEarly = true;
                } else {
                  throw err;
                }
              }
            } else {
              await updateConversationRefsAndTask(refs, mergedTask);
            }

            if (!stopTurnEarly) {
            // Execute proposal intent
            switch (proposal.intent) {
              case 'UNSUPPORTED': {
                pushEvent({
                  type: 'text_delta',
                  payload: {
                    text: 'I cannot fulfill that request. Please ask to search dishes, edit your cart, review checkout, or track an order.'
                  }
                });
                terminalStatus = 'complete';
                break;
              }

              case 'CLARIFY': {
                const msg = analysis.isQualifiedAssentEdit
                  ? 'Please specify the exact quantity or item change you want before reviewing your order.'
                  : 'Would you prefer a light snack or a full meal, and do you have a cuisine or budget in mind?';
                pushEvent({ type: 'text_delta', payload: { text: msg } });
                terminalStatus = 'waiting';
                break;
              }

              case 'DISCOVER': {
                const searchInput: {
                  city: typeof profile.city;
                  limit: number;
                  query?: string;
                  max_price?: number;
                  max_eta?: number;
                  veg_only?: boolean;
                  task?: Task;
                } = {
                  city: profile.city,
                  limit: 10,
                  ...(proposal.criteria?.query ? { query: proposal.criteria.query } : {}),
                  ...(mergedTask.max_total !== undefined
                    ? { max_price: mergedTask.max_total }
                    : proposal.criteria?.max_price !== undefined
                      ? { max_price: proposal.criteria.max_price }
                      : {}),
                  ...(mergedTask.max_eta !== undefined ? { max_eta: mergedTask.max_eta } : {}),
                  ...(mergedTask.diet === 'veg' || mergedTask.diet === 'jain' ? { veg_only: true } : {}),
                  ...(Object.keys(mergedTask).length > 0 ? { task: mergedTask } : {})
                };

                const searchOut = await mcp.searchRestaurants(searchInput);
                const rawCandidates: DisplayedOptionRef[] = [];
                for (const group of searchOut.results) {
                  for (const dish of group.matches) {
                    rawCandidates.push({
                      option_id: `opt_${rawCandidates.length + 1}`,
                      restaurant: group.restaurant,
                      dish
                    });
                  }
                }

                const wantsLight = /\b(?:light|healthy|salad|mild)\b/i.test(
                  `${userText} ${proposal.comparison ?? ''}`
                );
                const wantsQuick = /\b(?:quick|fast|soon|hurry)\b/i.test(
                  `${userText} ${proposal.comparison ?? ''}`
                );
                if (wantsLight || wantsQuick) {
                  const scoreCandidate = (ref: DisplayedOptionRef): number => {
                    let s = 0;
                    if (wantsLight) {
                      if (ref.dish.spice_level <= 2) s += 40;
                      if (ref.restaurant.cuisine === 'Healthy' || ref.restaurant.cuisine === 'South Indian') s += 25;
                      if (/\b(?:idli|upma|poha|khichdi|salad|sprouts|dosa|soup|vada)\b/i.test(ref.dish.name)) s += 20;
                      if (ref.dish.price <= 300) s += 5;
                    }
                    if (wantsQuick && ref.dish.eta_minutes !== null) {
                      s += Math.max(0, 60 - ref.dish.eta_minutes);
                    }
                    return s;
                  };
                  rawCandidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
                }

                const newOptions: DisplayedOptionRef[] = rawCandidates.slice(0, 10).map((c, idx) => ({
                  option_id: `opt_${idx + 1}`,
                  restaurant: c.restaurant,
                  dish: c.dish
                }));

                await updateConversationRefsAndTask(
                  {
                    ...refs,
                    displayedOptions: newOptions,
                    optionQuantity: analysis.detectedQuantity ?? proposal.quantity ?? 1,
                    ...(newOptions[0]
                      ? { lastRestaurantId: newOptions[0].restaurant.restaurant_id }
                      : {})
                  },
                  mergedTask
                );

                if (newOptions.length === 0) {
                  if (refs.displayedOptions?.length) pushEvent({ type: 'options', payload: { items: [] } });
                  const allergenConflict = detectQueryAllergenConflict(
                    userText,
                    profile.allergens,
                    mergedTask.exclude_allergens
                  );
                  if (allergenConflict) {
                    const altSearch = await mcp.searchRestaurants({
                      city: profile.city,
                      limit: 3,
                      ...(Object.keys(mergedTask).length > 0 ? { task: mergedTask } : {})
                    });
                    const altOptions: DisplayedOptionRef[] = [];
                    let altNum = 0;
                    for (const g of altSearch.results) {
                      for (const d of g.matches) {
                        altNum += 1;
                        altOptions.push({ option_id: `opt_${altNum}`, restaurant: g.restaurant, dish: d });
                        if (altOptions.length >= 3) break;
                      }
                      if (altOptions.length >= 3) break;
                    }
                    if (altOptions.length > 0) {
                      await updateConversationRefsAndTask(
                        { ...refs, optionQuantity: analysis.detectedQuantity ?? 1, displayedOptions: altOptions },
                        mergedTask
                      );
                      pushEvent({ type: 'options', payload: { items: altOptions } });
                    }
                    pushEvent({
                      type: 'text_delta',
                      payload: {
                        text: `That conflicts with your ${allergenConflict} allergy restriction, so those items are excluded. ${altOptions.length > 0 ? `Here are ${altOptions.length} compatible alternative(s) in ${profile.city}.` : `No compatible alternatives were found in ${profile.city}.`}`
                      }
                    });
                  } else {
                    pushEvent({
                      type: 'text_delta',
                      payload: {
                        text: analysis.detectedTask.exclude_allergens?.length
                          ? `No matching dishes meet your filters. I won’t suggest dishes containing ${analysis.detectedTask.exclude_allergens.join(', ')}. Would you like other options with the same restrictions?`
                          : `No matching dishes were found in ${profile.city} for those filters. You can relax your budget, ETA, or query and try again.`
                      }
                    });
                  }
                  terminalStatus = 'waiting';
                } else {
                  pushEvent({ type: 'options', payload: { items: newOptions } });
                  const combinedExcluded = [
                    ...new Set([...profile.allergens, ...(mergedTask.exclude_allergens ?? [])])
                  ];
                  const fitNote = [
                    mergedTask.diet ?? profile.diet,
                    ...combinedExcluded.map((a) => `${a}-free`),
                    ...(wantsLight ? ['light/mild picks first'] : []),
                    ...(wantsQuick ? ['fastest ETA first'] : []),
                    ...(mergedTask.max_total !== undefined
                      ? [`${mergedTask.exclusive ? 'under' : 'up to'} ₹${mergedTask.max_total}`]
                      : [])
                  ].join(', ');
                  const previewNames = newOptions
                    .slice(0, 3)
                    .map((o, idx) => {
                      const etaText = o.dish.eta_minutes !== null ? `, ~${o.dish.eta_minutes} min ETA` : '';
                      return `${idx + 1}. ${o.dish.name} (${o.restaurant.name}) ₹${o.dish.price} [${o.dish.veg_type}, spice ${o.dish.spice_level}/5${etaText}]`;
                    })
                    .join('; ');
                  const qtyNote =
                    proposal.quantity !== undefined
                      ? ` (proposed quantity: ${proposal.quantity}; serving size is not specified by the menu)`
                      : '';
                  pushEvent({
                    type: 'text_delta',
                    payload: {
                      text: `Found ${newOptions.length} option(s) matching ${fitNote}: ${previewNames}.${qtyNote}`
                    }
                  });
                  terminalStatus = 'complete';
                }
                break;
              }

              case 'MENU': {
                const target = proposal.target?.trim() ?? '';
                let restaurantId: string | undefined;
                if (/^R\d{3}$/i.test(target)) {
                  restaurantId = target.toUpperCase();
                } else {
                  const searchOut = await mcp.searchRestaurants({
                    city: profile.city,
                    limit: 50,
                    ...(target.length > 0 ? { query: target } : {})
                  });
                  const targetLower = target.toLowerCase();
                  const exactOrSub = searchOut.results.find(
                    (g) =>
                      g.restaurant.name.toLowerCase() === targetLower ||
                      (targetLower.length >= 3 &&
                        g.restaurant.name.toLowerCase().includes(targetLower))
                  );
                  if (exactOrSub) {
                    restaurantId = exactOrSub.restaurant.restaurant_id;
                  }
                }

                if (!restaurantId) {
                  await updateConversationRefsAndTask({ ...refs, displayedOptions: [] }, mergedTask);
                  if (refs.displayedOptions?.length) pushEvent({ type: 'options', payload: { items: [] } });
                  pushEvent({
                    type: 'text_delta',
                    payload: {
                      text: `I could not find an open restaurant matching "${target}" in ${profile.city}.`
                    }
                  });
                  terminalStatus = 'waiting';
                  break;
                }

                const menuOut = await mcp.getMenu({
                  restaurant_id: restaurantId,
                  limit: 10,
                  ...(Object.keys(mergedTask).length > 0 ? { task: mergedTask } : {})
                });

                const newOptions: DisplayedOptionRef[] = menuOut.dishes.map((dish, idx) => ({
                  option_id: `opt_${idx + 1}`,
                  restaurant: menuOut.restaurant,
                  dish
                }));

                await updateConversationRefsAndTask(
                  {
                    ...refs,
                    displayedOptions: newOptions,
                    optionQuantity: analysis.detectedQuantity ?? proposal.quantity ?? 1,
                    lastRestaurantId: menuOut.restaurant.restaurant_id
                  },
                  mergedTask
                );

                if (newOptions.length === 0) {
                  if (refs.displayedOptions?.length) pushEvent({ type: 'options', payload: { items: [] } });
                  pushEvent({
                    type: 'text_delta',
                    payload: {
                      text: `${menuOut.restaurant.name} has no dishes matching your current restrictions.`
                    }
                  });
                  terminalStatus = 'waiting';
                } else {
                  pushEvent({ type: 'options', payload: { items: newOptions } });
                  pushEvent({
                    type: 'text_delta',
                    payload: {
                      text: `Showing ${newOptions.length} eligible dish(es) from ${menuOut.restaurant.name}.`
                    }
                  });
                  terminalStatus = 'complete';
                }
                break;
              }

              case 'SELECT':
              case 'ADD': {
                let chosenOption: DisplayedOptionRef | undefined;
                if (proposal.option_id) {
                  chosenOption = refs.displayedOptions?.find(
                    (o) => o.option_id === proposal.option_id
                  );
                }
                const qty = analysis.detectedQuantity ?? proposal.quantity ?? (chosenOption ? refs.optionQuantity : undefined) ?? 1;

                if (!chosenOption && proposal.target) {
                  if (/^D\d{4}$/i.test(proposal.target.trim())) {
                    const directDishId = proposal.target.trim().toUpperCase();
                    const updatedCart = await mcp.addToCart({
                      dish_id: directDishId,
                      quantity: qty,
                      ...(latestCart.ref ? { expected: latestCart.ref } : {}),
                      ...(!latestCart.ref && Object.keys(mergedTask).length > 0
                        ? { task: mergedTask }
                        : {}),
                      request_id: `genie-add-${turn.id}`
                    });
                    pushEvent({ type: 'cart', payload: { cart: updatedCart } });
                    pushEvent({
                      type: 'text_delta',
                      payload: { text: `Added ${directDishId} (qty ${qty}) to your cart.` }
                    });
                    terminalStatus = 'complete';
                    break;
                  }

                  // Check displayed options first, then search
                  const tLower = proposal.target.toLowerCase();
                  const fromDisplayed = (refs.displayedOptions ?? []).filter((o) =>
                    o.dish.name.toLowerCase().includes(tLower)
                  );
                  if (fromDisplayed.length === 1) {
                    chosenOption = fromDisplayed[0];
                  } else if (fromDisplayed.length > 1) {
                    const summaryList = fromDisplayed
                      .slice(0, 5)
                      .map((o, idx) => `${idx + 1}. ${o.dish.name} (${o.dish.dish_id}, ₹${o.dish.price}, ${o.restaurant.name})`)
                      .join('; ');
                    pushEvent({ type: 'options', payload: { items: fromDisplayed } });
                    pushEvent({
                      type: 'text_delta',
                      payload: {
                        text: `Multiple displayed items match "${proposal.target}": ${summaryList}. Which option number would you like?`
                      }
                    });
                    terminalStatus = 'waiting';
                    break;
                  } else {
                    const searchRes = await mcp.searchRestaurants({
                      city: profile.city,
                      query: proposal.target,
                      limit: 5,
                      ...(Object.keys(mergedTask).length > 0 ? { task: mergedTask } : {})
                    });
                    const candidates: DisplayedOptionRef[] = [];
                    let n = 0;
                    for (const g of searchRes.results) {
                      for (const d of g.matches) {
                        n += 1;
                        candidates.push({ option_id: `opt_${n}`, restaurant: g.restaurant, dish: d });
                      }
                    }
                    if (candidates.length === 0) {
                      await updateConversationRefsAndTask({ ...refs, displayedOptions: [] }, mergedTask);
                      if (refs.displayedOptions?.length) pushEvent({ type: 'options', payload: { items: [] } });
                      const allergenConflict = detectQueryAllergenConflict(
                        proposal.target,
                        profile.allergens,
                        mergedTask.exclude_allergens
                      );
                      if (allergenConflict) {
                        const altSearch = await mcp.searchRestaurants({
                          city: profile.city,
                          limit: 3,
                          ...(Object.keys(mergedTask).length > 0 ? { task: mergedTask } : {})
                        });
                        const altOptions: DisplayedOptionRef[] = [];
                        let altNum = 0;
                        for (const g of altSearch.results) {
                          for (const d of g.matches) {
                            altNum += 1;
                            altOptions.push({ option_id: `opt_${altNum}`, restaurant: g.restaurant, dish: d });
                            if (altOptions.length >= 3) break;
                          }
                          if (altOptions.length >= 3) break;
                        }
                        if (altOptions.length > 0) {
                          await updateConversationRefsAndTask(
                            { ...refs, optionQuantity: analysis.detectedQuantity ?? 1, displayedOptions: altOptions },
                            mergedTask
                          );
                          pushEvent({ type: 'options', payload: { items: altOptions } });
                        }
                        pushEvent({
                          type: 'text_delta',
                          payload: {
                            text: `"${proposal.target}" conflicts with your ${allergenConflict} allergy restriction. ${altOptions.length > 0 ? `Here are compatible alternatives in ${profile.city}.` : `No compatible alternatives were found in ${profile.city}.`}`
                          }
                        });
                      } else {
                        pushEvent({
                          type: 'text_delta',
                          payload: {
                            text: `No eligible dish matching "${proposal.target}" was found in ${profile.city}.`
                          }
                        });
                      }
                      terminalStatus = 'waiting';
                      break;
                    }
                    if (candidates.length === 1) {
                      chosenOption = candidates[0];
                    } else {
                      const sliced = candidates.slice(0, 10);
                      const summaryList = sliced
                        .slice(0, 5)
                        .map((o, idx) => `${idx + 1}. ${o.dish.name} (${o.dish.dish_id}, ₹${o.dish.price}, ${o.restaurant.name})`)
                        .join('; ');
                      await updateConversationRefsAndTask(
                        { ...refs, optionQuantity: qty, displayedOptions: sliced },
                        mergedTask
                      );
                      pushEvent({ type: 'options', payload: { items: sliced } });
                      pushEvent({
                        type: 'text_delta',
                        payload: {
                          text: `Found ${candidates.length} matching options for "${proposal.target}": ${summaryList}. Select one to add it.`
                        }
                      });
                      terminalStatus = 'waiting';
                      break;
                    }
                  }
                }

                if (!chosenOption) {
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: 'Which option would you like to add?' }
                  });
                  terminalStatus = 'waiting';
                  break;
                }

                if (
                  latestCart.restaurant &&
                  latestCart.lines.length > 0 &&
                  latestCart.restaurant.restaurant_id !== chosenOption.restaurant.restaurant_id
                ) {
                  await updateConversationRefsAndTask(
                    {
                      ...refs,
                      pendingSwitch: { dishId: chosenOption.dish.dish_id, quantity: qty }
                    },
                    mergedTask,
                    { pendingKind: 'SWITCH_CONFIRM' }
                  );
                  pushEvent({
                    type: 'text_delta',
                    payload: {
                      text: `Your cart has items from ${latestCart.restaurant.name}. Switch to ${chosenOption.restaurant.name}?`
                    }
                  });
                  terminalStatus = 'waiting';
                  break;
                }

                const addedCart = await mcp.addToCart({
                  dish_id: chosenOption.dish.dish_id,
                  quantity: qty,
                  ...(latestCart.ref ? { expected: latestCart.ref } : {}),
                  ...(!latestCart.ref && Object.keys(mergedTask).length > 0
                    ? { task: mergedTask }
                    : {}),
                  request_id: `genie-add-${turn.id}`
                });
                pushEvent({ type: 'cart', payload: { cart: addedCart } });
                pushEvent({
                  type: 'text_delta',
                  payload: {
                    text: `Added ${qty}x ${chosenOption.dish.name} to your cart (total ₹${addedCart.totals.total}).`
                  }
                });
                terminalStatus = 'complete';
                break;
              }

              case 'SET': {
                if (!latestCart.ref || latestCart.lines.length === 0) {
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: 'Your cart is empty. Which dish would you like to order?' }
                  });
                  terminalStatus = 'waiting';
                  break;
                }
                const targetLine =
                  latestCart.lines.length === 1
                    ? { kind: 'single' as const, line: latestCart.lines[0]! }
                    : proposal.target && proposal.target !== 'current_item'
                      ? findMatchingCartLine(latestCart, proposal.target)
                      : { kind: 'ambiguous' as const, matches: latestCart.lines };

                if (targetLine.kind !== 'single') {
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: 'Which item in your cart should I update?' }
                  });
                  terminalStatus = 'waiting';
                  break;
                }

                const hadActiveCheckout =
                  conv.currentQuestionId !== null && conv.pendingKind === 'CHECKOUT';
                const newQty = proposal.quantity ?? 1;
                const setCart = await mcp.addToCart({
                  action: 'SET',
                  expected: latestCart.ref,
                  dish_id: targetLine.line.dish_id,
                  quantity: newQty,
                  request_id: `genie-set-${turn.id}`
                });
                if (conv.currentQuestionId !== null) {
                  challengeSlots.delete(conv.currentQuestionId);
                  await updateConversationRefsAndTask(refs, mergedTask, {
                    currentQuestionId: null,
                    pendingKind: null,
                    pendingPreviewId: null,
                    pendingCartId: null,
                    expectedCartRev: null
                  });
                }
                pushEvent({ type: 'cart', payload: { cart: setCart } });
                pushEvent({
                  type: 'text_delta',
                  payload: {
                    text: `Set ${targetLine.line.name} quantity to ${newQty} (total ₹${setCart.totals.total}).`
                  }
                });
                if (analysis.isQualifiedAssentEdit && hadActiveCheckout && setCart.ref !== null) {
                  await issueCheckoutPreview(setCart.ref, mergedTask);
                } else {
                  terminalStatus = 'complete';
                }
                break;
              }

              case 'REMOVE': {
                if (!latestCart.ref || latestCart.lines.length === 0) {
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: 'Your cart is already empty.' }
                  });
                  terminalStatus = 'complete';
                  break;
                }
                const match = proposal.target
                  ? findMatchingCartLine(latestCart, proposal.target)
                  : latestCart.lines.length === 1
                    ? { kind: 'single' as const, line: latestCart.lines[0]! }
                    : { kind: 'none' as const };

                if (match.kind !== 'single') {
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: 'Which cart item would you like to remove?' }
                  });
                  terminalStatus = 'waiting';
                  break;
                }

                const removedCart = await mcp.addToCart({
                  action: 'REMOVE',
                  expected: latestCart.ref,
                  dish_id: match.line.dish_id,
                  request_id: `genie-rm-${turn.id}`
                });
                pushEvent({ type: 'cart', payload: { cart: removedCart } });
                pushEvent({
                  type: 'text_delta',
                  payload: { text: `Removed ${match.line.name} from your cart.` }
                });
                terminalStatus = 'complete';
                break;
              }

              case 'SWAP': {
                if (!latestCart.ref || !latestCart.restaurant || latestCart.lines.length === 0) {
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: 'Your cart is empty; nothing to swap.' }
                  });
                  terminalStatus = 'waiting';
                  break;
                }
                const match = proposal.target
                  ? findMatchingCartLine(latestCart, proposal.target)
                  : latestCart.lines.length === 1
                    ? { kind: 'single' as const, line: latestCart.lines[0]! }
                    : { kind: 'none' as const };

                if (match.kind !== 'single') {
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: 'Which item in your cart would you like to swap?' }
                  });
                  terminalStatus = 'waiting';
                  break;
                }

                const menuOut = await mcp.getMenu({
                  restaurant_id: latestCart.restaurant.restaurant_id,
                  limit: 50,
                  ...(Object.keys(mergedTask).length > 0 ? { task: mergedTask } : {})
                });
                const currentDish = menuOut.dishes.find(
                  (d) => d.dish_id === match.line.dish_id
                );
                const maxSpice = currentDish ? currentDish.spice_level - 1 : 2;
                const candidates = menuOut.dishes.filter(
                  (d) =>
                    d.dish_id !== match.line.dish_id &&
                    (proposal.comparison === 'less_spicy'
                      ? d.spice_level <= maxSpice
                      : true)
                );

                if (candidates.length === 0) {
                  pushEvent({
                    type: 'text_delta',
                    payload: {
                      text: `No compatible lower-spice replacement was found at ${latestCart.restaurant.name}. Kept ${match.line.name} in your cart.`
                    }
                  });
                  terminalStatus = 'complete';
                  break;
                }

                const replacement = candidates[0]!;
                await updateConversationRefsAndTask(
                  {
                    ...refs,
                    pendingSwap: {
                      oldDishId: match.line.dish_id,
                      newDishId: replacement.dish_id,
                      newDishName: replacement.name,
                      quantity: match.line.quantity
                    }
                  },
                  mergedTask,
                  { pendingKind: 'SWAP_CONFIRM' }
                );
                pushEvent({
                  type: 'text_delta',
                  payload: {
                    text: `Would you like to swap ${match.line.name} (qty ${match.line.quantity}) for ${replacement.name} (spice ${replacement.spice_level}, ₹${replacement.price})?`
                  }
                });
                terminalStatus = 'waiting';
                break;
              }

              case 'CHECKOUT_REQUEST': {
                if (!latestCart.ref || latestCart.lines.length === 0) {
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: 'Your cart is empty. Add a dish before reviewing your order.' }
                  });
                  terminalStatus = 'waiting';
                  break;
                }
                await issueCheckoutPreview(latestCart.ref, mergedTask);
                break;
              }

              case 'TRACK': {
                const turnsList = await db.read((tx) =>
                  tx.listTurnsByConversation(actor.owner, conversationId)
                );
                const latestOrderId = [...turnsList]
                  .reverse()
                  .find((t) => t.resultingOrderId !== null)?.resultingOrderId;
                const orderId = isOrderListReference(proposal.target) ?? latestOrderId;
                if (!orderId) {
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: 'Which order ID would you like me to track?' }
                  });
                  terminalStatus = 'waiting';
                  break;
                }
                const order = await mcp.trackOrder(orderId);
                pushEvent({ type: 'order', payload: { order } });
                pushEvent({
                  type: 'text_delta',
                  payload: {
                    text: `Order ${order.order_id} from ${order.restaurant_name} is ${order.status}.`
                  }
                });
                terminalStatus = 'complete';
                break;
              }

              case 'CANCEL_REQUEST': {
                const turnsList = await db.read((tx) =>
                  tx.listTurnsByConversation(actor.owner, conversationId)
                );
                const latestOrderId = [...turnsList]
                  .reverse()
                  .find((t) => t.resultingOrderId !== null)?.resultingOrderId;
                const orderId = isOrderListReference(proposal.target) ?? latestOrderId;
                if (!orderId) {
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: 'Which order ID would you like to cancel?' }
                  });
                  terminalStatus = 'waiting';
                  break;
                }
                try {
                  const cancelled = await mcp.cancelOrder(orderId, `genie-cancel-${turn.id}`);
                  pushEvent({ type: 'order', payload: { order: cancelled } });
                  pushEvent({
                    type: 'text_delta',
                    payload: { text: `Order ${cancelled.order_id} has been cancelled.` }
                  });
                  terminalStatus = 'complete';
                } catch (err) {
                  if (err instanceof DomainError && err.code === 'CANCEL_WINDOW_CLOSED') {
                    const current = await mcp.trackOrder(orderId);
                    pushEvent({ type: 'order', payload: { order: current } });
                    pushEvent({
                      type: 'text_delta',
                      payload: {
                        text: `Order ${current.order_id} is already ${current.status} and can no longer be cancelled.`
                      }
                    });
                    terminalStatus = 'complete';
                    break;
                  }
                  throw err;
                }
                break;
              }
            }
            }
          }
        }
      } catch (err) {
        terminalStatus = 'failed';
        const traceId = ids.nextId('tr');
        const { envelope } = toErrorEnvelope(err, traceId);
        if (err instanceof DomainError && (err.code === 'DIET_CONFLICT' || err.code === 'ALLERGEN_CONFLICT')) {
          violations.push(err.code);
        }
        pushEvent({ type: 'error', payload: envelope });
        const userMessage =
          err instanceof DomainError && err.code === 'TEMPORARY_FAILURE'
            ? 'I could not check that right now because the lookup timed out or failed transiently. Please try again.'
            : envelope.error.message;
        pushEvent({ type: 'text_delta', payload: { text: userMessage } });
      } finally {
        await mcp.close();
      }

      pushEvent({ type: 'done', payload: { status: terminalStatus } });

      // Persist safe result & final status
      await db.withTransaction([`owner:${actor.owner}`, `conv:${conversationId}`], async (tx) => {
        const freshTurn = await tx.getTurnById(actor.owner, turn.id);
        if (freshTurn && freshTurn.state !== 'SUPERSEDED') {
          await tx.updateTurn({
            ...freshTurn,
            state: terminalStatus === 'failed' ? 'FAILED' : 'COMPLETE',
            displayResult: events,
            toolSummary: mcp.traces,
            updatedAt: clock.toISOString()
          });
        }
      });

      onTurnMetrics?.({
        owner: actor.owner,
        conversationId,
        turnId: turn.id,
        latencyMs: Math.max(0, clock.nowMs() - startMs),
        toolCalls: mcp.traces.length,
        inputTokens: inputTokensTotal,
        outputTokens: outputTokensTotal,
        cachedTokens: cachedTokensTotal,
        violations,
        status: terminalStatus
      });

      return events;
    }
  };
}
