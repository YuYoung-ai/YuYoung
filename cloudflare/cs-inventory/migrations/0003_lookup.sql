-- Page scoped history and evaluate only outstanding work during receipts.
CREATE INDEX inventory_event_owner ON inventory_events(json_extract(body,'$.ownerId'),seq);
CREATE INDEX inventory_event_status ON inventory_events(json_extract(body,'$.status'),seq);
CREATE INDEX inventory_event_corrections ON inventory_events(seq) WHERE json_extract(body,'$.pendingCorrection') IS NOT NULL;
CREATE INDEX inventory_return_owner ON inventory_returns(json_extract(body,'$.ownerId'),seq);
CREATE INDEX inventory_return_due ON inventory_returns(json_extract(body,'$.status'),julianday(json_extract(body,'$.dueAt')));
CREATE INDEX inventory_serial_location ON inventory_serials(json_extract(body,'$.locationId'),seq);
CREATE INDEX inventory_serial_status ON inventory_serials(json_extract(body,'$.status'),seq);
CREATE INDEX inventory_variant_history ON inventory_movements(json_extract(body,'$.variantId'),seq);
CREATE INDEX inventory_type_history ON inventory_movements(json_extract(body,'$.type'),seq);
-- Match usageReport's Korean business day, including entries without a CS date.
CREATE INDEX inventory_usage_by_location ON inventory_movements(
  json_extract(body,'$.locationId'),
  json_extract(body,'$.variantId'),
  COALESCE(NULLIF(json_extract(body,'$.businessDate'),''),date(json_extract(body,'$.at'),'+9 hours')),
  json_extract(body,'$.type'),
  json_extract(body,'$.delta')
);
