-- CEDS IDS v14 logical subset. See docs/model.md for the projection and extensions.
CREATE TABLE organization (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL
);
CREATE TABLE person (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    school_id uuid NOT NULL REFERENCES organization,
    display_name text NOT NULL,
    role text NOT NULL CHECK (role IN ('admin','teacher','student')),
    active boolean NOT NULL DEFAULT true,
    UNIQUE(school_id,id), UNIQUE(school_id,id,role)
);
CREATE TABLE course_section (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    school_id uuid NOT NULL REFERENCES organization,
    title text NOT NULL, subject text NOT NULL,
    UNIQUE(school_id,id)
);
-- Only administrators manage teacher membership. Students can be enrolled in many classes.
CREATE TABLE organization_person_role (
    school_id uuid NOT NULL, class_id uuid NOT NULL, person_id uuid NOT NULL,
    role text NOT NULL CHECK(role IN ('teacher','student')),
    active boolean NOT NULL DEFAULT true,
    PRIMARY KEY(class_id,person_id),
    UNIQUE(school_id,class_id,person_id,role),
    FOREIGN KEY(school_id,class_id) REFERENCES course_section(school_id,id),
    FOREIGN KEY(school_id,person_id,role) REFERENCES person(school_id,id,role)
);
CREATE INDEX person_sections ON organization_person_role(person_id,class_id) WHERE active;
-- An agent credential delegates to a person, never a copy of class permissions.
CREATE TABLE credential (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    school_id uuid NOT NULL, person_id uuid NOT NULL,
    digest bytea NOT NULL UNIQUE CHECK(octet_length(digest)=32),
    agent_name text CHECK(length(btrim(agent_name))>0),
    issued_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL, revoked_at timestamptz,
    CHECK(expires_at>issued_at),
    UNIQUE(school_id,id),
    FOREIGN KEY(school_id,person_id) REFERENCES person(school_id,id)
);
CREATE TABLE audit_event (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, occurred_at timestamptz NOT NULL DEFAULT now(),
    request_id uuid NOT NULL, school_id uuid NOT NULL, credential_id uuid NOT NULL,
    class_id uuid, resource_id uuid, action text NOT NULL, outcome integer NOT NULL,
    FOREIGN KEY(school_id,credential_id) REFERENCES credential(school_id,id)
);
CREATE INDEX audit_by_class ON audit_event(school_id,class_id,id);
-- Public reference graph. A node's identity includes its release.
CREATE TABLE competency_framework (
    release text NOT NULL, id uuid NOT NULL, subject text NOT NULL,
    jurisdiction text NOT NULL, title text NOT NULL,
    PRIMARY KEY(release,id)
);
CREATE TABLE competency_definition (
    release text NOT NULL, id uuid NOT NULL, framework_id uuid NOT NULL,
    code text NOT NULL, statement text NOT NULL, attribution text NOT NULL, license text NOT NULL,
    PRIMARY KEY(release,id),
    FOREIGN KEY(release,framework_id) REFERENCES competency_framework
);
CREATE INDEX lookup_code ON competency_definition(code);
CREATE TABLE standard_link (
    release text NOT NULL, origin uuid NOT NULL, destination uuid NOT NULL,
    relation text NOT NULL CHECK(relation IN ('hasStandardAlignment','buildsTowards')),
    similarity numeric CHECK(similarity BETWEEN 0 AND 1),
    PRIMARY KEY(release,origin,destination,relation),
    FOREIGN KEY(release,origin) REFERENCES competency_definition,
    FOREIGN KEY(release,destination) REFERENCES competency_definition
);
-- Each item is one immutable revision. Unpublishing affects new assignments only.
CREATE TABLE assessment_item (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    school_id uuid NOT NULL REFERENCES organization,
    family_id uuid NOT NULL, subject text NOT NULL, grade text NOT NULL,
    item_type text NOT NULL CHECK(item_type IN ('MultipleChoice','MultipleResponse','ShortAnswer','Matching')),
    stem text NOT NULL, config jsonb NOT NULL, rubric jsonb NOT NULL, rights text NOT NULL,
    published boolean NOT NULL DEFAULT false, UNIQUE(school_id,id)
);
CREATE FUNCTION restrict_item_updates() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(OLD)-'published') IS DISTINCT FROM (to_jsonb(NEW)-'published') THEN
        RAISE EXCEPTION 'Issue a new item revision instead of replacing an existing one';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER immutable_item BEFORE UPDATE ON assessment_item
    FOR EACH ROW EXECUTE FUNCTION restrict_item_updates();
