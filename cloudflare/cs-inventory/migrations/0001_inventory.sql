-- Dedicated inventory D1 only. Cursor is also the optimistic commit fence.
CREATE TABLE inventory_head (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL);
INSERT INTO inventory_head VALUES (1,0);
CREATE TRIGGER inventory_fence BEFORE UPDATE ON inventory_head
WHEN NEW.revision <> OLD.revision + 1
BEGIN SELECT RAISE(ABORT,'INVENTORY_CONFLICT'); END;
CREATE TABLE inventory_receipts (operation TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, revision INTEGER NOT NULL, at TEXT NOT NULL);

CREATE TABLE inventory_items (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_variants (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_balances (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id),
  CHECK(json_type(body,'$.qty')='integer' AND json_extract(body,'$.qty') >= 0)
);
CREATE TABLE inventory_serials (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_movements (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_transfers (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_returns (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_roles (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_policies (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_alerts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_orders (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_stocktakes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_settings (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE TABLE inventory_notifications (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE UNIQUE INDEX inventory_item_code ON inventory_items(upper(json_extract(body,'$.code')));
CREATE UNIQUE INDEX inventory_sku ON inventory_variants(upper(json_extract(body,'$.sku')));
CREATE UNIQUE INDEX inventory_serial_number ON inventory_serials(json_extract(body,'$.sn'));
CREATE UNIQUE INDEX inventory_per_location ON inventory_balances(json_extract(body,'$.variantId'), json_extract(body,'$.locationId'));
CREATE UNIQUE INDEX inventory_threshold ON inventory_policies(json_extract(body,'$.variantId'), json_extract(body,'$.locationId'));
CREATE UNIQUE INDEX inventory_origin ON inventory_events(json_extract(body,'$.source'),json_extract(body,'$.recordId'));
CREATE INDEX inventory_serial_log ON inventory_movements(json_extract(body,'$.sn'),seq);
CREATE INDEX inventory_doc_log ON inventory_movements(json_extract(body,'$.documentId'));
CREATE INDEX inventory_pending_notice ON inventory_notifications(json_extract(body,'$.deliveredAt'));
CREATE TRIGGER inventory_movements_no_UPDATE BEFORE UPDATE ON inventory_movements
BEGIN SELECT RAISE(ABORT,'APPEND_ONLY'); END;
CREATE TRIGGER inventory_movements_no_DELETE BEFORE DELETE ON inventory_movements
BEGIN SELECT RAISE(ABORT,'APPEND_ONLY'); END;
CREATE TRIGGER inventory_audit_no_UPDATE BEFORE UPDATE ON inventory_audit
BEGIN SELECT RAISE(ABORT,'APPEND_ONLY'); END;
CREATE TRIGGER inventory_audit_no_DELETE BEFORE DELETE ON inventory_audit
BEGIN SELECT RAISE(ABORT,'APPEND_ONLY'); END;
CREATE TRIGGER inventory_receipts_no_UPDATE BEFORE UPDATE ON inventory_receipts
BEGIN SELECT RAISE(ABORT,'APPEND_ONLY'); END;
CREATE TRIGGER inventory_receipts_no_DELETE BEFORE DELETE ON inventory_receipts
BEGIN SELECT RAISE(ABORT,'APPEND_ONLY'); END;
