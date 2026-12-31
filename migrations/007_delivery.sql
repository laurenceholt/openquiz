-- Delivery policy belongs to the assignment. Each learner has independent timing,
-- accommodation and pause state. Server time is always authoritative.
ALTER TABLE assessment_form
 ADD COLUMN mode text NOT NULL DEFAULT 'practice' CHECK (mode IN ('practice','assessment')),
 ADD COLUMN opens_at timestamptz,
 ADD COLUMN closes_at timestamptz,
 ADD COLUMN time_limit_minutes integer CHECK (time_limit_minutes BETWEEN 1 AND 1440),
 ADD COLUMN max_attempts integer CHECK (max_attempts BETWEEN 1 AND 100),
 ADD COLUMN score_release text NOT NULL DEFAULT 'immediate' CHECK (score_release IN ('immediate','complete','manual')),
 ADD COLUMN scores_released boolean NOT NULL DEFAULT false,
 ADD COLUMN block_paste boolean NOT NULL DEFAULT true,
 ADD COLUMN shuffle_items boolean NOT NULL DEFAULT false,
 ADD CHECK (opens_at IS NULL OR closes_at IS NULL OR closes_at>opens_at),
 ADD CHECK (mode='practice' OR (max_attempts IS NOT DISTINCT FROM 1 AND score_release<>'immediate'));
ALTER TABLE assessment_registration
 ADD COLUMN opened_at timestamptz,
 ADD COLUMN extra_minutes integer NOT NULL DEFAULT 0 CHECK(extra_minutes BETWEEN 0 AND 1440),
 ADD COLUMN allow_paste boolean NOT NULL DEFAULT false,
 ADD COLUMN paused boolean NOT NULL DEFAULT false;

CREATE TABLE response_draft (
 assignment_id uuid NOT NULL, learner_id uuid NOT NULL, item_id uuid NOT NULL,
 answer jsonb NOT NULL, version int NOT NULL DEFAULT 1,
 PRIMARY KEY(assignment_id,learner_id,item_id),
 FOREIGN KEY(assignment_id,learner_id) REFERENCES assessment_registration,
 FOREIGN KEY(assignment_id,item_id) REFERENCES assessment_form_section_item
);
-- No URLs, clipboard contents, browsing history or student text in these events.
CREATE TABLE session_signal (
 assignment_id uuid NOT NULL, learner_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('hidden','returned','paste_blocked','fullscreen_exit')),
 bucket bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())/5),
 happened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(assignment_id,learner_id,kind,bucket),
 FOREIGN KEY(assignment_id,learner_id) REFERENCES assessment_registration
);
CREATE TABLE response_review (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 response_id uuid NOT NULL REFERENCES assessment_item_response,
 author uuid NOT NULL REFERENCES credential,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 feedback text CHECK(feedback IN ('check_units','check_sign','read_again','show_steps','try_again','well_done')),
 override_value smallint CHECK(override_value IN (0,1))
);
CREATE INDEX review_latest ON response_review(response_id,id DESC);
CREATE VIEW reviewed_answer AS
 SELECT a.*,coalesce(v.override_value,a.score_value) AS effective_score,v.feedback
 FROM assessment_item_response a LEFT JOIN LATERAL
 (SELECT feedback,override_value FROM response_review WHERE response_id=a.id ORDER BY id DESC LIMIT 1) v ON true;

CREATE VIEW learner_delivery AS
 SELECT r.school_id,r.class_id,r.assignment_id,r.learner_id,r.paused,r.opened_at,r.extra_minutes,
 f.mode,f.time_limit_minutes,f.opens_at,f.closes_at,f.shuffle_items,f.max_attempts,f.score_release,
 f.block_paste AND NOT r.allow_paste AS block_paste,
 least(f.closes_at,r.opened_at+make_interval(mins=>f.time_limit_minutes+r.extra_minutes)) AS deadline,
 f.scores_released OR f.score_release='immediate' OR
 (f.score_release='complete' AND NOT EXISTS(
 SELECT 1 FROM assessment_form_section_item q WHERE q.assignment_id=f.id AND NOT EXISTS(
 SELECT 1 FROM assessment_item_response a WHERE a.assignment_id=f.id AND a.learner_id=r.learner_id AND a.item_id=q.item_id))) AS can_score
 FROM assessment_registration r JOIN assessment_form f ON f.id=r.assignment_id WHERE f.status='active';

