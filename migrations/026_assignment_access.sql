-- Existing assignments keep their original recipient list. A removed
-- registration remains available for reinstatement and school records.
ALTER TABLE assessment_form
 ADD COLUMN whole_class boolean NOT NULL DEFAULT false,
 ADD COLUMN auto_enroll boolean NOT NULL DEFAULT false,
 ADD CHECK (NOT auto_enroll OR (whole_class AND follow_up_for IS NULL));
-- Older versions recorded the recipients but not the wholeClass switch.
-- Offer the opt-in only where the entire current roster already has work.
-- No existing assignment gains recipients or enrolls anyone by default.
UPDATE assessment_form f SET whole_class=true
 WHERE f.follow_up_for IS NULL AND EXISTS (
   SELECT FROM organization_person_role m WHERE m.class_id=f.class_id AND m.role='student' AND m.active)
 AND NOT EXISTS (
   SELECT FROM organization_person_role m WHERE m.class_id=f.class_id AND m.role='student' AND m.active
   AND NOT EXISTS (SELECT FROM assessment_registration r WHERE r.assignment_id=f.id AND r.learner_id=m.person_id));

ALTER TABLE assessment_registration
 ADD COLUMN removed boolean NOT NULL DEFAULT false,
 ADD COLUMN due_at timestamptz,
 ADD COLUMN closes_at timestamptz,
 ADD COLUMN run_number int NOT NULL DEFAULT 1 CHECK (run_number>0),
 ADD COLUMN awaiting_release boolean NOT NULL DEFAULT false;

-- Each quiz run has its own question-attempt counters. Submission UUIDs
-- remain unique across runs so network retries cannot become new answers.
ALTER TABLE assessment_item_response
 ADD COLUMN run_number int NOT NULL DEFAULT 1 CHECK (run_number>0),
 DROP CONSTRAINT assessment_item_response_assignment_id_learner_id_item_id_a_key,
 ADD UNIQUE(assignment_id,learner_id,run_number,item_id,attempt_number);

-- Preserve the displayed marks as they were at restart, even if the key or
-- rubric changes later. All original response and review rows stay intact.
CREATE TABLE assignment_restart (
 assignment_id uuid NOT NULL, learner_id uuid NOT NULL, run_number int NOT NULL,
 teacher_id uuid NOT NULL REFERENCES person(id),
 restarted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 started_at timestamptz, responses jsonb NOT NULL, drafts jsonb NOT NULL,
 PRIMARY KEY(assignment_id,learner_id,run_number),
 FOREIGN KEY(assignment_id,learner_id) REFERENCES assessment_registration ON DELETE CASCADE
);

CREATE VIEW live_registration AS SELECT * FROM assessment_registration WHERE NOT removed;
CREATE VIEW current_response AS
 SELECT a.id,a.participant_session_id,a.assignment_id,a.learner_id,a.item_id,
        a.submission_id,a.raw_answer,a.score_value,a.attempt_number,a.submitted_at
 FROM assessment_item_response a JOIN live_registration r USING(assignment_id,learner_id,run_number);

-- Take the same accommodation snapshot as the original class assignment.
-- Adding an existing student never replaces their settings or work.
CREATE FUNCTION add_recipient(task uuid, student uuid, restore boolean) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
 IF restore THEN
  UPDATE assessment_registration SET removed=false
   WHERE assignment_id=task AND learner_id=student AND removed;
 END IF;
 IF EXISTS (SELECT FROM assessment_registration WHERE assignment_id=task AND learner_id=student)
 THEN RETURN; END IF;
 INSERT INTO assessment_registration
   (school_id,class_id,assignment_id,learner_id,extra_minutes,allow_paste,awaiting_release)
 SELECT f.school_id,f.class_id,f.id,student,
   CASE WHEN f.time_limit_minutes IS NULL THEN 0 ELSE
     coalesce(nullif(d.extra_minutes,0),ceil(f.time_limit_minutes*d.extra_percent/100.0)::int,0) END,
   coalesce(d.allow_paste,false), f.scores_released AND f.score_release='manual'
 FROM assessment_form f LEFT JOIN student_accommodation d
   ON d.school_id=f.school_id AND d.learner_id=student
 WHERE f.id=task AND f.status='active' AND f.follow_up_for IS NULL
 ON CONFLICT(assignment_id,learner_id) DO NOTHING;
