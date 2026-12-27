import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export const ORDER_STATES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED'
] as const;

export const CANONICAL_ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut'
] as const;

export type CanonicalAllergen = (typeof CANONICAL_ALLERGENS)[number];

export const ALLERGEN_ALIASES: Record<string, CanonicalAllergen> = {
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  egg: 'egg',
  eggs: 'egg',
  gluten: 'gluten',
  wheat: 'gluten',
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongfali: 'peanut',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  tree_nut: 'tree_nut',
  'tree_nuts': 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  pistachio: 'tree_nut',
  pistachios: 'tree_nut'
};

export const moneySchema = z
  .number()
  .min(0)
  .max(90071992547409.9)
  .refine((v) => Number.isFinite(v) && Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, {
    message: 'Money must have at most 2 decimal places'
  });

export function rupeesToPaise(inr: number): number {
  if (!Number.isFinite(inr) || inr < 0 || inr > 90071992547409.9) {
    throw new RangeError(`Invalid INR amount: ${inr}`);
  }
  const scaled = Math.round(inr * 100);
  if (Math.abs(inr * 100 - scaled) >= 1e-9) {
    throw new RangeError(`INR amount exceeds 2 decimal places: ${inr}`);
  }
  if (!Number.isSafeInteger(scaled)) {
    throw new RangeError(`Paise integer overflow: ${inr}`);
  }
  return scaled;
}

export function paiseToRupees(paise: number): number {
  if (!Number.isSafeInteger(paise) || paise < 0) {
    throw new RangeError(`Invalid paise amount: ${paise}`);
  }
  return paise / 100;
}

export const revSchema = z.number().int().min(1).max(9007199254740991);
const nonemptyStr = z.string().min(1);

export const ProfileInputSchema = z
  .object({
    diet: z.enum(DIETS),
    city: z.enum(CITIES),
    allergens: z.array(nonemptyStr),
    budget: moneySchema
  })
  .strict();

export const DestinationInputSchema = z
  .object({
    label: nonemptyStr,
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180)
  })
  .strict();

export const ProfileWriteSchema = z
  .object({
    diet: z.enum(DIETS),
    city: z.enum(CITIES),
    allergens: z.array(nonemptyStr),
    budget: moneySchema,
    address: DestinationInputSchema.optional(),
    expected_profile_rev: revSchema.optional()
  })
  .strict();

export const DestinationSchema = DestinationInputSchema.extend({
  simulated: z.boolean()
}).strict();

export const ProfileSchema = z
  .object({
    diet: z.enum(DIETS),
    city: z.enum(CITIES),
    allergens: z.array(nonemptyStr),
    budget: moneySchema.nullable(),
    address: DestinationSchema.nullable(),
    profile_rev: revSchema
  })
  .strict();

export const RefSchema = z
  .object({
    cart_id: nonemptyStr,
    cart_rev: revSchema
  })
  .strict();

export const TaskSchema = z
  .object({
    exclude_allergens: z.array(nonemptyStr).optional(),
    diet: z.enum(DIETS).optional(),
    max_total: moneySchema.optional(),
    exclusive: z.boolean().optional(),
    max_eta: z.number().int().min(0).optional(),
    min_spice: z.number().int().min(0).max(5).optional(),
    max_spice: z.number().int().min(0).max(5).optional(),
    cuisine: nonemptyStr.optional()
  })
  .strict()
  .refine((t) => t.exclusive === undefined || t.max_total !== undefined, {
    message: 'exclusive requires max_total'
  });

export const RestaurantSchema = z
  .object({
    restaurant_id: nonemptyStr,
    name: nonemptyStr,
    city: z.enum(CITIES),
    cuisine: nonemptyStr,
    rating: z.number().min(0).max(5),
    is_open: z.boolean(),
    open_hours: nonemptyStr
  })
  .strict();

