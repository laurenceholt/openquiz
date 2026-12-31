-- Only a personal, authenticated administrator session gets a one-use review.
-- One outstanding review per session. No record contents or export copies.
CREATE TABLE record_confirmation (
 credential_id uuid PRIMARY KEY REFERENCES credential(id),
 target_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN ('export_student','delete_student','delete_class_work')),
 nonce uuid NOT NULL DEFAULT gen_random_uuid(),
 scope_hash bytea NOT NULL,
 valid_until timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
