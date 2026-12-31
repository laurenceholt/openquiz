-- The passage is immutable like the question revision. A new edition of a
-- text gets a new ID so it cannot change existing assignments.
CREATE TABLE reading_passage (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES organization(id),
 author_id uuid NOT NULL,
 title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
 body text NOT NULL CHECK (length(body) BETWEEN 1 AND 32768),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (school_id,id),
 FOREIGN KEY (school_id,author_id) REFERENCES person(school_id,id)
);
ALTER TABLE assessment_item ADD COLUMN passage_id uuid,
 ADD FOREIGN KEY (school_id,passage_id) REFERENCES reading_passage(school_id,id);