export const DishSchema = z
  .object({
    dish_id: nonemptyStr,
    name: nonemptyStr,
    veg_type: z.enum(VEG_TYPES),
    jain_friendly: z.boolean(),
    allergens: z.array(nonemptyStr),
    restaurant_id: nonemptyStr,
    spice_level: z.number().int().min(0).max(5),
    price: moneySchema,
    prep_minutes: z.number().int().min(1).max(9007199254740991),
    rating: z.number().min(0).max(5),
    eta_minutes: z.number().int().min(0).nullable()
  })
  .strict();

export const LineSchema = z
  .object({
    dish_id: nonemptyStr,
    name: nonemptyStr,
    veg_type: z.enum(VEG_TYPES),
    jain_friendly: z.boolean(),
    allergens: z.array(nonemptyStr),
    quantity: z.number().int().min(1).max(100),
    unit_price: moneySchema,
    line_total: moneySchema
  })
  .strict();

export const TotalsSchema = z
  .object({
    subtotal: moneySchema,
    fees: moneySchema,
    total: moneySchema,
    currency: z.literal('INR')
  })
  .strict();

export const CartSchema = z
  .object({
    ref: RefSchema.nullable(),
    restaurant: RestaurantSchema.nullable(),
    lines: z.array(LineSchema),
    totals: TotalsSchema,
    task: TaskSchema,
    eta_minutes: z.number().int().min(0).nullable(),
    review_required: z.boolean(),
    violations: z.array(nonemptyStr)
  })
  .strict();

export const QuoteSchema = z
  .object({
    expires_at: z.string().datetime({ offset: true }),
    cart: CartSchema,
    address: DestinationSchema,
    high_required: z.boolean(),
    confirmation_id: nonemptyStr,
    step: z.enum(['BUDGET', 'NORMAL']),
    effective_diet_types: z.array(z.enum(VEG_TYPES)),
    require_jain: z.boolean(),
    exclude_allergens: z.array(nonemptyStr)
  })
  .strict();

export const PublicQuoteSchema = z
  .object({
    expires_at: z.string().datetime({ offset: true }),
    cart: CartSchema,
    address: DestinationSchema,
    high_required: z.boolean(),
    effective_diet_types: z.array(z.enum(VEG_TYPES)),
    require_jain: z.boolean(),
    exclude_allergens: z.array(nonemptyStr)
  })
  .strict();

export const OrderSchema = z
  .object({
    order_id: nonemptyStr,
    restaurant_id: nonemptyStr,
    restaurant_name: nonemptyStr,
    lines: z.array(LineSchema),
    totals: TotalsSchema,
    address: DestinationSchema,
    eta_minutes: z.number().int().min(0),
    placed_at: z.string().datetime({ offset: true }),
    status: z.enum(ORDER_STATES),
    seq: revSchema
  })
  .strict();

const requestIdSchema = z.string().min(1).max(128);
const qtySchema = z.number().int().min(1).max(100);

export const EditSchema = z.union([
  z
    .object({
      dish_id: nonemptyStr,
      action: z.literal('ADD').optional(),
      quantity: qtySchema.optional(),
      expected: RefSchema.optional(),
      task: TaskSchema.optional(),
      request_id: requestIdSchema.optional()
    })
    .strict(),
  z
    .object({
      action: z.literal('SET'),
      expected: RefSchema,
      dish_id: nonemptyStr,
      quantity: qtySchema,
      request_id: requestIdSchema.optional()
    })
    .strict(),
  z
    .object({
      action: z.literal('REMOVE'),
      expected: RefSchema,
      dish_id: nonemptyStr,
      request_id: requestIdSchema.optional()
    })
    .strict(),
  z
    .object({
      action: z.literal('SWAP'),
      expected: RefSchema,
      dish_id: nonemptyStr,
      replacement_dish_id: nonemptyStr,
      request_id: requestIdSchema.optional()
    })
    .strict(),
  z
    .object({
      action: z.literal('SWITCH'),
      expected: RefSchema,
      dish_id: nonemptyStr,
      switch_confirmed: z.literal(true),
      quantity: qtySchema.optional(),
      request_id: requestIdSchema.optional()
    })
    .strict(),
  z
    .object({
      action: z.literal('CLEAR'),
      expected: RefSchema,
      request_id: requestIdSchema.optional()
    })
    .strict(),
  z
    .object({
      action: z.literal('ABANDON'),
      expected: RefSchema,
      end_task_confirmed: z.literal(true),
      request_id: requestIdSchema.optional()
    })
    .strict(),
  z
    .object({
      action: z.literal('CONSTRAINTS'),
      expected: RefSchema,
      task: TaskSchema,
      request_id: requestIdSchema.optional()
    })
    .strict()
]);

