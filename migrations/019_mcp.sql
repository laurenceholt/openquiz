-- Public OAuth clients. Never store a bearer token, verifier or authorization code.
CREATE TABLE mcp_client (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL, redirects text[] NOT NULL
);
ALTER TABLE credential ADD COLUMN mcp_resource text CHECK (mcp_resource IS NULL OR agent_name IS NOT NULL);
CREATE TABLE mcp_code (
    digest bytea PRIMARY KEY,
    client_id uuid NOT NULL REFERENCES mcp_client,
    credential_id uuid NOT NULL UNIQUE REFERENCES credential,
    redirect_uri text NOT NULL,
    challenge text NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now()+interval '2 minutes'
);
CREATE INDEX mcp_code_expiry ON mcp_code(expires_at);
