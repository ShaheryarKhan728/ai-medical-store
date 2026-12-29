-- AI Medical Store schema. Money is integer paisa (PKR x 100). Dates are ISO 'YYYY-MM-DD'
-- in Asia/Karachi; timestamps are ISO-8601 UTC strings.

CREATE TABLE IF NOT EXISTS store (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,            -- E.164, e.g. +923001234567
  licence_no TEXT,
  pharmacist_name TEXT,
  address TEXT,
  default_language TEXT NOT NULL DEFAULT 'roman_ur' CHECK (default_language IN ('roman_ur','ur','en')),
  jazzcash_number TEXT,           -- E.164 mobile wallet for khata payments (M3), shown in khata reminders
  easypaisa_number TEXT,          -- E.164 mobile wallet for khata payments (M3)
  -- 1 (default, owner's choice) = refill reminders name the medicine, DawaDesk style; 0 = never named
  reminder_names_medicine INTEGER NOT NULL DEFAULT 1 CHECK (reminder_names_medicine IN (0,1)),
  pos_mode TEXT NOT NULL DEFAULT 'builtin' CHECK (pos_mode IN ('builtin','external')) -- M6: 'external' = store keeps its own POS
);

CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('owner','pharmacist','cashier')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------- Catalogue & inventory (M2) ----------
CREATE TABLE IF NOT EXISTS medicine (
  id INTEGER PRIMARY KEY,
  brand_name TEXT NOT NULL,
  salt TEXT NOT NULL,             -- generic / formula, e.g. 'Amlodipine 5mg'
  company TEXT,
  form TEXT NOT NULL DEFAULT 'tablet', -- tablet, capsule, syrup, injection, drops, cream, other
  units_per_strip INTEGER NOT NULL DEFAULT 10,
  strips_per_box INTEGER NOT NULL DEFAULT 1,
  rx_only INTEGER NOT NULL DEFAULT 0,
  retail_price_per_unit INTEGER NOT NULL DEFAULT 0, -- paisa per tablet / unit
  reorder_level INTEGER NOT NULL DEFAULT 0,          -- in units
  barcode TEXT,
  external_source_id INTEGER,     -- M6: integration_source.id this item's external_id belongs to
  external_id TEXT,               -- M6: the item code in that source's POS
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_medicine_salt ON medicine(salt);
CREATE INDEX IF NOT EXISTS idx_medicine_brand ON medicine(brand_name);

CREATE TABLE IF NOT EXISTS supplier (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT
);

CREATE TABLE IF NOT EXISTS batch (
  id INTEGER PRIMARY KEY,
  medicine_id INTEGER NOT NULL REFERENCES medicine(id),
  batch_no TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  qty_units INTEGER NOT NULL CHECK (qty_units >= 0),
  cost_price_per_unit INTEGER NOT NULL DEFAULT 0,
  supplier_id INTEGER REFERENCES supplier(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','returned','written_off')),
  external_source_id INTEGER,     -- M6: set when a stock snapshot from this source manages the batch's qty
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_batch_med_exp ON batch(medicine_id, expiry_date);

-- ---------- Customers & consent ----------
CREATE TABLE IF NOT EXISTS customer (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,     -- E.164
  language TEXT NOT NULL DEFAULT 'roman_ur' CHECK (language IN ('roman_ur','ur','en')),
  address TEXT,
  external_source_id INTEGER,     -- M6
  external_id TEXT,               -- M6: customer id in the source POS
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Immutable consent ledger: newest row per (customer, purpose) wins.
CREATE TABLE IF NOT EXISTS consent_event (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customer(id),
  purpose TEXT NOT NULL CHECK (purpose IN ('refill_reminders','khata_reminders','marketing')),
  granted INTEGER NOT NULL,
  source TEXT NOT NULL,           -- 'counter', 'whatsapp_stop', 'whatsapp_start', 'dashboard'
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------- Sales / POS & khata (M3) ----------
CREATE TABLE IF NOT EXISTS sale (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER REFERENCES customer(id),
  channel TEXT NOT NULL DEFAULT 'counter' CHECK (channel IN ('counter','whatsapp','refill')),
  subtotal INTEGER NOT NULL,
  discount INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','card','jazzcash','easypaisa','khata')),
  staff_id INTEGER REFERENCES staff(id),
  order_id INTEGER REFERENCES orders(id),
  sale_date TEXT NOT NULL,        -- Asia/Karachi date
  external_source_id INTEGER,     -- M6: imported from this integration_source
  external_id TEXT,               -- M6: invoice number in the source POS
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sale_date ON sale(sale_date);

CREATE TABLE IF NOT EXISTS sale_line (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sale(id),
  medicine_id INTEGER NOT NULL REFERENCES medicine(id),
  batch_id INTEGER REFERENCES batch(id),
  qty_units INTEGER NOT NULL CHECK (qty_units > 0),
  unit_price INTEGER NOT NULL,
  line_total INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS khata_entry (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customer(id),
  kind TEXT NOT NULL CHECK (kind IN ('debit','credit')), -- debit = customer owes more; credit = paid
  amount INTEGER NOT NULL CHECK (amount > 0),
  sale_id INTEGER REFERENCES sale(id),
  method TEXT,                    -- for credits: cash/jazzcash/easypaisa/card
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------- Refills (M1) ----------
-- A chronic therapy line: what the customer takes and when it runs out.
CREATE TABLE IF NOT EXISTS refill_plan (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customer(id),
  medicine_id INTEGER NOT NULL REFERENCES medicine(id),
  condition_tag TEXT,             -- BP, Sugar, Thyroid, Vitamin D, ...
  dose_per_day REAL NOT NULL CHECK (dose_per_day > 0),
  last_qty_units INTEGER NOT NULL,
  last_purchase_date TEXT NOT NULL,
  run_out_date TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  source_sale_id INTEGER REFERENCES sale(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (customer_id, medicine_id)
);
CREATE INDEX IF NOT EXISTS idx_refill_runout ON refill_plan(run_out_date);

CREATE TABLE IF NOT EXISTS reminder (
  id INTEGER PRIMARY KEY,
  refill_plan_id INTEGER NOT NULL REFERENCES refill_plan(id),
  due_date TEXT NOT NULL,         -- the run day
  offset_days INTEGER NOT NULL,   -- days relative to run-out: 3, 1, -2
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','replied','converted','skipped')),
  channel TEXT NOT NULL DEFAULT 'click_to_chat',
  message_text TEXT NOT NULL,
  sent_at TEXT,
  converted_sale_id INTEGER REFERENCES sale(id),
  UNIQUE (refill_plan_id, due_date)
);

-- ---------- WhatsApp & orders (M4) ----------
CREATE TABLE IF NOT EXISTS wa_message (
  id INTEGER PRIMARY KEY,
  customer_phone TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','image','template')),
  body TEXT,
  media_url TEXT,
  provider_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_wa_phone ON wa_message(customer_phone, created_at);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customer(id),
  source TEXT NOT NULL CHECK (source IN ('whatsapp_text','whatsapp_rx','refill_reply','dashboard')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','needs_review','approved','priced_sent','confirmed','fulfilled','cancelled')),
  fulfilment TEXT CHECK (fulfilment IN ('delivery','pickup')),
  payment_method TEXT CHECK (payment_method IN ('cash','card','jazzcash','easypaisa','khata')),
  rx_image_url TEXT,
  ai_raw TEXT,                    -- JSON from the extractor, for audit
  reviewed_by INTEGER REFERENCES staff(id),
  reminder_id INTEGER REFERENCES reminder(id),
  total INTEGER NOT NULL DEFAULT 0,
  delivery_otp TEXT,               -- 4-digit code given to the customer on confirmation (delivery / pickup handover)
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS order_line (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  raw_text TEXT,                  -- what the customer / Rx said, e.g. "Norvasc 5 - 2 patte"
  medicine_id INTEGER REFERENCES medicine(id),
  qty_units INTEGER,
  unit_price INTEGER,
  substitute_for_medicine_id INTEGER REFERENCES medicine(id),
  approved INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  qty_unit TEXT                   -- the unit the customer asked in (unit / strip / box), so the bill echoes it
);

-- Out-of-stock demand: things customers asked for that we couldn't supply.
CREATE TABLE IF NOT EXISTS demand_miss (
  id INTEGER PRIMARY KEY,
  medicine_id INTEGER REFERENCES medicine(id),
  raw_text TEXT,
  customer_id INTEGER REFERENCES customer(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------- Integration with an existing POS (M6) ----------
-- Unique indexes on (external_source_id, external_id) for sale / customer / medicine are created by
-- the integrations module (ensureIntegrationIndexes) because this file runs before addMissingColumns,
-- and an index on a column an older database doesn't have yet would make openDb fail.
CREATE TABLE IF NOT EXISTS integration_source (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  pos_system TEXT NOT NULL CHECK (pos_system IN ('pharnix','karobarplus','sellypos','generic','other')),
  api_key_hash TEXT NOT NULL UNIQUE, -- sha256 hex of the push API key; the key itself is shown once
  mapping_json TEXT,              -- owner's custom column mapping: {"sales": {"invoice_no": "Bill #"}, ...}
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_sync_at TEXT
);

CREATE TABLE IF NOT EXISTS import_run (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES integration_source(id),
  kind TEXT NOT NULL CHECK (kind IN ('sales','customers','stock')),
  via TEXT NOT NULL DEFAULT 'csv' CHECK (via IN ('csv','upload','push')),
  rows INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  errors_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_import_run_source ON import_run(source_id, id);

-- Sale lines we couldn't match to a medicine; resolving one remembers the mapping.
CREATE TABLE IF NOT EXISTS unmatched_item (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES integration_source(id),
  external_code TEXT,
  raw_name TEXT NOT NULL,
  seen_count INTEGER NOT NULL DEFAULT 1,
  medicine_id INTEGER REFERENCES medicine(id),
  resolved INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_unmatched_source ON unmatched_item(source_id, resolved);
