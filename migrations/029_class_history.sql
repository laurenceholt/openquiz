-- Roster identifiers may be used again by the next year's open classes.
ALTER TABLE course_section ADD COLUMN archived_at timestamptz,
 DROP CONSTRAINT course_section_school_id_external_id_key,
 DROP CONSTRAINT course_section_school_id_google_id_key;
CREATE UNIQUE INDEX active_external_section ON course_section(school_id, external_id)
 WHERE archived_at IS NULL;
CREATE UNIQUE INDEX active_google_section ON course_section(school_id, google_id)
 WHERE archived_at IS NULL;

-- Keep the original assignment roster even after a student's withdrawal.
-- An explicit removal from the assignment still suppresses the registration.
CREATE OR REPLACE FUNCTION class_grid(org uuid, section uuid, task uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
WITH roster AS (
 SELECT p.id,p.display_name AS name,NOT (p.active AND m.active) AS withdrawn,r.paused,r.opened_at,r.extra_minutes,r.run_number,r.awaiting_release,r.due_at,
  (SELECT count(*) FROM session_signal s WHERE s.assignment_id=task AND s.learner_id=p.id AND kind='hidden') AS departures,
  (SELECT count(*) FROM session_signal s WHERE s.assignment_id=task AND s.learner_id=p.id AND kind='paste_blocked') AS pastes
 FROM live_registration r JOIN person p ON p.id=r.learner_id
 JOIN organization_person_role m ON m.person_id=p.id AND m.class_id=section AND m.role='student'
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
  'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('learnerId',s.id,'name',s.name,'withdrawn',s.withdrawn,
   'runNumber',s.run_number,'dueAt',coalesce(s.due_at,f.due_at),'departures',s.departures,'blockedPastes',s.pastes,'paused',s.paused,'startedAt',s.opened_at,
   'pointsEarned',CASE WHEN c.graded=t.n THEN c.earned END,
   'extraMinutes',s.extra_minutes,'answers',coalesce(c.answers,'{}')) ORDER BY s.name,s.id)
   FROM roster s LEFT JOIN cells c ON c.learner_id=s.id),'[]'))
FROM assessment_form f CROSS JOIN totals t WHERE f.school_id=org AND f.class_id=section AND f.id=task
$$;
