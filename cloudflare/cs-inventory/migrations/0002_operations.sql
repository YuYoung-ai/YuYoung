-- Keep opening references unique even across users and browser sessions.
CREATE TABLE inventory_batches (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id)
);
CREATE INDEX inventory_location_history ON inventory_movements(json_extract(body,'$.locationId'),seq);
CREATE INDEX inventory_usage_history ON inventory_movements(json_extract(body,'$.type'),json_extract(body,'$.locationId'));