CREATE INDEX item_search ON assessment_item(school_id,subject,grade,item_type) WHERE published;
CREATE TABLE competency_def_association (
    school_id uuid NOT NULL, item_id uuid NOT NULL, release text NOT NULL, standard_id uuid NOT NULL,
    primary_alignment boolean NOT NULL, source_label text NOT NULL,
    review_status text NOT NULL CHECK(review_status IN ('approved','candidate','demo')),
    PRIMARY KEY(item_id,release,standard_id),
    FOREIGN KEY(release,standard_id) REFERENCES competency_definition,
    FOREIGN KEY(school_id,item_id) REFERENCES assessment_item(school_id,id)
);
CREATE UNIQUE INDEX primary_standard ON competency_def_association(item_id) WHERE primary_alignment;
CREATE INDEX by_standard ON competency_def_association(release,standard_id);
-- One ordered form per assignment. The set and order are pinned on creation.
CREATE TABLE assessment_form (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), school_id uuid NOT NULL,
    class_id uuid NOT NULL, title text NOT NULL CHECK(length(btrim(title))>0),
    due_at timestamptz, status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','cancelled')),
    version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
    credential_id uuid NOT NULL, request_key text NOT NULL, request_hash bytea NOT NULL,
    UNIQUE(school_id,class_id,id), UNIQUE(credential_id,request_key),
    FOREIGN KEY(school_id,class_id) REFERENCES course_section(school_id,id),
    FOREIGN KEY(school_id,credential_id) REFERENCES credential(school_id,id)
);
CREATE TABLE assessment_form_section_item (
    school_id uuid NOT NULL, class_id uuid NOT NULL, assignment_id uuid NOT NULL, item_id uuid NOT NULL,
    sequence_number integer NOT NULL CHECK(sequence_number>0),
    release text NOT NULL, standard_id uuid NOT NULL,
    PRIMARY KEY(assignment_id,item_id), UNIQUE(assignment_id,sequence_number),
    FOREIGN KEY(school_id,class_id,assignment_id) REFERENCES assessment_form(school_id,class_id,id),
    FOREIGN KEY(school_id,item_id) REFERENCES assessment_item(school_id,id),
    FOREIGN KEY(item_id,release,standard_id) REFERENCES competency_def_association(item_id,release,standard_id)
);
-- The roster is snapshotted, but active membership is rechecked on delivery.
CREATE TABLE assessment_registration (
    school_id uuid NOT NULL, class_id uuid NOT NULL, assignment_id uuid NOT NULL, learner_id uuid NOT NULL,
    role text NOT NULL DEFAULT 'student' CHECK(role='student'),
    PRIMARY KEY(assignment_id,learner_id),
    FOREIGN KEY(school_id,class_id,assignment_id) REFERENCES assessment_form(school_id,class_id,id),
    FOREIGN KEY(school_id,class_id,learner_id,role) REFERENCES organization_person_role(school_id,class_id,person_id,role)
);
CREATE INDEX learner_assignments ON assessment_registration(learner_id,assignment_id);
-- One logical participant session per assigned learner. Resumes share that session.
CREATE TABLE assessment_participant_session (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    assignment_id uuid NOT NULL, learner_id uuid NOT NULL, started_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(assignment_id,learner_id), UNIQUE(id,assignment_id,learner_id),
    FOREIGN KEY(assignment_id,learner_id) REFERENCES assessment_registration
);
CREATE TABLE assessment_item_response (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    participant_session_id uuid NOT NULL, assignment_id uuid NOT NULL, learner_id uuid NOT NULL,
    item_id uuid NOT NULL, submission_id uuid NOT NULL, raw_answer jsonb NOT NULL,
    score_value smallint NOT NULL CHECK(score_value IN (0,1)),
    attempt_number integer NOT NULL CHECK(attempt_number>0),
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(learner_id,assignment_id,submission_id),
    UNIQUE(assignment_id,learner_id,item_id,attempt_number),
    FOREIGN KEY(participant_session_id,assignment_id,learner_id)
        REFERENCES assessment_participant_session(id,assignment_id,learner_id),
    FOREIGN KEY(assignment_id,item_id) REFERENCES assessment_form_section_item(assignment_id,item_id)
);
CREATE INDEX attempts_by_time ON assessment_item_response(assignment_id,learner_id,submitted_at);
