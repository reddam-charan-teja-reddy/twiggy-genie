-- Twiggy Genie v1 PostgreSQL 17 Initial Schema (17 relations)
-- Authoritative alignment: docs/DATA-MODEL.md, docs/PREFREEZE.md §4, docs/LLD.md §5

-- 1. Account
CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('MEMBER', 'EVAL')),
  issuer TEXT,
  subject TEXT,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'DISABLED')),
  purge_after TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (issuer, subject),
  CHECK (
    (kind = 'MEMBER' AND issuer IS NOT NULL AND subject IS NOT NULL) OR
    (kind = 'EVAL' AND issuer IS NULL AND subject IS NULL)
  )
);

-- 2. Profile
CREATE TABLE IF NOT EXISTS profile (
  owner TEXT PRIMARY KEY REFERENCES account(id),
  rev BIGINT NOT NULL CHECK (rev >= 1),
  onboarded BOOLEAN NOT NULL,
  diet TEXT CHECK (diet IS NULL OR diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens TEXT[] NOT NULL DEFAULT '{}',
  city TEXT CHECK (city IS NULL OR city IN ('Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune')),
  address_label TEXT,
  lat DOUBLE PRECISION CHECK (lat IS NULL OR (lat >= -90 AND lat <= 90)),
  lng DOUBLE PRECISION CHECK (lng IS NULL OR (lng >= -180 AND lng <= 180)),
  location_kind TEXT NOT NULL CHECK (location_kind IN ('UNSET', 'USER', 'SIMULATED')),
  default_budget BIGINT CHECK (default_budget >= 0),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CHECK ((lat IS NULL AND lng IS NULL) OR (lat IS NOT NULL AND lng IS NOT NULL)),
  CHECK (location_kind <> 'UNSET' OR (lat IS NULL AND lng IS NULL)),
  CHECK (location_kind NOT IN ('USER', 'SIMULATED') OR (lat IS NOT NULL AND lng IS NOT NULL)),
  CHECK (location_kind <> 'USER' OR address_label IS NOT NULL),
  CHECK (NOT onboarded OR (diet IS NOT NULL AND city IS NOT NULL))
);

-- 3. Restaurant
CREATE TABLE IF NOT EXISTS restaurant (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL CHECK (city IN ('Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune')),
  cuisine TEXT NOT NULL,
  description TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL CHECK (lat >= -90 AND lat <= 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng >= -180 AND lng <= 180),
  rating DOUBLE PRECISION NOT NULL CHECK (rating >= 0 AND rating <= 5),
  open_hours TEXT NOT NULL,
  is_open BOOLEAN NOT NULL,
  price_band SMALLINT NOT NULL CHECK (price_band >= 1 AND price_band <= 4),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  rev BIGINT NOT NULL CHECK (rev >= 1)
);

-- 4. Dish
CREATE TABLE IF NOT EXISTS dish (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurant(id),
  name TEXT NOT NULL,
  veg_type TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly BOOLEAN NOT NULL,
  spice_level SMALLINT NOT NULL CHECK (spice_level >= 0 AND spice_level <= 5),
  allergens TEXT[] NOT NULL DEFAULT '{}',
  unit_price BIGINT NOT NULL CHECK (unit_price >= 0),
  prep_minutes INTEGER NOT NULL CHECK (prep_minutes >= 1),
  rating DOUBLE PRECISION NOT NULL CHECK (rating >= 0 AND rating <= 5),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  rev BIGINT NOT NULL CHECK (rev >= 1),
  UNIQUE (restaurant_id, id)
);

-- 5. Catalogue import provenance
CREATE TABLE IF NOT EXISTS catalogue_import (
  id TEXT PRIMARY KEY,
  source_revision TEXT NOT NULL UNIQUE,
  fingerprints JSONB NOT NULL,
  counts JSONB NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL
);

-- 6. Cart
CREATE TABLE IF NOT EXISTS cart (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES account(id),
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'PURCHASED', 'ABANDONED')),
  rev BIGINT NOT NULL CHECK (rev >= 1),
  restaurant_id TEXT REFERENCES restaurant(id),
  constraints JSONB NOT NULL DEFAULT '{}'::jsonb,
  validation_state TEXT NOT NULL CHECK (validation_state IN ('CURRENT', 'REVIEW')),
  checked_profile_rev BIGINT NOT NULL CHECK (checked_profile_rev >= 1),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (owner, id),
  UNIQUE (id, restaurant_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cart_active_owner
  ON cart (owner)
  WHERE state = 'ACTIVE';

-- 7. Cart line
CREATE TABLE IF NOT EXISTS cart_line (
  cart_id TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  dish_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 100),
  PRIMARY KEY (cart_id, dish_id),
  FOREIGN KEY (cart_id, restaurant_id) REFERENCES cart(id, restaurant_id),
  FOREIGN KEY (restaurant_id, dish_id) REFERENCES dish(restaurant_id, id)
);

