-- OIDC accounts require explicit links. Never assume email or display name is unique.
CREATE TABLE oidc_identity (
    school_id uuid NOT NULL,
    person_id uuid PRIMARY KEY,
    issuer text NOT NULL,
    subject text NOT NULL,
    UNIQUE(school_id,issuer,subject),
    FOREIGN KEY(school_id,person_id) REFERENCES person(school_id,id)
);

-- Five-minute single-use authorization code challenges bound to a browser tab.
CREATE TABLE oidc_login (
    state_hash bytea PRIMARY KEY,
    proof_hash bytea NOT NULL,
    school_id uuid NOT NULL REFERENCES organization(id),
    issuer text NOT NULL,
    client_id text NOT NULL,
    redirect_uri text NOT NULL,
    nonce text NOT NULL,
    verifier text NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now()+interval '5 minutes'
);
CREATE INDEX oidc_login_expiry ON oidc_login(expires_at);
