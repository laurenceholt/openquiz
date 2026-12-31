CREATE TABLE school_invitation (
    email text PRIMARY KEY,
    token_hash bytea UNIQUE NOT NULL,
    valid_until timestamptz NOT NULL DEFAULT now()+interval '7 days'
);
ALTER TABLE local_account ADD COLUMN verified_email text,
    ADD COLUMN recovery_hash bytea UNIQUE, ADD COLUMN recovery_until timestamptz,
    ADD CONSTRAINT recovery_pair CHECK ((recovery_hash IS NULL)=(recovery_until IS NULL));