export const PlaceSchema = z.union([
  z
    .object({
      confirmation_id: nonemptyStr,
      action: z.literal('PLACE').optional(),
      challenge: nonemptyStr.optional(),
      request_id: requestIdSchema.optional()
    })
    .strict(),
  z
    .object({
      confirmation_id: nonemptyStr,
      action: z.enum(['BUDGET', 'DECLINE']),
      request_id: requestIdSchema.optional()
    })
    .strict(),
  z
    .object({
      confirmation_id: nonemptyStr,
      action: z.literal('HIGH'),
      challenge: nonemptyStr,
      request_id: requestIdSchema.optional()
    })
    .strict(),
  z
    .object({
      confirmation_id: nonemptyStr,
      action: z.literal('STATUS')
    })
    .strict()
]);

export const DecisionSchema = z.union([
  z
    .object({
      outcome: z.literal('PLACED'),
      order: OrderSchema
    })
    .strict(),
  z
    .object({
      outcome: z.literal('APPROVAL_REQUIRED'),
      confirmation_id: nonemptyStr,
      total: moneySchema,
      expires_at: z.string().datetime({ offset: true }),
      step: z.literal('BUDGET')
    })
    .strict(),
  z
    .object({
      outcome: z.literal('APPROVAL_REQUIRED'),
      confirmation_id: nonemptyStr,
      total: moneySchema,
      expires_at: z.string().datetime({ offset: true }),
      step: z.enum(['NORMAL', 'HIGH']),
      challenge: nonemptyStr
    })
    .strict(),
  z
    .object({
      outcome: z.enum(['UNKNOWN', 'DECLINED', 'NOT_PLACED'])
    })
    .strict()
]);

export const ErrorSchema = z
  .object({
    error: z
      .object({
        code: nonemptyStr,
        message: nonemptyStr,
        retryable: z.boolean(),
        trace_id: nonemptyStr
      })
      .strict()
  })
  .strict();

export const QuestionSchema = z
  .object({
    question_id: nonemptyStr,
    step: z.enum(['BUDGET', 'NORMAL', 'HIGH']),
    quote: PublicQuoteSchema
  })
  .strict();

export const TurnSchema = z
  .object({
    client_turn_key: requestIdSchema,
    input: z.union([
      z.object({ text: z.string().min(1).max(4000) }).strict(),
      z
        .object({
          action: z.literal('SELECT'),
          payload: z.object({ option_id: nonemptyStr }).strict()
        })
        .strict(),
      z.object({ action: z.literal('EDIT'), payload: EditSchema }).strict(),
      z.object({ action: z.literal('REVIEW'), payload: RefSchema }).strict(),
      z
        .object({
          action: z.literal('ANSWER'),
          payload: z.object({ yes: z.boolean() }).strict()
        })
        .strict(),
      z
        .object({
          action: z.enum(['TRACK', 'CANCEL']),
          payload: z.object({ order_id: nonemptyStr }).strict()
        })
        .strict()
    ]),
    question_id: nonemptyStr.optional()
  })
  .strict()
  .refine(
    (t) => !('action' in t.input && t.input.action === 'ANSWER') || t.question_id !== undefined,
    { message: 'ANSWER action requires question_id' }
  );

