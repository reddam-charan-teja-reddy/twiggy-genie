-- Twiggy Genie v1 PostgreSQL 17 Lookup & Due-Work Indexes

CREATE INDEX IF NOT EXISTS idx_restaurant_city_open_cuisine
  ON restaurant (city, is_open, cuisine);

CREATE INDEX IF NOT EXISTS idx_dish_restaurant_veg_price
  ON dish (restaurant_id, veg_type, unit_price);

CREATE INDEX IF NOT EXISTS idx_purchase_owner_placed_id
  ON purchase (owner, placed_at, id);

CREATE INDEX IF NOT EXISTS idx_purchase_next_due_id
  ON purchase (next_due_at, id)
  WHERE state NOT IN ('DELIVERED', 'CANCELLED');

CREATE INDEX IF NOT EXISTS idx_turn_owner_conv_checkout_ordinal
  ON turn (owner, conversation_id, checkout_state, ordinal);

CREATE INDEX IF NOT EXISTS idx_credential_owner_expires
  ON credential (owner, expires_at);

CREATE INDEX IF NOT EXISTS idx_preview_owner_cart_rev
  ON preview (owner, cart_id, cart_rev);

CREATE INDEX IF NOT EXISTS idx_preview_expires
  ON preview (expires_at);

CREATE INDEX IF NOT EXISTS idx_receipt_expires
  ON receipt (expires_at);

CREATE INDEX IF NOT EXISTS idx_conversation_expires
  ON conversation (expires_at);
