import type {
  CartPort,
  CataloguePort,
  CheckoutPort,
  GenieControllerPort,
  IdentityPort,
  OrdersPort,
  SystemPorts
} from '../../packages/core/src/index.js';

export type {
  Actor,
  ActorChannel,
  CartPort,
  CataloguePort,
  CheckoutPort,
  GenieControllerPort,
  IdentityPort,
  MenuInput,
  MenuOutput,
  ModelInterpreterPort,
  OrdersPort,
  SearchInput,
  SearchOutput,
  SystemPorts
} from '../../packages/core/src/index.js';

export class UnimplementedPortError extends Error {
  readonly code = 'UNIMPLEMENTED_PORT';
  readonly port: string;
  readonly operation: string;

  constructor(port: string, operation: string) {
    super(`Port ${port}.${operation} is not implemented (Phase 11 pre-implementation red target)`);
    this.name = 'UnimplementedPortError';
    this.port = port;
    this.operation = operation;
  }
}

function unimplementedProxy<T extends object>(portName: string): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      if (typeof prop === 'string') {
        return async () => {
          throw new UnimplementedPortError(portName, prop);
        };
      }
      return undefined;
    }
  });
}

export function createUnimplementedPorts(overrides?: Partial<SystemPorts>): SystemPorts {
  return {
    identity: overrides?.identity ?? unimplementedProxy<IdentityPort>('IdentityPort'),
    catalogue: overrides?.catalogue ?? unimplementedProxy<CataloguePort>('CataloguePort'),
    cart: overrides?.cart ?? unimplementedProxy<CartPort>('CartPort'),
    checkout: overrides?.checkout ?? unimplementedProxy<CheckoutPort>('CheckoutPort'),
    orders: overrides?.orders ?? unimplementedProxy<OrdersPort>('OrdersPort'),
    genie: overrides?.genie ?? unimplementedProxy<GenieControllerPort>('GenieControllerPort')
  };
}
