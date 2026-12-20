CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,
  client_name TEXT,
  redirect_uris TEXT NOT NULL,
  grant_types TEXT NOT NULL,
  application_type TEXT NOT NULL DEFAULT 'native' CHECK (application_type IN ('native', 'web')),
  registration_type TEXT NOT NULL DEFAULT 'dynamic' CHECK (registration_type IN ('dynamic')),
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE oauth_authorization_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  redirect_uri_given INTEGER NOT NULL CHECK (redirect_uri_given IN (0, 1)),
  scope TEXT NOT NULL,
  state TEXT,
  code_challenge TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX idx_oauth_authorization_requests_expires_at ON oauth_authorization_requests (expires_at);

CREATE TABLE oauth_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  redirect_uri_given INTEGER NOT NULL CHECK (redirect_uri_given IN (0, 1)),
  code_challenge TEXT NOT NULL,
  created_at TEXT NOT NULL,
  activated_at TEXT,
  last_used_at TEXT
);

CREATE INDEX idx_oauth_grants_user_id ON oauth_grants (user_id);
CREATE INDEX idx_oauth_grants_client_id ON oauth_grants (client_id);

CREATE TABLE oauth_tokens (
  id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('code', 'access', 'refresh')),
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  used_at TEXT,
  CHECK ((kind = 'refresh') = (expires_at IS NULL))
);

CREATE INDEX idx_oauth_tokens_grant_id ON oauth_tokens (grant_id);
CREATE INDEX idx_oauth_tokens_expires_at ON oauth_tokens (expires_at);
CREATE INDEX idx_oauth_tokens_used_at ON oauth_tokens (used_at) WHERE kind = 'refresh' AND used_at IS NOT NULL;

-- Rollback:
-- DROP TABLE IF EXISTS oauth_tokens;
-- DROP TABLE IF EXISTS oauth_grants;
-- DROP TABLE IF EXISTS oauth_authorization_requests;
-- DROP TABLE IF EXISTS oauth_clients;
