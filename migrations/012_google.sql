-- Local roster identities and course IDs are separate from SSO and SIS identifiers.
ALTER TABLE person ADD COLUMN google_id text, ADD UNIQUE (school_id,google_id);
ALTER TABLE course_section ADD COLUMN google_id text, ADD UNIQUE (school_id,google_id);
