import type {
  Cart,
  Conversation,
  CredentialResponse,
  Decision,
  DisplayedResponse,
  Edit,
  MenuInput,
  MenuOutput,
  NewConversationResponse,
  Order,
  OrderEvent,
  Place,
  PreviewInput,
  Profile,
  ProfileInput,
  ProfileWrite,
  Proposal,
  Quote,
  SearchInput,
  SearchOutput,
  TokenResponse,
  Turn,
  TurnEvent
} from '../../contracts/src/index.js';

export type {
  MenuInput,
  MenuOutput,
  SearchInput,
  SearchOutput
} from '../../contracts/src/index.js';

export type ActorChannel = 'BROWSER' | 'GENIE' | 'EXTERNAL';

export interface Actor {
  readonly owner: string;
  readonly accountKind: 'MEMBER' | 'EVAL';
  readonly credentialId: string;
  readonly channel: ActorChannel;
  readonly conversationId?: string;
}

export interface IdentityPort {
  issueEvaluation(profile: ProfileInput): Promise<TokenResponse>;
  authenticateBearer(bearer: string): Promise<Actor>;
  exchangeSession(providerBearer: string): Promise<{ sessionCookie: string; csrfToken: string }>;
  getProfile(actor: Actor): Promise<Profile>;
  putProfile(actor: Actor, input: ProfileWrite): Promise<Profile>;
  createExternalCredential(actor: Actor): Promise<CredentialResponse>;
  revokeCredential(actor: Actor, credentialId: string): Promise<void>;
}

export interface CataloguePort {
  searchRestaurants(actor: Actor, input: SearchInput): Promise<SearchOutput>;
  getMenu(actor: Actor, input: MenuInput): Promise<MenuOutput>;
}

export interface CartPort {
  viewCart(actor: Actor): Promise<Cart>;
  editCart(actor: Actor, edit: Edit, headerIdempotencyKey?: string): Promise<Cart>;
}

export interface CheckoutPort {
  previewOrder(actor: Actor, input: PreviewInput): Promise<Quote>;
  placeOrder(
    actor: Actor,
    input: Place,
    context?: {
      conversationId?: string;
      turnId?: string;
      questionId?: string;
      headerIdempotencyKey?: string;
    }
  ): Promise<Decision>;
}

export interface OrdersPort {
  trackOrder(actor: Actor, orderId: string): Promise<Order>;
  cancelOrder(actor: Actor, orderId: string, requestId?: string): Promise<Order>;
  advanceDue(orderId: string, expectedSeq: number): Promise<Order | null>;
  readEvents(actor: Actor, orderId: string, afterSeq?: number): Promise<OrderEvent[]>;
}

export interface ModelInterpreterPort {
  interpret(context: {
    userText: string;
    diet: Profile['diet'];
    allergens: string[];
    city: Profile['city'];
    displayedOptions: Array<{ option_id: string; dish_id: string; name: string }>;
    cartSummary?: { restaurant_name: string; lines: Array<{ dish_id: string; name: string; quantity: number }> };
    recentTurns?: Array<{ role: 'diner' | 'genie'; text: string }>;
  }): Promise<{
    proposal: Proposal;
    usage?: { inputTokens: number; outputTokens: number; cachedTokens?: number };
  }>;
}

export interface GenieControllerPort {
  createConversation(actor: Actor): Promise<NewConversationResponse>;
  getConversation(actor: Actor, conversationId: string): Promise<Conversation>;
  acknowledgeDisplayed(
    actor: Actor,
    conversationId: string,
    questionId: string
  ): Promise<DisplayedResponse>;
  submitTurn(
    actor: Actor,
    conversationId: string,
    turn: Turn,
    onEvent?: (event: TurnEvent) => void
  ): Promise<TurnEvent[]>;
}

export interface SystemPorts {
  identity: IdentityPort;
  catalogue: CataloguePort;
  cart: CartPort;
  checkout: CheckoutPort;
  orders: OrdersPort;
  genie: GenieControllerPort;
}
