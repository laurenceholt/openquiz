-- A revision is shared across schools. Assignment pins only the selected
-- questions, retaining the core foreign keys and the school's own item IDs.
CREATE TABLE catalog_item (
    id uuid PRIMARY KEY, family_id uuid NOT NULL, variant_id text NOT NULL UNIQUE,
    variant smallint NOT NULL CHECK (variant > 0), state text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
    grade text NOT NULL, item_type text NOT NULL CHECK (item_type IN
      ('MultipleChoice','MultipleResponse','ShortAnswer','Matching')),
    stem text NOT NULL CHECK (length(trim(stem)) > 0), config jsonb NOT NULL,
    rubric jsonb NOT NULL, presentation text NOT NULL, review_status text NOT NULL,
    published boolean NOT NULL DEFAULT true
);
CREATE INDEX catalog_search ON catalog_item(state,grade,item_type) WHERE published;
CREATE TABLE catalog_alignment (
    catalog_id uuid NOT NULL REFERENCES catalog_item,
    release text NOT NULL, standard_id uuid NOT NULL, source_label text NOT NULL,
    kind text NOT NULL CHECK(kind IN ('standard','group','unresolved','unspecified')),
    primary_alignment boolean NOT NULL,
    PRIMARY KEY (catalog_id,release,standard_id),
    FOREIGN KEY (release,standard_id) REFERENCES competency_definition
);
CREATE UNIQUE INDEX catalog_primary ON catalog_alignment(catalog_id) WHERE primary_alignment;
CREATE INDEX catalog_standards ON catalog_alignment(standard_id,catalog_id);
ALTER TABLE assessment_item ADD COLUMN catalog_id uuid REFERENCES catalog_item;
ALTER TABLE assessment_item ADD UNIQUE (school_id,catalog_id);
CREATE FUNCTION restrict_catalog_updates() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(OLD)-'published') IS DISTINCT FROM (to_jsonb(NEW)-'published') THEN
        RAISE EXCEPTION 'Issue a new catalog revision';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER immutable_catalog_item BEFORE UPDATE ON catalog_item
    FOR EACH ROW EXECUTE FUNCTION restrict_catalog_updates();
