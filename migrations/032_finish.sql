-- A student finish belongs to the current run. A deadline is evaluated at
-- read time so extra time or a new close date can reopen timed-out work.
ALTER TABLE assessment_registration ADD COLUMN handed_in_at timestamptz;
CREATE OR REPLACE VIEW live_registration AS SELECT * FROM assessment_registration WHERE NOT removed;

-- No synthetic answers. A missing written response is worth zero only once
-- the run ends. Real written responses still require marking and release.
CREATE OR REPLACE VIEW learner_delivery AS
 SELECT r.school_id,r.class_id,r.assignment_id,r.learner_id,r.paused,r.opened_at,r.extra_minutes,
 f.mode,f.time_limit_minutes,f.opens_at,coalesce(r.closes_at,f.closes_at) AS closes_at,f.shuffle_items,f.max_attempts,f.score_release,
 f.block_paste AND NOT r.allow_paste AS block_paste, timing.deadline,
 NOT EXISTS(SELECT FROM reviewed_answer w WHERE w.assignment_id=f.id AND w.learner_id=r.learner_id AND w.waiting)
 AND (end_time.ended_at IS NOT NULL OR NOT EXISTS(
   SELECT FROM graded_question q WHERE q.assignment_id=f.id AND q.written
     AND q.action IS DISTINCT FROM 'credit' AND NOT EXISTS(
       SELECT FROM current_response w WHERE w.assignment_id=f.id AND w.item_id=q.item_id
         AND w.learner_id=r.learner_id)))
 AND ((f.scores_released AND NOT r.awaiting_release) OR f.score_release='immediate' OR
   (f.score_release='complete' AND (end_time.ended_at IS NOT NULL OR NOT EXISTS(
     SELECT FROM graded_question q WHERE q.assignment_id=f.id AND q.action IS DISTINCT FROM 'credit'
       AND NOT EXISTS(SELECT FROM current_response a WHERE a.assignment_id=f.id
         AND a.learner_id=r.learner_id AND a.item_id=q.item_id))))) AS can_score,
 r.run_number,coalesce(r.due_at,f.due_at) AS due_at,end_time.ended_at,r.handed_in_at
 FROM live_registration r JOIN assessment_form f ON f.id=r.assignment_id
 CROSS JOIN LATERAL (SELECT least(coalesce(r.closes_at,f.closes_at),
   r.opened_at+make_interval(mins=>f.time_limit_minutes+r.extra_minutes)) AS deadline) timing
 CROSS JOIN LATERAL (SELECT coalesce(r.handed_in_at,
   CASE WHEN timing.deadline<=statement_timestamp() THEN timing.deadline END) AS ended_at) end_time
 WHERE f.status='active';

CREATE OR REPLACE FUNCTION delivery_blocked(d learner_delivery) RETURNS text LANGUAGE sql VOLATILE AS $$
 SELECT CASE WHEN d.handed_in_at IS NOT NULL THEN 'You already handed in this assignment.'
   WHEN d.paused THEN 'Your teacher has paused this assignment.'
   WHEN d.opens_at>clock_timestamp() THEN 'This assignment has not opened yet.'
   WHEN d.deadline<=clock_timestamp() THEN 'The time for this assignment has ended.'
   WHEN d.time_limit_minutes IS NOT NULL AND d.opened_at IS NULL THEN 'Start the timer first.' END
$$;

