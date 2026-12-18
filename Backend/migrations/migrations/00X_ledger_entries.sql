CREATE TABLE IF NOT EXISTS ledger_entries (
  id               BIGSERIAL PRIMARY KEY,
  idempotency_key  TEXT NOT NULL UNIQUE,
  user_id          TEXT NOT NULL,
  asset            TEXT NOT NULL,
  amount           NUMERIC(38, 18) NOT NULL CHECK (amount <> 0),
  type             TEXT NOT NULL DEFAULT 'deposit',
  reference_id     TEXT NOT NULL,
  reverses_entry_id BIGINT REFERENCES ledger_entries(id),
  reason           TEXT,
  reorg_metadata   JSONB,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ledger_user_asset ON ledger_entries (user_id, asset);

CREATE INDEX IF NOT EXISTS idx_ledger_reverses_entry_id ON ledger_entries (reverses_entry_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_reverses_entry_id_unique
  ON ledger_entries (reverses_entry_id)
  WHERE reverses_entry_id IS NOT NULL;