-- 8. Conversation (optional pointer FKs added after turn, question, preview)
CREATE TABLE IF NOT EXISTS conversation (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES account(id),
  rev BIGINT NOT NULL CHECK (rev >= 1),
  current_turn_id TEXT,
  current_question_id TEXT,
  pending_kind TEXT,
  pending_preview_id TEXT,
  pending_cart_id TEXT,
  expected_cart_rev BIGINT CHECK (expected_cart_rev IS NULL OR expected_cart_rev >= 1),
  "references" JSONB,
  task_context JSONB,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (owner, id),
  FOREIGN KEY (owner, pending_cart_id) REFERENCES cart(owner, id)
);

-- 9. Credential (after conversation so eval_conversation_id FK can bind cleanly)
CREATE TABLE IF NOT EXISTS credential (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES account(id),
  digest TEXT NOT NULL UNIQUE,
  audience TEXT NOT NULL,
  client_kind TEXT NOT NULL CHECK (client_kind IN ('BROWSER', 'GENIE', 'EXTERNAL')),
  parent_session_id TEXT,
  eval_conversation_id TEXT,
  csrf_token TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (owner, id),
  FOREIGN KEY (owner, parent_session_id) REFERENCES credential(owner, id),
  FOREIGN KEY (owner, eval_conversation_id) REFERENCES conversation(owner, id),
  CHECK (
    client_kind <> 'GENIE' OR (
      (parent_session_id IS NOT NULL AND eval_conversation_id IS NULL) OR
      (parent_session_id IS NULL AND eval_conversation_id IS NOT NULL)
    )
  ),
  CHECK (
    client_kind = 'GENIE' OR (parent_session_id IS NULL AND eval_conversation_id IS NULL)
  )
);

-- 10. Preview
CREATE TABLE IF NOT EXISTS preview (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES account(id),
  cart_id TEXT NOT NULL,
  cart_rev BIGINT NOT NULL CHECK (cart_rev >= 1),
  profile_rev BIGINT NOT NULL CHECK (profile_rev >= 1),
  restaurant_id TEXT NOT NULL REFERENCES restaurant(id),
  restaurant_rev BIGINT NOT NULL CHECK (restaurant_rev >= 1),
  policy_rev TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('GENIE', 'EXTERNAL')),
  conversation_id TEXT,
  stage TEXT NOT NULL CHECK (stage IN ('NEED_BUDGET', 'NEED_NORMAL', 'NEED_HIGH', 'CONSUMED', 'DECLINED', 'INVALID')),
  issued_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  subtotal BIGINT NOT NULL CHECK (subtotal >= 0),
  fees BIGINT NOT NULL CHECK (fees >= 0),
  total BIGINT NOT NULL CHECK (total >= 0),
  eta_minutes INTEGER NOT NULL CHECK (eta_minutes >= 0),
  snapshot JSONB NOT NULL,
  challenge_digest TEXT,
  challenge_expires_at TIMESTAMPTZ,
  CHECK (expires_at > issued_at),
  CHECK (total = subtotal + fees),
  CHECK ((origin = 'GENIE' AND conversation_id IS NOT NULL) OR origin = 'EXTERNAL'),
  FOREIGN KEY (owner, cart_id) REFERENCES cart(owner, id),
  FOREIGN KEY (owner, conversation_id) REFERENCES conversation(owner, id),
  UNIQUE (owner, cart_id, cart_rev, id),
  UNIQUE (owner, conversation_id, id)
);

