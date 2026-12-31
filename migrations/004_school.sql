-- Local identity is separate from the education record. Existing demo credentials
-- remain valid, and initial school registration is a local operator operation.
ALTER TABLE organization ADD COLUMN login_code text UNIQUE, ADD COLUMN roster_source_id text;
ALTER TABLE person ADD COLUMN external_id text, ADD UNIQUE(school_id,external_id);
ALTER TABLE course_section ADD COLUMN external_id text, ADD UNIQUE(school_id,external_id);
ALTER TABLE credential ADD COLUMN bound_class_id uuid,
    ADD FOREIGN KEY (school_id,bound_class_id) REFERENCES course_section(school_id,id);
CREATE INDEX credentials_by_person ON credential(person_id) WHERE revoked_at IS NULL;
CREATE TABLE local_account (
    school_id uuid NOT NULL, person_id uuid PRIMARY KEY, username text NOT NULL,
    salt bytea, secret_hash bytea,
    activation_hash bytea UNIQUE, activation_until timestamptz,
    failures int NOT NULL DEFAULT 0, locked_until timestamptz,
    UNIQUE(school_id,username),
    FOREIGN KEY(school_id,person_id) REFERENCES person(school_id,id),
    CHECK ((activation_hash IS NULL)=(activation_until IS NULL)),
    CHECK ((salt IS NULL)=(secret_hash IS NULL)),
    CHECK ((activation_hash IS NULL)<>(secret_hash IS NULL))
);

-- A join code refers to one enrolled student. Nothing is keyed by display name.
CREATE TABLE learner_card (
    school_id uuid NOT NULL, class_id uuid NOT NULL, person_id uuid NOT NULL,
    role text NOT NULL DEFAULT 'student' CHECK(role='student'),
    mode text NOT NULL CHECK(mode IN ('pin','icons')),
    code_hash bytea UNIQUE NOT NULL, salt bytea NOT NULL, secret_hash bytea NOT NULL,
    valid_until timestamptz NOT NULL,
    failures int NOT NULL DEFAULT 0, locked_until timestamptz,
    PRIMARY KEY(class_id,person_id),
    FOREIGN KEY(school_id,class_id,person_id,role) REFERENCES organization_person_role(school_id,class_id,person_id,role)
);
CREATE TABLE login_throttle (
    network_hash bytea PRIMARY KEY, attempts int NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX login_throttle_expiry ON login_throttle(expires_at);
