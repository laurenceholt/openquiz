-- An LTI login is restricted to one existing learner registration.
ALTER TABLE credential ADD COLUMN bound_assignment_id uuid,
    ADD CONSTRAINT lti_assignment_requires_class
       CHECK (bound_assignment_id IS NULL OR (bound_class_id IS NOT NULL AND agent_name IS NULL)),
    ADD CONSTRAINT lti_assignment_school FOREIGN KEY(school_id,bound_class_id,bound_assignment_id)
       REFERENCES assessment_form(school_id,class_id,id),
    ADD CONSTRAINT lti_assignment_student FOREIGN KEY(bound_assignment_id,person_id)
       REFERENCES assessment_registration(assignment_id,learner_id);

CREATE TABLE lti_identity (
    school_id uuid NOT NULL,
    registration bytea NOT NULL,
    subject text NOT NULL,
    person_id uuid NOT NULL,
    PRIMARY KEY(registration,subject),
    UNIQUE(registration,person_id),
    FOREIGN KEY(school_id,person_id) REFERENCES person(school_id,id)
);
CREATE TABLE lti_resource (
    school_id uuid NOT NULL,
    registration bytea NOT NULL,
    resource_id text NOT NULL,
    class_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    PRIMARY KEY(registration,resource_id),
    UNIQUE(registration,assignment_id),
    FOREIGN KEY(school_id,class_id,assignment_id) REFERENCES assessment_form(school_id,class_id,id)
);

-- Keep only digests of state, one-time exchange codes and browser binding values.
CREATE TABLE lti_challenge (
    state_hash bytea PRIMARY KEY,
    registration bytea NOT NULL,
    proof_hash bytea NOT NULL,
    nonce text NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now()+interval '5 minutes'
);
CREATE INDEX lti_challenge_expiry ON lti_challenge(expires_at);
CREATE TABLE lti_handoff (
    code_hash bytea PRIMARY KEY,
    registration bytea NOT NULL,
    proof_hash bytea NOT NULL,
    person_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    subject text NOT NULL,
    resource_id text NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now()+interval '60 seconds',
    FOREIGN KEY(assignment_id,person_id) REFERENCES assessment_registration(assignment_id,learner_id)
);
CREATE INDEX lti_handoff_expiry ON lti_handoff(expires_at);