END $$;

-- Both individual enrollment and roster imports write class membership.
-- Serialize with the snapshot taken during whole-class assignment creation.
CREATE FUNCTION enroll_current_work() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE task uuid;
BEGIN
 IF TG_OP='UPDATE' AND OLD.active THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.class_id::text,90473));
 FOR task IN SELECT id FROM assessment_form
   WHERE school_id=NEW.school_id AND class_id=NEW.class_id AND auto_enroll
     AND status='active' AND (closes_at IS NULL OR closes_at>clock_timestamp())
   ORDER BY id FOR SHARE
 LOOP
   PERFORM add_recipient(task,NEW.person_id,false);
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER enroll_work AFTER INSERT OR UPDATE OF active ON organization_person_role
 FOR EACH ROW WHEN (NEW.active AND NEW.role='student') EXECUTE FUNCTION enroll_current_work();
CREATE TRIGGER notify_join AFTER INSERT ON assessment_registration
 FOR EACH ROW EXECUTE FUNCTION signal_grid();

-- From here on use only current responses for delivery, grades, reports
-- and new follow-ups. Historical exposure still counts when suggesting items.
CREATE OR REPLACE VIEW reviewed_answer AS
 SELECT a.*,(mark.points=q.max_points)::int::smallint AS effective_score,v.feedback,v.override_value,
 mark.points::float8 AS points,q.max_points,q.written,v.id AS review_id,
 (q.written AND (mark.points IS NULL OR (v.points IS NOT NULL AND v.released_at IS NULL))) AS waiting
 FROM current_response a JOIN graded_question q USING (assignment_id,item_id)
 LEFT JOIN corrected_score s ON s.correction_id=q.correction_id AND s.response_id=a.id
 LEFT JOIN LATERAL (SELECT id,feedback,override_value,points,released_at FROM response_review
    WHERE response_id=a.id ORDER BY id DESC LIMIT 1) v ON true
 CROSS JOIN LATERAL (SELECT coalesce(v.points,v.override_value,
   CASE WHEN q.action='credit' THEN q.max_points END,s.score,a.score_value) AS points) mark;

CREATE OR REPLACE VIEW assignment_mark AS
 SELECT a.* FROM reviewed_answer a
 UNION ALL
 SELECT NULL::uuid,s.id,r.assignment_id,r.learner_id,q.item_id,NULL::uuid,NULL::jsonb,
        NULL::smallint,1,q.changed_at,1::smallint,NULL::text,NULL::smallint,
        q.max_points::float8,q.max_points,q.written,NULL::bigint,false
 FROM graded_question q JOIN live_registration r USING (assignment_id)
 -- A late joiner can have credit before they have ever started a session.
 LEFT JOIN assessment_participant_session s USING (assignment_id,learner_id)
 WHERE q.action='credit' AND NOT EXISTS (
  SELECT FROM current_response a WHERE a.assignment_id=r.assignment_id
    AND a.learner_id=r.learner_id AND a.item_id=q.item_id
 );

