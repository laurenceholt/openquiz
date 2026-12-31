-- Assignment-specific history. Never revise the shared question or overwrite a submission.
CREATE TABLE question_correction (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 assignment_id uuid NOT NULL, item_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN ('key','credit','omit')),
 rubric jsonb, author uuid NOT NULL REFERENCES credential,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK ((action='key')=(rubric IS NOT NULL)),
 FOREIGN KEY(assignment_id,item_id) REFERENCES assessment_form_section_item
);
CREATE INDEX latest_correction ON question_correction(assignment_id,item_id,id DESC);
CREATE TRIGGER notify_correction AFTER INSERT ON question_correction FOR EACH ROW EXECUTE FUNCTION signal_grid();

CREATE TABLE corrected_score (
 correction_id bigint NOT NULL REFERENCES question_correction,
 response_id uuid NOT NULL REFERENCES assessment_item_response,
 score smallint NOT NULL CHECK(score IN (0,1)),
 PRIMARY KEY(correction_id,response_id)
);

CREATE VIEW assigned_question AS
 SELECT q.*,c.id AS correction_id,c.action,c.rubric,c.changed_at
 FROM assessment_form_section_item q LEFT JOIN LATERAL (
  SELECT * FROM question_correction WHERE assignment_id=q.assignment_id AND item_id=q.item_id
  ORDER BY id DESC LIMIT 1
 ) c ON true;
CREATE VIEW graded_question AS SELECT * FROM assigned_question WHERE action IS DISTINCT FROM 'omit';

-- Earlier responses have a rescore for the current key. Later submissions were
-- scored with it at write time. A teacher's explicit mark always takes precedence.
CREATE OR REPLACE VIEW reviewed_answer AS
 SELECT a.*,coalesce(v.override_value,CASE WHEN q.action='credit' THEN 1::smallint END,
                     s.score,a.score_value) AS effective_score,v.feedback,v.override_value
 FROM assessment_item_response a JOIN graded_question q USING (assignment_id,item_id)
 LEFT JOIN corrected_score s ON s.correction_id=q.correction_id AND s.response_id=a.id
 LEFT JOIN LATERAL (SELECT feedback,override_value FROM response_review WHERE response_id=a.id
                    ORDER BY id DESC LIMIT 1) v ON true;

-- Credit is a mark, never a fabricated submission. Only grade summaries include
-- these rows. Attempt history and evidence of student work use reviewed_answer.
CREATE VIEW assignment_mark AS
 SELECT a.* FROM reviewed_answer a
 UNION ALL
 SELECT NULL::uuid,s.id,r.assignment_id,r.learner_id,q.item_id,NULL::uuid,NULL::jsonb,
        NULL::smallint,1,q.changed_at,1::smallint,NULL::text,NULL::smallint
 FROM graded_question q JOIN assessment_registration r USING (assignment_id)
 JOIN assessment_participant_session s USING (assignment_id,learner_id)
 WHERE q.action='credit' AND NOT EXISTS (
  SELECT FROM assessment_item_response a WHERE a.assignment_id=r.assignment_id
    AND a.learner_id=r.learner_id AND a.item_id=q.item_id
 );

CREATE OR REPLACE VIEW learner_delivery AS
 SELECT r.school_id,r.class_id,r.assignment_id,r.learner_id,r.paused,r.opened_at,r.extra_minutes,
 f.mode,f.time_limit_minutes,f.opens_at,f.closes_at,f.shuffle_items,f.max_attempts,f.score_release,
 f.block_paste AND NOT r.allow_paste AS block_paste,
 least(f.closes_at,r.opened_at+make_interval(mins=>f.time_limit_minutes+r.extra_minutes)) AS deadline,
 f.scores_released OR f.score_release='immediate' OR
 (f.score_release='complete' AND NOT EXISTS(
 SELECT 1 FROM graded_question q WHERE q.assignment_id=f.id AND q.action IS DISTINCT FROM 'credit' AND NOT EXISTS(
 SELECT 1 FROM assessment_item_response a WHERE a.assignment_id=f.id AND a.learner_id=r.learner_id AND a.item_id=q.item_id))) AS can_score
 FROM assessment_registration r JOIN assessment_form f ON f.id=r.assignment_id WHERE f.status='active';

CREATE OR REPLACE FUNCTION class_grid(org uuid, section uuid, task uuid) RETURNS jsonb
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
  'override',a.override_value,'originalCorrect',a.score_value=1,'feedback',a.feedback,'submittedAt',a.submitted_at)) AS answers
 FROM assignment_mark a JOIN roster t ON t.id=a.learner_id
 WHERE a.assignment_id=task AND a.attempt_number=1 GROUP BY a.learner_id
)
SELECT jsonb_build_object('assignmentId',f.id,'title',f.title,'mode',f.mode,'scoresReleased',f.scores_released,
  'itemIds',coalesce((SELECT jsonb_agg(item_id ORDER BY sequence_number) FROM graded_question WHERE assignment_id=f.id),'[]'),
  'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('learnerId',s.id,'name',s.name,
   'departures',s.departures,'blockedPastes',s.pastes,'paused',s.paused,'startedAt',s.opened_at,
   'extraMinutes',s.extra_minutes,'answers',coalesce(c.answers,'{}')) ORDER BY s.name,s.id)
   FROM roster s LEFT JOIN cells c ON c.learner_id=s.id),'[]'))
FROM assessment_form f WHERE f.school_id=org AND f.class_id=section AND f.id=task
$$;

CREATE OR REPLACE FUNCTION practice_plan(p_school uuid, p_class uuid, p_source uuid, p_learner uuid,
                              p_shared boolean)
RETURNS jsonb LANGUAGE sql STABLE AS $plan$
WITH origin AS (
    SELECT f.id, f.title, child.id AS existing, child.status AS child_status
    FROM assessment_form f JOIN assessment_registration r ON r.assignment_id=f.id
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
