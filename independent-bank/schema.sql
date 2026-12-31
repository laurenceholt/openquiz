-- Run once in a dedicated PostgreSQL database. The bank has no schools,
-- credentials, learners, answers submitted by students or source snapshots.
-- Names are prefixed because some managed services only expose public.
CREATE TABLE public.oq_bank_competency_framework (
  release text NOT NULL, id uuid NOT NULL,
  subject text NOT NULL, jurisdiction text NOT NULL, title text NOT NULL,
  PRIMARY KEY (release, id)
);
CREATE TABLE public.oq_bank_competency_definition (
  release text NOT NULL, id uuid NOT NULL, framework_id uuid NOT NULL,
  code text NOT NULL, statement text NOT NULL,
  attribution text NOT NULL, license text NOT NULL,
  PRIMARY KEY (release, id),
  FOREIGN KEY (release, framework_id)
    REFERENCES public.oq_bank_competency_framework(release, id)
);
CREATE INDEX oq_bank_code ON public.oq_bank_competency_definition (lower(code));
CREATE TABLE public.oq_bank_catalog_item (
  id uuid PRIMARY KEY,
  family_id uuid NOT NULL, variant_id text NOT NULL UNIQUE,
  variant smallint NOT NULL CHECK (variant > 0),
  state text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  grade text NOT NULL CHECK (btrim(grade) <> ''),
  item_type text NOT NULL CHECK (
    item_type IN ('MultipleChoice','MultipleResponse','ShortAnswer','Matching')
  ),
  stem text NOT NULL CHECK (btrim(stem) <> ''),
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  rubric jsonb NOT NULL CHECK (jsonb_typeof(rubric) IN ('object','string','array')),
  presentation text NOT NULL CHECK (length(presentation) > 0),
  review_status text NOT NULL CHECK (
    review_status IN ('approved','human_review_pending','pilot_evals_passed_pending_human_review')
  ),
  published boolean NOT NULL DEFAULT true
);
CREATE INDEX oq_bank_state_grade_type ON public.oq_bank_catalog_item(state,grade,item_type,id) WHERE published;
CREATE INDEX oq_bank_family ON public.oq_bank_catalog_item(family_id,variant);
CREATE TABLE public.oq_bank_catalog_alignment (
  catalog_id uuid NOT NULL REFERENCES public.oq_bank_catalog_item(id),
  release text NOT NULL, standard_id uuid NOT NULL,
  source_label text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('standard','group','unresolved','unspecified')),
  primary_alignment boolean NOT NULL,
  PRIMARY KEY (catalog_id, release, standard_id),
  FOREIGN KEY (release, standard_id)
    REFERENCES public.oq_bank_competency_definition(release, id)
);
CREATE UNIQUE INDEX oq_bank_primary ON public.oq_bank_catalog_alignment(catalog_id) WHERE primary_alignment;
CREATE INDEX oq_bank_standard ON public.oq_bank_catalog_alignment(standard_id,catalog_id);
CREATE INDEX oq_bank_source_label ON public.oq_bank_catalog_alignment(lower(source_label));
