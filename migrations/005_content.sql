-- Authored and installed questions share an immutable student-facing revision ID.
-- A questionId groups successive edits; familyId also groups parallel versions.
ALTER TABLE assessment_item
  ADD COLUMN presentation text,
  ADD COLUMN question_id uuid,
  ADD COLUMN question_version integer,
  ADD COLUMN author_id uuid,
  ADD COLUMN authoring jsonb,
  ADD COLUMN copied_from uuid,
  ADD CONSTRAINT item_author FOREIGN KEY(school_id,author_id) REFERENCES person(school_id,id),
  ADD CONSTRAINT same_school_copy FOREIGN KEY(school_id,copied_from) REFERENCES assessment_item(school_id,id),
  ADD CONSTRAINT question_version UNIQUE(school_id,question_id,question_version),
  ADD CONSTRAINT authored_revision CHECK (
     (question_id IS NULL AND question_version IS NULL AND author_id IS NULL AND authoring IS NULL)
     OR (question_id IS NOT NULL AND question_version IS NOT NULL AND question_version>0
         AND author_id IS NOT NULL AND authoring IS NOT NULL AND catalog_id IS NULL)
  );

-- Compatibility with the mandatory primary FK of the first edition. This marker
-- is hidden from graph searches and excluded from standard evidence and practice.
INSERT INTO competency_framework (release,id,subject,jurisdiction,title) VALUES
  ('variant-labels-v1','00000000-0000-0000-0000-000000000001','Unspecified','Local','No alignment');
INSERT INTO competency_definition(release,id,framework_id,code,statement,attribution,license) VALUES
  ('variant-labels-v1','00000000-0000-0000-0000-000000000001',
  '00000000-0000-0000-0000-000000000001','Unaligned','No recorded standard','Open Quiz','0BSD');

-- Learning Commons is the sole source of sub-standard labels. An active
-- supports edge is a documented relationship, independent of prerequisite order.
CREATE TABLE learning_component (
    release text NOT NULL, id uuid NOT NULL,
    description text NOT NULL, attribution text NOT NULL, license text NOT NULL,
    PRIMARY KEY(release,id)
);
CREATE TABLE component_support (
    release text NOT NULL, component_id uuid NOT NULL, standard_id uuid NOT NULL,
    PRIMARY KEY(release,component_id,standard_id),
    FOREIGN KEY(release,component_id) REFERENCES learning_component,
    FOREIGN KEY(release,standard_id) REFERENCES competency_definition
);
CREATE INDEX components_for_standard ON component_support(release,standard_id);
CREATE TABLE item_learning_component (
    school_id uuid NOT NULL, item_id uuid NOT NULL, release text NOT NULL, component_id uuid NOT NULL,
    PRIMARY KEY(item_id,release,component_id),
    FOREIGN KEY(school_id,item_id) REFERENCES assessment_item(school_id,id),
    FOREIGN KEY(release,component_id) REFERENCES learning_component
);
CREATE INDEX component_questions ON item_learning_component(school_id,release,component_id);

-- Collections are mutable school folders. Referenced item revisions stay intact.
CREATE TABLE question_collection (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    school_id uuid NOT NULL, author_id uuid NOT NULL, title text NOT NULL,
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    UNIQUE (school_id,id),
    FOREIGN KEY(school_id,author_id) REFERENCES person(school_id,id)
);
CREATE TABLE collection_item (
    school_id uuid NOT NULL, collection_id uuid NOT NULL, item_id uuid NOT NULL,
    PRIMARY KEY(collection_id,item_id),
    FOREIGN KEY(school_id,collection_id) REFERENCES question_collection(school_id,id),
    FOREIGN KEY(school_id,item_id) REFERENCES assessment_item(school_id,id)
);
CREATE INDEX collections_for_item ON collection_item(school_id,item_id);

-- Each immutable quiz revision holds an ordered selection of validated IDs.
-- The assignment insertion checks visibility again and pins each definition.
CREATE TABLE quiz_revision (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    school_id uuid NOT NULL, quiz_id uuid NOT NULL, author_id uuid NOT NULL,
    title text NOT NULL, version integer NOT NULL CHECK(version>0),
    item_ids uuid[] NOT NULL CHECK(cardinality(item_ids) BETWEEN 1 AND 100 AND array_position(item_ids,NULL) IS NULL),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(school_id,id), UNIQUE(school_id,quiz_id,version),
    FOREIGN KEY(school_id,author_id) REFERENCES person(school_id,id)
);
CREATE FUNCTION check_quiz_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Create a new quiz revision'; END IF;
    IF cardinality(NEW.item_ids) <> (SELECT count(*) FROM assessment_item
        WHERE school_id=NEW.school_id AND id=ANY(NEW.item_ids)) THEN
        RAISE EXCEPTION 'Duplicate or unknown question in quiz';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER immutable_quiz BEFORE INSERT OR UPDATE ON quiz_revision
  FOR EACH ROW EXECUTE FUNCTION check_quiz_revision();
ALTER TABLE assessment_form ADD COLUMN quiz_revision_id uuid,
  ADD CONSTRAINT assigned_quiz FOREIGN KEY(school_id,quiz_revision_id)
  REFERENCES quiz_revision(school_id,id);

-- Idempotency covers agent-created questions, revisions, quizzes and collections.
CREATE TABLE content_write (
    credential_id uuid NOT NULL REFERENCES credential,
    request_key text NOT NULL, request_hash bytea NOT NULL, result jsonb NOT NULL,
    PRIMARY KEY(credential_id,request_key)
);
