-- School-approved CASE identifiers for reporting. These references never create
-- standards, prerequisites, component tags, or student evidence.
CREATE TABLE school_case_standard (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES organization,
  approved_by uuid NOT NULL,
  release text NOT NULL CHECK(release <> 'variant-labels-v1'),
  standard_id uuid NOT NULL,
  document_identifier text NOT NULL,
  document_uri text NOT NULL,
  document_title text NOT NULL,
  item_identifier text NOT NULL,
  item_uri text NOT NULL,
  item_code text,
  association_identifier text,
  version integer NOT NULL DEFAULT 1 CHECK(version > 0),
  UNIQUE (school_id,release,document_identifier,item_identifier),
  FOREIGN KEY(school_id,approved_by) REFERENCES person(school_id,id),
  FOREIGN KEY(release,standard_id) REFERENCES competency_definition
);
CREATE INDEX case_from_standard ON school_case_standard(school_id,standard_id,release);