export const ConversationSchema = z
  .object({
    conversation_id: nonemptyStr,
    cart: CartSchema,
    latest_turn_id: nonemptyStr.optional(),
    pending_question: QuestionSchema.optional(),
    checkout: z
      .union([
        z.object({ state: z.enum(['PENDING', 'UNKNOWN', 'NOT_PLACED']) }).strict(),
        z.object({ state: z.literal('PLACED'), order: OrderSchema }).strict()
      ])
      .optional()
  })
  .strict();

export const MCP_TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order'
] as const;

export const TurnEventSchema = z.union([
  z
    .object({
      turn_id: nonemptyStr,
      seq: revSchema,
      type: z.literal('text_delta'),
      payload: z.object({ text: nonemptyStr }).strict()
    })
    .strict(),
  z
    .object({
      turn_id: nonemptyStr,
      seq: revSchema,
      type: z.literal('tool_start'),
      payload: z.object({ name: z.enum(MCP_TOOL_NAMES) }).strict()
    })
    .strict(),
  z
    .object({
      turn_id: nonemptyStr,
      seq: revSchema,
      type: z.literal('tool_end'),
      payload: z
        .object({ name: z.enum(MCP_TOOL_NAMES), ok: z.boolean(), summary: nonemptyStr })
        .strict()
    })
    .strict(),
  z
    .object({
      turn_id: nonemptyStr,
      seq: revSchema,
      type: z.literal('options'),
      payload: z
        .object({
          items: z.array(
            z
              .object({
                option_id: nonemptyStr,
                restaurant: RestaurantSchema,
                dish: DishSchema
              })
              .strict()
          )
        })
        .strict()
    })
    .strict(),
  z
    .object({
      turn_id: nonemptyStr,
      seq: revSchema,
      type: z.literal('cart'),
      payload: z.object({ cart: CartSchema }).strict()
    })
    .strict(),
  z
    .object({
      turn_id: nonemptyStr,
      seq: revSchema,
      type: z.literal('question'),
      payload: QuestionSchema
    })
    .strict(),
  z
    .object({
      turn_id: nonemptyStr,
      seq: revSchema,
      type: z.literal('order'),
      payload: z.object({ order: OrderSchema }).strict()
    })
    .strict(),
  z
    .object({
      turn_id: nonemptyStr,
      seq: revSchema,
      type: z.literal('error'),
      payload: ErrorSchema
    })
    .strict(),
  z
    .object({
      turn_id: nonemptyStr,
      seq: revSchema,
      type: z.literal('done'),
      payload: z.object({ status: z.enum(['complete', 'waiting', 'failed']) }).strict()
    })
    .strict()
]);

export const OrderEventSchema = z.union([
  z.object({ event: z.literal('snapshot'), data: OrderSchema }).strict(),
  z
    .object({
      event: z.literal('status'),
      data: z
        .object({
          order_id: nonemptyStr,
          status: z.enum(ORDER_STATES),
          seq: revSchema,
          occurred_at: z.string().datetime({ offset: true })
        })
        .strict()
    })
    .strict()
]);

export const PROPOSAL_INTENTS = [
  'DISCOVER',
  'MENU',
  'SELECT',
  'ADD',
  'SET',
  'REMOVE',
  'SWAP',
  'CHECKOUT_REQUEST',
  'TRACK',
  'CANCEL_REQUEST',
  'CLARIFY',
  'UNSUPPORTED'
] as const;

