-- A submitted response may be awaiting human grading. Keep the original
-- automatic mark null in that case. Manual scores live in the review history.
ALTER TABLE assessment_item DROP CONSTRAINT assessment_item_item_type_check,
 ADD CHECK (item_type IN ('MultipleChoice','MultipleResponse','ShortAnswer','Matching','WrittenResponse'));
ALTER TABLE assessment_item_response ALTER COLUMN score_value DROP NOT NULL;
ALTER TABLE response_review ADD COLUMN points numeric CHECK(points IS NULL OR (points>=0 AND override_value IS NULL)),
 ADD COLUMN released_at timestamptz;
CREATE OR REPLACE VIEW graded_question AS
 SELECT q.*,i.item_type='WrittenResponse' AS written,
 CASE WHEN i.item_type='WrittenResponse' THEN (i.config->>'maxPoints')::int ELSE 1 END AS max_points
 FROM assigned_question q JOIN assessment_item i ON i.id=q.item_id WHERE q.action IS DISTINCT FROM 'omit';

CREATE OR REPLACE VIEW reviewed_answer AS
 SELECT a.*,(mark.points=q.max_points)::int::smallint AS effective_score,v.feedback,v.override_value,
 mark.points::float8 AS points,q.max_points,q.written,v.id AS review_id,
 (q.written AND (mark.points IS NULL OR (v.points IS NOT NULL AND v.released_at IS NULL))) AS waiting
 FROM assessment_item_response a JOIN graded_question q USING (assignment_id,item_id)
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
 FROM graded_question q JOIN assessment_registration r USING (assignment_id)
 JOIN assessment_participant_session s USING (assignment_id,learner_id)
 WHERE q.action='credit' AND NOT EXISTS (
  SELECT FROM assessment_item_response a WHERE a.assignment_id=r.assignment_id
    AND a.learner_id=r.learner_id AND a.item_id=q.item_id
 );

-- A newly submitted or revised mark needs a fresh release, including when
-- the teacher already released grades to other students.
CREATE OR REPLACE VIEW learner_delivery AS
 SELECT r.school_id,r.class_id,r.assignment_id,r.learner_id,r.paused,r.opened_at,r.extra_minutes,
 f.mode,f.time_limit_minutes,f.opens_at,f.closes_at,f.shuffle_items,f.max_attempts,f.score_release,
 f.block_paste AND NOT r.allow_paste AS block_paste,
 least(f.closes_at,r.opened_at+make_interval(mins=>f.time_limit_minutes+r.extra_minutes)) AS deadline,
 NOT EXISTS(SELECT FROM reviewed_answer w WHERE w.assignment_id=f.id AND w.learner_id=r.learner_id AND w.waiting)
 AND NOT EXISTS(SELECT FROM graded_question q WHERE q.assignment_id=f.id AND q.written
   AND q.action IS DISTINCT FROM 'credit' AND NOT EXISTS(
    SELECT FROM assessment_item_response w WHERE w.assignment_id=f.id AND w.item_id=q.item_id
      AND w.learner_id=r.learner_id))
 AND (f.scores_released OR f.score_release='immediate' OR
 (f.score_release='complete' AND NOT EXISTS(
 SELECT 1 FROM graded_question q WHERE q.assignment_id=f.id AND q.action IS DISTINCT FROM 'credit' AND NOT EXISTS(
 SELECT 1 FROM assessment_item_response a WHERE a.assignment_id=f.id AND a.learner_id=r.learner_id AND a.item_id=q.item_id)))) AS can_score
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
  'scoresReleased',f.scores_released AND NOT EXISTS(SELECT FROM cells WHERE waiting),
  'itemIds',t.ids,'pointsPossible',t.possible,
  'averagePercent',(SELECT avg(100.0*earned/nullif(t.possible,0)) FROM cells WHERE graded=t.n),
  'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('learnerId',s.id,'name',s.name,
   'departures',s.departures,'blockedPastes',s.pastes,'paused',s.paused,'startedAt',s.opened_at,
   'pointsEarned',CASE WHEN c.graded=t.n THEN c.earned END,
   'extraMinutes',s.extra_minutes,'answers',coalesce(c.answers,'{}')) ORDER BY s.name,s.id)
   FROM roster s LEFT JOIN cells c ON c.learner_id=s.id),'[]'))
FROM assessment_form f CROSS JOIN totals t WHERE f.school_id=org AND f.class_id=section AND f.id=task
$$;
