export {
  createCartService,
  type CartConfig,
  type CartServiceDeps
} from './service.js';
export {
  buildVirtualEmptyCart,
  buildWireCart,
  canonicalizeTask,
  evaluateCartSnapshot,
  MAX_CART_UNITS,
  MAX_DISH_QUANTITY,
  mergeTaskConstraints,
  parseStoredTask,
  tasksEqual,
  toWireRestaurant,
  type CartSnapshotLineInput,
  type CartViolation,
  type EvaluatedCartSnapshot,
  type EvaluateCartSnapshotInput
} from './evaluate.js';
