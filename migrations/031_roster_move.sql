-- Remember an explicit decision to keep this enrollment for the same incoming class set.
ALTER TABLE organization_person_role ADD COLUMN declined_move_for text;