CREATE OR REPLACE FUNCTION class_grid(org uuid, section uuid, task uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
WITH roster AS (
 SELECT p.id,p.display_name AS name,NOT (p.active AND m.active) AS withdrawn,r.paused,r.opened_at,r.extra_minutes,r.run_number,r.awaiting_release,r.due_at,d.ended_at,
  (SELECT count(*) FROM session_signal s WHERE s.assignment_id=task AND s.learner_id=p.id AND kind='hidden') AS departures,
  (SELECT count(*) FROM session_signal s WHERE s.assignment_id=task AND s.learner_id=p.id AND kind='paste_blocked') AS pastes
 FROM live_registration r JOIN person p ON p.id=r.learner_id
 LEFT JOIN learner_delivery d USING (assignment_id,learner_id)
 JOIN organization_person_role m ON m.person_id=p.id AND m.class_id=section AND m.role='student'
 WHERE r.school_id=org AND r.class_id=section AND r.assignment_id=task
), totals AS (
 SELECT coalesce(jsonb_agg(item_id ORDER BY sequence_number),'[]') AS ids,
        count(*) AS n,coalesce(sum(max_points),0) AS possible
 FROM graded_question WHERE assignment_id=task
), cells AS (
 SELECT a.learner_id, count(*) AS answered,count(a.points) AS graded, sum(a.points) AS earned,
 bool_or(a.waiting) AS waiting,
 jsonb_object_agg(a.item_id,jsonb_build_object(
  'responseId',a.id,'answer',a.raw_answer,'correct',a.effective_score=1,
  'points',a.points,'maxPoints',a.max_points,'waitingForTeacher',a.waiting,
  'override',a.override_value,'originalCorrect',a.score_value=1,'feedback',a.feedback,'submittedAt',a.submitted_at)) AS answers
 FROM assignment_mark a JOIN roster t ON t.id=a.learner_id
 WHERE a.assignment_id=task AND a.attempt_number=1 GROUP BY a.learner_id
), results AS (
 SELECT s.*,c.answers,
   CASE WHEN t.n>0 AND (c.graded=t.n OR
     (s.ended_at IS NOT NULL AND coalesce(c.answered,0)=coalesce(c.graded,0)))
     THEN coalesce(c.earned,0) END AS score
 FROM roster s CROSS JOIN totals t LEFT JOIN cells c ON c.learner_id=s.id
)
SELECT jsonb_build_object('assignmentId',f.id,'title',f.title,'mode',f.mode,
  'scoresReleased',f.scores_released AND NOT EXISTS(SELECT FROM roster WHERE awaiting_release) AND NOT EXISTS(SELECT FROM cells WHERE waiting),
  'itemIds',t.ids,'pointsPossible',t.possible,
  'averagePercent',(SELECT avg(100.0*score/nullif(t.possible,0)) FROM results),
  'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('learnerId',s.id,'name',s.name,'withdrawn',s.withdrawn,
   'runNumber',s.run_number,'dueAt',coalesce(s.due_at,f.due_at),'departures',s.departures,'blockedPastes',s.pastes,'paused',s.paused,'startedAt',s.opened_at,
   'pointsEarned',s.score,
   'extraMinutes',s.extra_minutes,'answers',coalesce(s.answers,'{}')) ORDER BY s.name,s.id)
   FROM results s),'[]'))
FROM assessment_form f CROSS JOIN totals t WHERE f.school_id=org AND f.class_id=section AND f.id=task
$$;

-- Only attempted questions can have solutions. Preserve class-wide holds.
CREATE OR REPLACE VIEW released_solution AS
 SELECT k.*,d.learner_id FROM assignment_solution k
 JOIN learner_delivery d USING (assignment_id)
 JOIN assessment_form f ON f.id=k.assignment_id
 JOIN LATERAL (
   SELECT count(*) AS attempts,bool_or(a.effective_score=1) AS right_answer
   FROM reviewed_answer a WHERE a.assignment_id=d.assignment_id AND a.learner_id=d.learner_id
     AND a.item_id=k.item_id
 ) marks ON marks.attempts>0
 WHERE k.solution<>'{}' AND CASE f.answer_release
   WHEN 'question' THEN marks.right_answer OR marks.attempts>=d.max_attempts
      OR EXISTS(SELECT FROM graded_question g WHERE g.assignment_id=k.assignment_id AND g.item_id=k.item_id AND g.written)
   WHEN 'complete' THEN d.ended_at IS NOT NULL OR NOT EXISTS (
     SELECT FROM graded_question g WHERE g.assignment_id=d.assignment_id AND g.action IS DISTINCT FROM 'credit'
      AND NOT EXISTS (SELECT FROM current_response a WHERE a.assignment_id=d.assignment_id
          AND a.learner_id=d.learner_id AND a.item_id=g.item_id))
   WHEN 'closed' THEN (f.mode='assessment' AND f.scores_released AND NOT EXISTS (
       SELECT FROM live_registration r WHERE r.assignment_id=f.id AND r.awaiting_release))
     OR NOT EXISTS (SELECT FROM learner_delivery other WHERE other.assignment_id=d.assignment_id
       AND (other.deadline IS NULL OR other.deadline>statement_timestamp()))
   ELSE false END;
