-- School-local defaults follow the student across classes. Keep them out of
-- directory queries and snapshot the applicable values onto new registrations.
CREATE TABLE student_accommodation (
 school_id uuid NOT NULL, learner_id uuid NOT NULL,
 role text NOT NULL DEFAULT 'student' CHECK(role='student'),
 extra_minutes int NOT NULL CHECK(extra_minutes BETWEEN 0 AND 1440),
 extra_percent int NOT NULL CHECK(extra_percent BETWEEN 0 AND 144000),
 allow_paste boolean NOT NULL,
 CHECK(extra_minutes=0 OR extra_percent=0),
 PRIMARY KEY (school_id,learner_id),
 FOREIGN KEY(school_id,learner_id,role) REFERENCES person(school_id,id,role)
);