export const ProposalSchema = z
  .object({
    intent: z.enum(PROPOSAL_INTENTS),
    option_id: nonemptyStr.optional(),
    target: nonemptyStr.optional(),
    quantity: qtySchema.optional(),
    criteria: z
      .object({
        query: nonemptyStr.optional(),
        max_price: moneySchema.optional(),
        min_rating: z.number().min(0).max(5).optional()
      })
      .strict()
      .optional(),
    restrictions: TaskSchema.optional(),
    comparison: nonemptyStr.optional(),
    source_spans: z.array(nonemptyStr).min(1).optional()
  })
  .strict()
  .superRefine((val, ctx) => {
    const needsTargetOrOption = ['ADD', 'SELECT', 'SET', 'REMOVE', 'SWAP'].includes(val.intent);
    if (needsTargetOrOption) {
      if (!val.source_spans?.length) {
        ctx.addIssue({ code: 'custom', message: `${val.intent} requires source_spans` });
      }
      if (!val.option_id && !val.target) {
        ctx.addIssue({ code: 'custom', message: `${val.intent} requires option_id or target` });
      }
    }
    if (val.intent === 'SET' && val.quantity === undefined) {
      ctx.addIssue({ code: 'custom', message: 'SET requires quantity' });
    }
    if (
      ['CHECKOUT_REQUEST', 'CLARIFY', 'UNSUPPORTED'].includes(val.intent) &&
      (val.target !== undefined || val.option_id !== undefined)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: `${val.intent} does not accept target or option_id`
      });
    }
    if (val.intent === 'DISCOVER' && val.option_id !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'DISCOVER does not accept option_id' });
    }
    if (
      (val.quantity !== undefined ||
        val.restrictions !== undefined ||
        val.criteria !== undefined ||
        val.comparison !== undefined) &&
      !val.source_spans?.length
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'quantity, restrictions, criteria, and comparison require source_spans'
      });
    }
  });

export const SearchSchema = z
  .object({
    cursor: nonemptyStr.optional(),
    limit: z.number().int().min(1).max(50).optional(),
    task: TaskSchema.optional(),
    query: nonemptyStr.optional(),
    city: z.enum(CITIES).optional(),
    cuisine: nonemptyStr.optional(),
    veg_only: z.boolean().optional(),
    max_price: moneySchema.optional(),
    min_rating: z.number().min(0).max(5).optional(),
    max_eta: z.number().int().min(0).optional()
  })
  .strict();

export const ResultsSchema = z
  .object({
    results: z.array(
      z
        .object({
          restaurant: RestaurantSchema,
          matches: z.array(DishSchema)
        })
        .strict()
    ),
    next_cursor: nonemptyStr.nullable()
  })
  .strict();

export const MenuBodySchema = z
  .object({
    cursor: nonemptyStr.optional(),
    limit: z.number().int().min(1).max(50).optional(),
    task: TaskSchema.optional(),
    query: nonemptyStr.optional()
  })
  .strict();

export const MenuQuerySchema = MenuBodySchema.extend({
  restaurant_id: nonemptyStr
}).strict();

export const MenuSchema = z
  .object({
    restaurant: RestaurantSchema,
    dishes: z.array(DishSchema),
    next_cursor: nonemptyStr.nullable()
  })
  .strict();

export const EmptySchema = z.object({}).strict();

export const PreviewSchema = z
  .object({
    expected: RefSchema.optional(),
    task: TaskSchema.optional()
  })
  .strict();

export const TrackSchema = z
  .object({
    order_id: nonemptyStr
  })
  .strict();

export const CancelBodySchema = z
  .object({
    request_id: requestIdSchema.optional()
  })
  .strict();

export const CancelSchema = z
  .object({
    order_id: nonemptyStr,
    request_id: requestIdSchema.optional()
  })
  .strict();

export const CancelledSchema = OrderSchema.extend({
  status: z.literal('CANCELLED')
}).strict();

export const TokenSchema = z
  .object({
    token: nonemptyStr
  })
  .strict();

export const SessionSchema = z
  .object({
    authenticated: z.literal(true)
  })
  .strict();

export const CredentialSchema = z
  .object({
    credential_id: nonemptyStr,
    token: nonemptyStr,
    expires_at: z.string().datetime({ offset: true })
  })
  .strict();

export const NewConversationSchema = z
  .object({
    conversation_id: nonemptyStr
  })
  .strict();

export const DisplayedSchema = z
  .object({
    displayed: z.literal(true)
  })
  .strict();

