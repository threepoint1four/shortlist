CREATE TABLE account (id INTEGER PRIMARY KEY CHECK (id = 1), password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE opportunities (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL, organization TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'other',
  type TEXT NOT NULL DEFAULT 'role', status TEXT NOT NULL DEFAULT 'saved', priority TEXT NOT NULL DEFAULT 'normal',
  season TEXT NOT NULL DEFAULT '', availability TEXT NOT NULL DEFAULT 'unknown',
  url TEXT, apply_url TEXT, location TEXT NOT NULL DEFAULT '', compensation TEXT NOT NULL DEFAULT '',
  eligibility TEXT NOT NULL DEFAULT '', eligibility_state TEXT NOT NULL DEFAULT 'uncertain',
  requirements TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  applied_on TEXT, applied_unknown INTEGER NOT NULL DEFAULT 0,
  lab TEXT NOT NULL DEFAULT '', professor TEXT NOT NULL DEFAULT '', interests TEXT NOT NULL DEFAULT '',
  papers TEXT NOT NULL DEFAULT '', funding TEXT NOT NULL DEFAULT '', outcome TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  watch INTEGER NOT NULL DEFAULT 0, watch_hash TEXT, watch_checked_at TEXT, watch_error TEXT,
  extraction TEXT NOT NULL DEFAULT 'none', extraction_error TEXT,
  snoozed_until TEXT, archived_at TEXT, origin TEXT NOT NULL DEFAULT 'manual',
  posting_key TEXT, role_key TEXT, org_key TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX opp_status ON opportunities (archived_at, status);
CREATE INDEX opp_posting ON opportunities (posting_key);
CREATE INDEX opp_role ON opportunities (role_key);
CREATE INDEX opp_org ON opportunities (org_key);

-- Where a field came from. A 'user' row is never overwritten by automation.
CREATE TABLE field_meta (
  opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  field TEXT NOT NULL, source TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0,
  evidence TEXT NOT NULL DEFAULT '', source_url TEXT NOT NULL DEFAULT '', checked_at TEXT NOT NULL,
  PRIMARY KEY (opportunity_id, field)
);
CREATE TABLE events (
  id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  type TEXT NOT NULL, date TEXT NOT NULL, time TEXT, timezone TEXT, precision TEXT NOT NULL DEFAULT 'day',
  confirmed INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'user',
  done_at TEXT, created_at TEXT NOT NULL
);
CREATE INDEX events_opp ON events (opportunity_id);
CREATE INDEX events_date ON events (date);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  title TEXT NOT NULL, due TEXT, kind TEXT NOT NULL DEFAULT 'general', depends_on_other INTEGER NOT NULL DEFAULT 0,
  done_at TEXT, snoozed_until TEXT, created_at TEXT NOT NULL
);
CREATE INDEX tasks_opp ON tasks (opportunity_id);
CREATE INDEX tasks_due ON tasks (done_at, due);
CREATE TABLE links (
  id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  label TEXT NOT NULL, url TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'other', created_at TEXT NOT NULL
);
CREATE INDEX links_opp ON links (opportunity_id);
CREATE TABLE contacts (
  id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE INDEX contacts_opp ON contacts (opportunity_id);
CREATE TABLE history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, text TEXT NOT NULL, from_status TEXT, to_status TEXT, source TEXT NOT NULL DEFAULT 'user', at TEXT NOT NULL
);
CREATE INDEX history_opp ON history (opportunity_id, id);
CREATE TABLE undo (id TEXT PRIMARY KEY, label TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, undone_at TEXT);

CREATE TABLE sources (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1, last_checked_at TEXT, last_success_at TEXT, last_error TEXT, last_count INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE discoveries (
  id TEXT PRIMARY KEY, posting_key TEXT, role_key TEXT NOT NULL, org_key TEXT NOT NULL,
  title TEXT NOT NULL, organization TEXT NOT NULL, category TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'role',
  season TEXT NOT NULL DEFAULT '', url TEXT NOT NULL, location TEXT NOT NULL DEFAULT '', compensation TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '', degrees TEXT NOT NULL DEFAULT '[]',
  eligibility TEXT NOT NULL DEFAULT 'uncertain', eligibility_notes TEXT NOT NULL DEFAULT '[]', eligibility_checks TEXT NOT NULL DEFAULT '[]',
  availability TEXT NOT NULL DEFAULT 'unknown', deadline TEXT, deadline_confirmed INTEGER NOT NULL DEFAULT 0,
  posted_at TEXT, first_seen_at TEXT NOT NULL, checked_at TEXT NOT NULL, enriched_at TEXT, content_hash TEXT,
  state TEXT NOT NULL DEFAULT 'new', snoozed_until TEXT, feedback TEXT NOT NULL DEFAULT '', opportunity_id TEXT REFERENCES opportunities(id) ON DELETE SET NULL,
  similar_id TEXT, seen_at TEXT, score REAL NOT NULL DEFAULT 0
);
CREATE INDEX disc_state ON discoveries (state, score);
CREATE INDEX disc_posting ON discoveries (posting_key);
CREATE INDEX disc_role ON discoveries (role_key);
CREATE INDEX disc_org ON discoveries (org_key);
CREATE TABLE discovery_sources (
  discovery_id TEXT NOT NULL REFERENCES discoveries(id) ON DELETE CASCADE, source_id TEXT NOT NULL,
  external_id TEXT NOT NULL, url TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (source_id, external_id)
);
CREATE INDEX ds_disc ON discovery_sources (discovery_id);

CREATE TABLE runs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, slot TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL, lease_until TEXT, finished_at TEXT, summary TEXT NOT NULL DEFAULT '', error TEXT,
  UNIQUE (kind, slot)
);
CREATE INDEX runs_kind ON runs (kind, started_at);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, run_after TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, lease_until TEXT, created_at TEXT NOT NULL
);
CREATE INDEX jobs_due ON jobs (run_after);
CREATE TABLE digests (week TEXT PRIMARY KEY, status TEXT NOT NULL, address TEXT NOT NULL, updated_at TEXT NOT NULL, error TEXT);

CREATE TABLE suggestions (
  id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, status TEXT, organization TEXT NOT NULL, title TEXT NOT NULL,
  opportunity_id TEXT REFERENCES opportunities(id) ON DELETE SET NULL, sender TEXT NOT NULL, subject TEXT NOT NULL,
  excerpt TEXT NOT NULL, received_at TEXT NOT NULL, link TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL
);
CREATE INDEX sugg_state ON suggestions (state, received_at);
CREATE TABLE notifications (
  id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '', opportunity_id TEXT REFERENCES opportunities(id) ON DELETE CASCADE, subject_id TEXT,
  created_at TEXT NOT NULL, read_at TEXT, dismissed_at TEXT, snoozed_until TEXT
);
CREATE INDEX notif_open ON notifications (dismissed_at, created_at);

CREATE TABLE connections (
  provider TEXT PRIMARY KEY, token TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', connected_at TEXT NOT NULL,
  last_success_at TEXT, last_error TEXT, cursor TEXT
);
CREATE TABLE oauth_states (state TEXT PRIMARY KEY, provider TEXT NOT NULL, verifier TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE imports (id TEXT PRIMARY KEY, name TEXT NOT NULL, tables TEXT NOT NULL, created_at TEXT NOT NULL, summary TEXT);
CREATE TABLE import_items (source_key TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE, created_at TEXT NOT NULL);
