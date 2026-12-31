-- A staff account may teach only through an explicit class membership.
ALTER TABLE person ADD COLUMN class_role text GENERATED ALWAYS AS
    (CASE WHEN role='admin' THEN 'teacher' ELSE role END) STORED,
    ADD UNIQUE (school_id,id,class_role);
ALTER TABLE organization_person_role
    DROP CONSTRAINT organization_person_role_school_id_person_id_role_fkey,
    ADD FOREIGN KEY (school_id,person_id,role) REFERENCES person(school_id,id,class_role);

-- Preserve the role originally granted, even if staff later change roles.
ALTER TABLE credential ADD COLUMN delegated_role text
    CHECK (delegated_role IS NULL OR (delegated_role IN ('teacher','admin') AND agent_name IS NOT NULL));
UPDATE credential c SET delegated_role=p.role FROM person p
    WHERE c.person_id=p.id AND c.agent_name IS NOT NULL AND p.role IN ('admin','teacher');
