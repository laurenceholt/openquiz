-- Freeze only the deadline comparison. Hand-ins and marks remain live data.
ALTER TABLE assessment_form ADD COLUMN deadline_as_of timestamptz;
COMMENT ON COLUMN assessment_form.deadline_as_of IS
  'Time at which to evaluate deadlines while cancelled. For legacy quizzes this is the upgrade instant, not a historical cancellation date.';

-- Older cancellations have no timestamp. Preserve exactly the outcomes
-- visible at upgrade, including all deadlines that have already passed.
UPDATE assessment_form SET deadline_as_of = statement_timestamp() WHERE status='cancelled';

CREATE FUNCTION set_deadline_as_of() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='active' THEN
    NEW.deadline_as_of := NULL;
  ELSIF TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    NEW.deadline_as_of := statement_timestamp();
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER assessment_deadline_as_of BEFORE INSERT OR UPDATE OF status ON assessment_form
 FOR EACH ROW EXECUTE FUNCTION set_deadline_as_of();

CREATE OR REPLACE VIEW assignment_run AS
 SELECT r.school_id,r.class_id,r.assignment_id,r.learner_id,r.paused,r.opened_at,r.extra_minutes,
        f.mode,f.time_limit_minutes,f.opens_at,coalesce(r.closes_at,f.closes_at) AS closes_at,
        f.shuffle_items,f.max_attempts,f.score_release,f.block_paste AND NOT r.allow_paste AS block_paste,
        timing.deadline,r.run_number,coalesce(r.due_at,f.due_at) AS due_at,
        coalesce(r.handed_in_at, CASE
          WHEN timing.deadline <= coalesce(f.deadline_as_of, statement_timestamp())
          THEN timing.deadline END) AS ended_at,
        r.handed_in_at,r.awaiting_release,f.scores_released,f.status
 FROM live_registration r JOIN assessment_form f ON f.id=r.assignment_id
 CROSS JOIN LATERAL (SELECT least(coalesce(r.closes_at,f.closes_at),
   r.opened_at+make_interval(mins=>f.time_limit_minutes+r.extra_minutes)) AS deadline) timing;