-- A newly submitted or revised mark needs a fresh release, including when
-- the teacher already released grades to other students.
CREATE OR REPLACE VIEW learner_delivery AS
 SELECT r.school_id,r.class_id,r.assignment_id,r.learner_id,r.paused,r.opened_at,r.extra_minutes,
 f.mode,f.time_limit_minutes,f.opens_at,coalesce(r.closes_at,f.closes_at) AS closes_at,f.shuffle_items,f.max_attempts,f.score_release,
 f.block_paste AND NOT r.allow_paste AS block_paste,
 least(coalesce(r.closes_at,f.closes_at),r.opened_at+make_interval(mins=>f.time_limit_minutes+r.extra_minutes)) AS deadline,
 NOT EXISTS(SELECT FROM reviewed_answer w WHERE w.assignment_id=f.id AND w.learner_id=r.learner_id AND w.waiting)
 AND NOT EXISTS(SELECT FROM graded_question q WHERE q.assignment_id=f.id AND q.written
   AND q.action IS DISTINCT FROM 'credit' AND NOT EXISTS(
    SELECT FROM current_response w WHERE w.assignment_id=f.id AND w.item_id=q.item_id
      AND w.learner_id=r.learner_id))
 AND ((f.scores_released AND NOT r.awaiting_release) OR f.score_release='immediate' OR
 (f.score_release='complete' AND NOT EXISTS(
 SELECT 1 FROM graded_question q WHERE q.assignment_id=f.id AND q.action IS DISTINCT FROM 'credit' AND NOT EXISTS(
 SELECT 1 FROM current_response a WHERE a.assignment_id=f.id AND a.learner_id=r.learner_id AND a.item_id=q.item_id)))) AS can_score,r.run_number,coalesce(r.due_at,f.due_at) AS due_at
 FROM live_registration r JOIN assessment_form f ON f.id=r.assignment_id WHERE f.status='active';

CREATE OR REPLACE FUNCTION class_grid(org uuid, section uuid, task uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
WITH roster AS (
 SELECT p.id,p.display_name AS name,r.paused,r.opened_at,r.extra_minutes,r.run_number,r.awaiting_release,r.due_at,
  (SELECT count(*) FROM session_signal s WHERE s.assignment_id=task AND s.learner_id=p.id AND kind='hidden') AS departures,
  (SELECT count(*) FROM session_signal s WHERE s.assignment_id=task AND s.learner_id=p.id AND kind='paste_blocked') AS pastes
 FROM live_registration r JOIN person p ON p.id=r.learner_id AND p.active
 JOIN organization_person_role m ON m.person_id=p.id AND m.class_id=section AND m.active AND m.role='student'
 WHERE r.school_id=org AND r.class_id=section AND r.assignment_id=task
), totals AS (
 SELECT coalesce(jsonb_agg(item_id ORDER BY sequence_number),'[]') AS ids,
        count(*) AS n,coalesce(sum(max_points),0) AS possible
 FROM graded_question WHERE assignment_id=task
), cells AS (
 SELECT a.learner_id, count(a.points) AS graded, sum(a.points) AS earned,
 bool_or(a.waiting) AS waiting,
 jsonb_object_agg(a.item_id,jsonb_build_object(
  'responseId',a.id,'answer',a.raw_answer,'correct',a.effective_score=1,
  'points',a.points,'maxPoints',a.max_points,'waitingForTeacher',a.waiting,
  'override',a.override_value,'originalCorrect',a.score_value=1,'feedback',a.feedback,'submittedAt',a.submitted_at)) AS answers
 FROM assignment_mark a JOIN roster t ON t.id=a.learner_id
 WHERE a.assignment_id=task AND a.attempt_number=1 GROUP BY a.learner_id
)
SELECT jsonb_build_object('assignmentId',f.id,'title',f.title,'mode',f.mode,
  'scoresReleased',f.scores_released AND NOT EXISTS(SELECT FROM roster WHERE awaiting_release) AND NOT EXISTS(SELECT FROM cells WHERE waiting),
  'itemIds',t.ids,'pointsPossible',t.possible,
  'averagePercent',(SELECT avg(100.0*earned/nullif(t.possible,0)) FROM cells WHERE graded=t.n),
  'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('learnerId',s.id,'name',s.name,
   'runNumber',s.run_number,'dueAt',coalesce(s.due_at,f.due_at),'departures',s.departures,'blockedPastes',s.pastes,'paused',s.paused,'startedAt',s.opened_at,
   'pointsEarned',CASE WHEN c.graded=t.n THEN c.earned END,
   'extraMinutes',s.extra_minutes,'answers',coalesce(c.answers,'{}')) ORDER BY s.name,s.id)
   FROM roster s LEFT JOIN cells c ON c.learner_id=s.id),'[]'))