export type ProfileInput = z.infer<typeof ProfileInputSchema>;
export type ProfileWrite = z.infer<typeof ProfileWriteSchema>;
export type Profile = z.infer<typeof ProfileSchema>;
export type Destination = z.infer<typeof DestinationSchema>;
export type Ref = z.infer<typeof RefSchema>;
export type Task = z.infer<typeof TaskSchema>;
export type Restaurant = z.infer<typeof RestaurantSchema>;
export type Dish = z.infer<typeof DishSchema>;
export type Line = z.infer<typeof LineSchema>;
export type Totals = z.infer<typeof TotalsSchema>;
export type Cart = z.infer<typeof CartSchema>;
export type Quote = z.infer<typeof QuoteSchema>;
export type PublicQuote = z.infer<typeof PublicQuoteSchema>;
export type Order = z.infer<typeof OrderSchema>;
export type Edit = z.infer<typeof EditSchema>;
export type Place = z.infer<typeof PlaceSchema>;
export type Decision = z.infer<typeof DecisionSchema>;
export type ErrorEnvelope = z.infer<typeof ErrorSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type Turn = z.infer<typeof TurnSchema>;
export type Conversation = z.infer<typeof ConversationSchema>;
export type TurnEvent = z.infer<typeof TurnEventSchema>;
export type OrderEvent = z.infer<typeof OrderEventSchema>;
export type Proposal = z.infer<typeof ProposalSchema>;
export type SearchInput = z.infer<typeof SearchSchema>;
export type SearchOutput = z.infer<typeof ResultsSchema>;
export type MenuBody = z.infer<typeof MenuBodySchema>;
export type MenuInput = z.infer<typeof MenuQuerySchema>;
export type MenuOutput = z.infer<typeof MenuSchema>;
export type Empty = z.infer<typeof EmptySchema>;
export type PreviewInput = z.infer<typeof PreviewSchema>;
export type TrackInput = z.infer<typeof TrackSchema>;
export type CancelBody = z.infer<typeof CancelBodySchema>;
export type CancelInput = z.infer<typeof CancelSchema>;
export type CancelledOrder = z.infer<typeof CancelledSchema>;
export type TokenResponse = z.infer<typeof TokenSchema>;
export type SessionResponse = z.infer<typeof SessionSchema>;
export type CredentialResponse = z.infer<typeof CredentialSchema>;
export type NewConversationResponse = z.infer<typeof NewConversationSchema>;
export type DisplayedResponse = z.infer<typeof DisplayedSchema>;

export interface OpenApiContract {
  openapi: string;
  info: { title: string; version: string };
  paths: Record<string, Record<string, unknown>>;
  components: {
    securitySchemes: Record<string, unknown>;
    schemas: Record<string, Record<string, unknown>>;
  };
  'x-mcp': {
    endpoint: string;
    protocol: string;
    tools: Array<{
      name: string;
      inputSchema: Record<string, unknown>;
      outputSchema: Record<string, unknown>;
    }>;
  };
}

export function loadFrozenOpenApi(rootDir = process.cwd()): OpenApiContract {
  const file = path.resolve(rootDir, 'docs/contracts/v1.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')) as OpenApiContract;
}

export function toPublicQuote(quote: Quote): PublicQuote {
  const { confirmation_id: _cid, step: _step, ...rest } = quote;
  return PublicQuoteSchema.parse(rest);
}

const FORBIDDEN_PUBLIC_KEYS = new Set(['confirmation_id', 'challenge', 'token']);

export function assertNoLeakedSecrets(payload: unknown, label = 'public_projection'): void {
  const visit = (node: unknown, pointer: string): void => {
    if (Array.isArray(node)) {
      node.forEach((item, idx) => visit(item, `${pointer}[${idx}]`));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (FORBIDDEN_PUBLIC_KEYS.has(k)) {
          throw new Error(`${label} leaked forbidden key "${k}" at ${pointer}.${k}`);
        }
        visit(v, `${pointer}.${k}`);
      }
    }
  };
  visit(payload, '$');
}