-- 11. Question (answer_turn_id FK added after turn)
CREATE TABLE IF NOT EXISTS question (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES account(id),
  conversation_id TEXT NOT NULL,
  preview_id TEXT NOT NULL,
  step TEXT NOT NULL CHECK (step IN ('BUDGET', 'NORMAL', 'HIGH')),
  displayed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'DISPLAYED', 'ANSWERED', 'VOID')),
  answer_turn_id TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (owner, conversation_id) REFERENCES conversation(owner, id),
  FOREIGN KEY (owner, conversation_id, preview_id) REFERENCES preview(owner, conversation_id, id),
  UNIQUE (owner, conversation_id, id),
  UNIQUE (preview_id, step, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_question_one_active_per_conversation
  ON question (conversation_id)
  WHERE status IN ('PENDING', 'DISPLAYED');

-- 12. Turn
CREATE TABLE IF NOT EXISTS turn (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES account(id),
  conversation_id TEXT NOT NULL,
  ordinal BIGINT NOT NULL CHECK (ordinal >= 1),
  client_turn_key TEXT NOT NULL,
  submitted_question_id TEXT,
  input_fingerprint TEXT NOT NULL,
  attempted_preview_id TEXT,
  checkout_state TEXT CHECK (checkout_state IS NULL OR checkout_state IN ('PENDING', 'AWAITING_NEXT', 'UNKNOWN', 'PLACED', 'RESOLVED')),
  resulting_order_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('RECEIVED', 'RUNNING', 'COMPLETE', 'FAILED', 'SUPERSEDED')),
  input_text TEXT,
  display_result JSONB,
  tool_summary JSONB,
  lease_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (owner, conversation_id) REFERENCES conversation(owner, id),
  FOREIGN KEY (owner, conversation_id, submitted_question_id) REFERENCES question(owner, conversation_id, id),
  FOREIGN KEY (owner, conversation_id, attempted_preview_id) REFERENCES preview(owner, conversation_id, id),
  UNIQUE (owner, conversation_id, id),
  UNIQUE (conversation_id, ordinal),
  UNIQUE (conversation_id, client_turn_key)
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_question_answer_turn') THEN
    ALTER TABLE question
      ADD CONSTRAINT fk_question_answer_turn
      FOREIGN KEY (owner, conversation_id, answer_turn_id)
      REFERENCES turn(owner, conversation_id, id);
  END IF;
END $$;

-- 13. Approval
CREATE TABLE IF NOT EXISTS approval (
  preview_id TEXT NOT NULL REFERENCES preview(id),
  question_id TEXT UNIQUE,
  step TEXT NOT NULL CHECK (step IN ('BUDGET', 'NORMAL', 'HIGH')),
  evidence_kind TEXT NOT NULL CHECK (evidence_kind IN ('USER_TURN', 'CLIENT_ATTESTATION')),
  evidence_ref TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (preview_id, step),
  UNIQUE (preview_id, evidence_ref),
  FOREIGN KEY (preview_id, step, question_id) REFERENCES question(preview_id, step, id),
  CHECK (
    (evidence_kind = 'USER_TURN' AND question_id IS NOT NULL) OR
    (evidence_kind = 'CLIENT_ATTESTATION' AND question_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_approval_user_turn_evidence_ref
  ON approval (evidence_ref)
  WHERE evidence_kind = 'USER_TURN';

-- 14. Receipt
CREATE TABLE IF NOT EXISTS receipt (
  owner TEXT NOT NULL REFERENCES account(id),
  origin TEXT NOT NULL CHECK (origin IN ('BROWSER', 'GENIE', 'EXTERNAL')),
  operation TEXT NOT NULL,
  request_key TEXT NOT NULL,
  payload_digest TEXT NOT NULL,
  resource_id TEXT,
  outcome_code TEXT NOT NULL,
  safe_result JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (owner, operation, request_key)
);

-- 15. Purchase
CREATE TABLE IF NOT EXISTS purchase (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES account(id),
  cart_id TEXT NOT NULL UNIQUE,
  cart_rev BIGINT NOT NULL CHECK (cart_rev >= 1),
  preview_id TEXT NOT NULL UNIQUE,
  restaurant_id TEXT NOT NULL REFERENCES restaurant(id),
  restaurant_name TEXT NOT NULL,
  address_snapshot JSONB NOT NULL,
  subtotal BIGINT NOT NULL CHECK (subtotal >= 0),
  fees BIGINT NOT NULL CHECK (fees >= 0),
  total BIGINT NOT NULL CHECK (total >= 0),
  eta_minutes INTEGER NOT NULL CHECK (eta_minutes >= 0),
  placed_at TIMESTAMPTZ NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  seq BIGINT NOT NULL CHECK (seq >= 1),
  next_due_at TIMESTAMPTZ,
  CHECK (total = subtotal + fees),
  UNIQUE (owner, id),
  FOREIGN KEY (owner, cart_id, cart_rev, preview_id) REFERENCES preview(owner, cart_id, cart_rev, id)
);

-- 16. Purchase line
CREATE TABLE IF NOT EXISTS purchase_line (
  purchase_id TEXT NOT NULL REFERENCES purchase(id),
  line_no INTEGER NOT NULL CHECK (line_no >= 1),
  source_dish_id TEXT NOT NULL,
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  unit_price BIGINT NOT NULL CHECK (unit_price >= 0),
  line_total BIGINT NOT NULL CHECK (line_total >= 0),
  food_facts JSONB NOT NULL,
  CHECK (line_total = unit_price * quantity),
  PRIMARY KEY (purchase_id, line_no)
);

-- 17. Order event
CREATE TABLE IF NOT EXISTS order_event (
  purchase_id TEXT NOT NULL REFERENCES purchase(id),
  seq BIGINT NOT NULL CHECK (seq >= 1),
  state TEXT NOT NULL CHECK (state IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  occurred_at TIMESTAMPTZ NOT NULL,
  cause TEXT NOT NULL CHECK (cause IN ('PLACE', 'SIMULATE', 'CANCEL')),
  PRIMARY KEY (purchase_id, seq)
);

-- Cyclic optional references added after both ends exist
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_turn_resulting_order') THEN
    ALTER TABLE turn
      ADD CONSTRAINT fk_turn_resulting_order
      FOREIGN KEY (owner, resulting_order_id)
      REFERENCES purchase(owner, id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_conversation_current_turn') THEN
    ALTER TABLE conversation
      ADD CONSTRAINT fk_conversation_current_turn
      FOREIGN KEY (owner, id, current_turn_id)
      REFERENCES turn(owner, conversation_id, id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_conversation_current_question') THEN
    ALTER TABLE conversation
      ADD CONSTRAINT fk_conversation_current_question
      FOREIGN KEY (owner, id, current_question_id)
      REFERENCES question(owner, conversation_id, id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_conversation_pending_preview') THEN
    ALTER TABLE conversation
      ADD CONSTRAINT fk_conversation_pending_preview
      FOREIGN KEY (owner, id, pending_preview_id)
      REFERENCES preview(owner, conversation_id, id);
  END IF;
END $$;