FROM assessment_form f CROSS JOIN totals t WHERE f.school_id=org AND f.class_id=section AND f.id=task
$$;

CREATE OR REPLACE FUNCTION lock_practice_source(p_school uuid, p_class uuid, p_source uuid, p_learner uuid)
RETURNS uuid LANGUAGE plpgsql AS $body$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_learner::text, 90472));
    RETURN (SELECT r.learner_id FROM live_registration r
        JOIN assessment_form f ON f.id=r.assignment_id
        WHERE r.school_id=p_school AND r.class_id=p_class AND r.assignment_id=p_source
          AND r.learner_id=p_learner AND f.status='active' FOR SHARE OF f FOR UPDATE OF r);
END
$body$;

CREATE OR REPLACE FUNCTION practice_plan(p_school uuid, p_class uuid, p_source uuid, p_learner uuid,
                              p_shared boolean)
RETURNS jsonb LANGUAGE sql STABLE AS $plan$
WITH origin AS (
    SELECT f.id, f.title, child.id AS existing, child.status AS child_status
    FROM assessment_form f JOIN live_registration r ON r.assignment_id=f.id
    LEFT JOIN assessment_form child ON child.follow_up_for=f.id AND child.follow_up_learner=r.learner_id
    WHERE f.school_id=p_school AND f.class_id=p_class AND f.id=p_source
      AND f.status='active' AND r.learner_id=p_learner
), evidence AS (
    SELECT q.item_id, q.sequence_number, q.standard_id, q.release,
           i.subject, i.grade, i.family_id, i.item_type, c.state, k.kind, a.effective_score AS score_value,
           row_number() OVER (PARTITION BY i.family_id ORDER BY a.submitted_at,a.id) AS family_try
    FROM origin o JOIN graded_question q ON q.assignment_id=o.id
    JOIN assessment_item i ON i.id=q.item_id
    LEFT JOIN catalog_item c ON c.id=i.catalog_id
    LEFT JOIN catalog_alignment k ON k.catalog_id=c.id AND k.primary_alignment
    LEFT JOIN assignment_mark a ON a.assignment_id=q.assignment_id AND a.item_id=q.item_id
         AND a.learner_id=p_learner AND a.attempt_number=1
), totals AS (
    SELECT count(*) AS total, count(score_value) AS answered,
           count(*) FILTER (WHERE score_value=0) AS missed FROM evidence
), misses AS (
    SELECT DISTINCT ON (e.release,e.standard_id,e.grade,e.state) e.*,
           array_agg(e.sequence_number) OVER (
             PARTITION BY e.release,e.standard_id,e.grade,e.state ORDER BY e.sequence_number
             ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS source_numbers
    FROM evidence e,totals t
    WHERE e.score_value=0 AND e.family_try=1 AND t.answered=t.total AND t.total>0
      AND e.release <> 'variant-labels-v1'
      AND (e.state IS NULL OR e.kind='standard')
    ORDER BY e.release,e.standard_id,e.grade,e.state,e.sequence_number
), seen AS (
    SELECT i.id, i.catalog_id, i.family_id
    FROM assessment_registration r JOIN assessment_form_section_item q ON q.assignment_id=r.assignment_id
    JOIN assessment_item i ON q.item_id=i.id
    WHERE r.school_id=p_school AND r.class_id=p_class AND r.learner_id=p_learner
), candidates AS (
    SELECT i.id,i.family_id,i.subject,i.grade,i.item_type,i.stem,i.config,c.state,c.variant,
           coalesce(c.presentation,i.presentation) AS presentation,k.release,k.standard_id,coalesce(c.review_status,k.review_status) AS review
    FROM assessment_item i JOIN competency_def_association k ON k.item_id=i.id AND k.primary_alignment
    LEFT JOIN catalog_item c ON c.id=i.catalog_id
    WHERE i.school_id=p_school AND i.published AND NOT EXISTS(
      SELECT 1 FROM assessment_item newer WHERE newer.school_id=i.school_id AND newer.question_id=i.question_id
        AND newer.question_version>i.question_version AND newer.published) AND k.review_status IN ('approved','demo')
      AND (i.catalog_id IS NULL OR (NOT p_shared AND c.published AND EXISTS
          (SELECT 1 FROM catalog_alignment a WHERE a.catalog_id=c.id AND a.primary_alignment AND a.kind='standard')))
    UNION ALL
    SELECT c.id,c.family_id,'Mathematics',c.grade,c.item_type,c.stem,c.config,c.state,c.variant,
           c.presentation,k.release,k.standard_id,c.review_status
    FROM catalog_item c JOIN catalog_alignment k ON k.catalog_id=c.id AND k.primary_alignment
    WHERE p_shared AND c.published AND k.kind='standard'
), eligible AS (
    SELECT c.*, m.item_id AS source_item, m.sequence_number AS source_number,m.source_numbers,
           EXISTS(SELECT 1 FROM item_learning_component x JOIN item_learning_component y USING (release,component_id)
              WHERE x.item_id=m.item_id AND y.item_id=c.id) AS same_component,
           c.item_type=m.item_type AS same_type, c.family_id=m.family_id AS parallel,
           d.code
    FROM misses m JOIN candidates c ON (c.release,c.standard_id,c.subject,c.grade)=
                                       (m.release,m.standard_id,m.subject,m.grade)
    JOIN competency_definition d ON (d.release,d.id)=(c.release,c.standard_id)
    WHERE (m.state IS NULL OR c.state=m.state)
      AND NOT EXISTS (SELECT 1 FROM seen s WHERE s.id=c.id OR (p_shared AND s.catalog_id=c.id))
      AND (c.family_id=m.family_id OR NOT EXISTS(SELECT 1 FROM seen s WHERE s.family_id=c.family_id))
), distinct_families AS (
    SELECT DISTINCT ON (family_id) * FROM eligible
    ORDER BY family_id, parallel, same_component DESC, same_type DESC,source_number,variant,id
), ranked AS (
    SELECT *, row_number() OVER(PARTITION BY release,standard_id
            ORDER BY parallel, same_component DESC, same_type DESC, family_id,id) AS n
    FROM distinct_families
), chosen AS (
    SELECT * FROM ranked
    WHERE NOT parallel OR n=1
    ORDER BY n, parallel, source_number,id LIMIT 3
), answers AS (
    SELECT jsonb_agg(jsonb_build_object(
        'id',id,'familyId',family_id,'state',state,'grade',grade,'variant',variant,
        'stem',stem,'itemType',item_type,'config',config,'presentation',presentation,
        'sourceItemId',source_item,'sourceNumber',source_number,'sourceNumbers',source_numbers,'standardId',standard_id,
        'standardCode',code,'release',release,'reviewStatus',review,
        'reason',CASE WHEN parallel THEN 'parallel_variant' ELSE 'new_family' END
    ) ORDER BY n,parallel,source_number,id) AS items FROM chosen
)
SELECT jsonb_build_object(
    'sourceAssignmentId',o.id,'sourceTitle',o.title,'learnerId',p_learner,
    'answeredCount',t.answered,'itemCount',t.total,'missedCount',t.missed,
    'existingAssignmentId',o.existing,
    'status',CASE WHEN o.existing IS NOT NULL THEN
                    CASE WHEN o.child_status='active' THEN 'assigned' ELSE 'cancelled' END
                  WHEN t.answered<t.total THEN 'incomplete'
                  WHEN t.missed=0 THEN 'all_correct'
                  WHEN a.items IS NULL THEN 'no_match' ELSE 'ready' END,
    'items',CASE WHEN o.existing IS NULL THEN coalesce(a.items,'[]'::jsonb) ELSE '[]'::jsonb END
) FROM origin o,totals t,answers a
$plan$;
