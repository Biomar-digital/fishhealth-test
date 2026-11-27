CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  lang TEXT DEFAULT 'en',
  status TEXT NOT NULL DEFAULT 'pending',      -- pending | approved | rejected | revoked
  request_secret_hash TEXT,                    -- el navegador que pidió acceso consulta con este secreto
  token_hash TEXT,                             -- token de acceso (solo se guarda el hash)
  deliver_token TEXT,                          -- se entrega una vez al navegador que lo pidió y se borra
  requested_at TEXT NOT NULL,
  decided_at TEXT,
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_workers_token ON workers(token_hash);
CREATE INDEX IF NOT EXISTS idx_workers_email ON workers(email);

CREATE TABLE IF NOT EXISTS recordings (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL,
  title TEXT,
  area TEXT,
  narration_lang TEXT,
  ui_lang TEXT,
  folder_id TEXT,
  folder_name TEXT,
  status TEXT NOT NULL DEFAULT 'recording',    -- recording | complete | discarded
  duration_ms INTEGER,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_recordings_created ON recordings(created_at);
