ALTER TABLE assessment_form ADD COLUMN answer_release text;
UPDATE assessment_form SET answer_release=CASE mode WHEN 'assessment' THEN 'closed' ELSE 'question' END;
ALTER TABLE assessment_form ALTER COLUMN answer_release SET NOT NULL,
 ALTER COLUMN answer_release SET DEFAULT 'question',
 ADD CHECK (answer_release IN ('question','complete','closed','never') AND
            (mode='practice' OR answer_release <> 'question'));

-- The teacher's marking rubric for written work must never become an answer.
CREATE VIEW assignment_solution AS
 SELECT q.assignment_id,q.item_id,jsonb_strip_nulls(jsonb_build_object(
 'answer',CASE WHEN NOT q.written AND q.action IS DISTINCT FROM 'credit'
               THEN CASE WHEN i.config->>'input'='text' THEN coalesce(q.rubric,i.rubric)->0 ELSE coalesce(q.rubric,i.rubric) END END,
 'explanation',CASE WHEN q.action IS NULL THEN i.authoring->>'explanation' END)) AS solution
 FROM graded_question q JOIN assessment_item i ON q.item_id=i.id;

-- Evaluate each student's current run and each recipient's own deadline.
-- A missing deadline (including an unstarted timer) keeps the class open.
CREATE VIEW released_solution AS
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
   WHEN 'complete' THEN NOT EXISTS (
     SELECT FROM graded_question g WHERE g.assignment_id=d.assignment_id AND g.action IS DISTINCT FROM 'credit'
      AND NOT EXISTS (SELECT FROM current_response a WHERE a.assignment_id=d.assignment_id
          AND a.learner_id=d.learner_id AND a.item_id=g.item_id))
   WHEN 'closed' THEN (f.mode='assessment' AND f.scores_released AND NOT EXISTS (
       SELECT FROM live_registration r WHERE r.assignment_id=f.id AND r.awaiting_release))
     OR NOT EXISTS (SELECT FROM learner_delivery other WHERE other.assignment_id=d.assignment_id
       AND (other.deadline IS NULL OR other.deadline>statement_timestamp()))
   ELSE false END;