-- All callers must have checked the current roster and locked registration.
CREATE FUNCTION delivery_blocked(d learner_delivery) RETURNS text LANGUAGE sql VOLATILE AS $$
 SELECT CASE WHEN d.paused THEN 'Your teacher has paused this assignment.'
   WHEN d.opens_at>clock_timestamp() THEN 'This assignment has not opened yet.'
   WHEN d.deadline<=clock_timestamp() THEN 'The time for this assignment has ended.'
   WHEN d.time_limit_minutes IS NOT NULL AND d.opened_at IS NULL THEN 'Start the timer first.' END
$$;

-- One compact view for the teacher UI, alternate dashboards and authorized agents.
CREATE FUNCTION class_grid(org uuid, section uuid, task uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
WITH roster AS (
 SELECT p.id,p.display_name AS name,r.paused,r.opened_at,r.extra_minutes,
  (SELECT count(*) FROM session_signal s WHERE s.assignment_id=task AND s.learner_id=p.id AND kind='hidden') AS departures,
  (SELECT count(*) FROM session_signal s WHERE s.assignment_id=task AND s.learner_id=p.id AND kind='paste_blocked') AS pastes
 FROM assessment_registration r JOIN person p ON p.id=r.learner_id AND p.active
 JOIN organization_person_role m ON m.person_id=p.id AND m.class_id=section AND m.active AND m.role='student'
 WHERE r.school_id=org AND r.class_id=section AND r.assignment_id=task
), cells AS (
 SELECT a.learner_id, jsonb_object_agg(a.item_id,jsonb_build_object(
  'responseId',a.id,'answer',a.raw_answer,'correct',a.effective_score=1,
  'originalCorrect',a.score_value=1,'feedback',a.feedback,'submittedAt',a.submitted_at)) AS answers
 FROM reviewed_answer a JOIN roster t ON t.id=a.learner_id
 WHERE a.assignment_id=task AND a.attempt_number=1 GROUP BY a.learner_id
)
SELECT jsonb_build_object('assignmentId',f.id,'title',f.title,'mode',f.mode,'scoresReleased',f.scores_released,
  'itemIds',(SELECT jsonb_agg(item_id ORDER BY sequence_number) FROM assessment_form_section_item WHERE assignment_id=f.id),
  'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('learnerId',s.id,'name',s.name,
   'departures',s.departures,'blockedPastes',s.pastes,'paused',s.paused,'startedAt',s.opened_at,
   'extraMinutes',s.extra_minutes,'answers',coalesce(c.answers,'{}')) ORDER BY s.name,s.id)
   FROM roster s LEFT JOIN cells c ON c.learner_id=s.id),'[]'))
FROM assessment_form f WHERE f.school_id=org AND f.class_id=section AND f.id=task
$$;

-- Only an opaque assignment ID is broadcast after a successful commit.
CREATE FUNCTION signal_grid() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE task uuid;
BEGIN
 IF TG_TABLE_NAME='response_review' THEN
    SELECT assignment_id INTO task FROM assessment_item_response WHERE id=NEW.response_id;
 ELSE task:=NEW.assignment_id; END IF;
 PERFORM pg_notify('oq_grid',task::text);
 RETURN NEW;
END $$;
CREATE TRIGGER notify_grid AFTER INSERT ON assessment_item_response FOR EACH ROW EXECUTE FUNCTION signal_grid();
CREATE TRIGGER notify_signal AFTER INSERT ON session_signal FOR EACH ROW EXECUTE FUNCTION signal_grid();
CREATE TRIGGER notify_review AFTER INSERT ON response_review FOR EACH ROW EXECUTE FUNCTION signal_grid();
CREATE TRIGGER notify_pause AFTER UPDATE ON assessment_registration FOR EACH ROW EXECUTE FUNCTION signal_grid();
