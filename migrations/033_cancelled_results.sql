-- A cancellation changes access, not the record of a student's work.
-- Both views use the same personal close time, timer and hand-in rules.
CREATE VIEW assignment_run AS
 SELECT r.school_id,r.class_id,r.assignment_id,r.learner_id,r.paused,r.opened_at,r.extra_minutes,
        f.mode,f.time_limit_minutes,f.opens_at,coalesce(r.closes_at,f.closes_at) AS closes_at,
        f.shuffle_items,f.max_attempts,f.score_release,f.block_paste AND NOT r.allow_paste AS block_paste,
        timing.deadline,r.run_number,coalesce(r.due_at,f.due_at) AS due_at,
        coalesce(r.handed_in_at,CASE WHEN timing.deadline<=statement_timestamp() THEN timing.deadline END) AS ended_at,
        r.handed_in_at,r.awaiting_release,f.scores_released,f.status
 FROM live_registration r JOIN assessment_form f ON f.id=r.assignment_id
 CROSS JOIN LATERAL (SELECT least(coalesce(r.closes_at,f.closes_at),
   r.opened_at+make_interval(mins=>f.time_limit_minutes+r.extra_minutes)) AS deadline) timing;

-- Student delivery and solution release still see active assignments only.
CREATE OR REPLACE VIEW learner_delivery AS
 SELECT r.school_id,r.class_id,r.assignment_id,r.learner_id,r.paused,r.opened_at,r.extra_minutes,
 r.mode,r.time_limit_minutes,r.opens_at,r.closes_at,r.shuffle_items,r.max_attempts,r.score_release,
 r.block_paste,r.deadline,
 NOT EXISTS(SELECT FROM reviewed_answer w WHERE w.assignment_id=r.assignment_id AND w.learner_id=r.learner_id AND w.waiting)
 AND (r.ended_at IS NOT NULL OR NOT EXISTS(
   SELECT FROM graded_question q WHERE q.assignment_id=r.assignment_id AND q.written
     AND q.action IS DISTINCT FROM 'credit' AND NOT EXISTS(
       SELECT FROM current_response w WHERE w.assignment_id=r.assignment_id AND w.item_id=q.item_id
         AND w.learner_id=r.learner_id)))
 AND ((r.scores_released AND NOT r.awaiting_release) OR r.score_release='immediate' OR
   (r.score_release='complete' AND (r.ended_at IS NOT NULL OR NOT EXISTS(
     SELECT FROM graded_question q WHERE q.assignment_id=r.assignment_id AND q.action IS DISTINCT FROM 'credit'
       AND NOT EXISTS(SELECT FROM current_response a WHERE a.assignment_id=r.assignment_id
         AND a.learner_id=r.learner_id AND a.item_id=q.item_id))))) AS can_score,
 r.run_number,r.due_at,r.ended_at,r.handed_in_at
 FROM assignment_run r WHERE r.status='active';

-- The teacher's roster includes ended runs even while the quiz is cancelled.
CREATE OR REPLACE FUNCTION class_grid(org uuid, section uuid, task uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
WITH roster AS (
 SELECT p.id,p.display_name AS name,NOT (p.active AND m.active) AS withdrawn,r.paused,r.opened_at,r.extra_minutes,r.run_number,r.awaiting_release,r.due_at,r.ended_at,
  (SELECT count(*) FROM session_signal s WHERE s.assignment_id=task AND s.learner_id=p.id AND kind='hidden') AS departures,
  (SELECT count(*) FROM session_signal s WHERE s.assignment_id=task AND s.learner_id=p.id AND kind='paste_blocked') AS pastes
 FROM assignment_run r JOIN person p ON p.id=r.learner_id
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
   'runNumber',s.run_number,'dueAt',s.due_at,'departures',s.departures,'blockedPastes',s.pastes,'paused',s.paused,'startedAt',s.opened_at,
   'pointsEarned',s.score,
   'extraMinutes',s.extra_minutes,'answers',coalesce(s.answers,'{}')) ORDER BY s.name,s.id)
   FROM results s),'[]'))
FROM assessment_form f CROSS JOIN totals t WHERE f.school_id=org AND f.class_id=section AND f.id=task
$$;
