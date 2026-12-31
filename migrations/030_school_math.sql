-- The public reference catalog is shared. The selection belongs to one school.
CREATE TABLE school_math_framework (
 school_id uuid PRIMARY KEY REFERENCES organization(id),
 state text NOT NULL,
 release text NOT NULL,
 framework_id uuid NOT NULL,
 source text NOT NULL,
 FOREIGN KEY(release,framework_id) REFERENCES competency_framework
);
