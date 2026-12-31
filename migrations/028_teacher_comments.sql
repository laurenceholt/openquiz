-- One editable note per quiz run and question, or 'quiz' for the entire run.
CREATE TABLE teacher_comment (
 assignment_id uuid NOT NULL,
 learner_id uuid NOT NULL,
 run_number integer NOT NULL CHECK (run_number>0),
 target text NOT NULL CHECK (target='quiz' OR target::text ~ '^[0-9a-f-]{36}$'),
 teacher_id uuid NOT NULL REFERENCES person(id),
 body text NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (assignment_id,learner_id,run_number,target),
 FOREIGN KEY (assignment_id,learner_id) REFERENCES assessment_registration ON DELETE CASCADE
);
