-- Operator-controlled. A grant cannot change the policy it is subject to.
ALTER TABLE organization ADD COLUMN agent_ids_only boolean NOT NULL DEFAULT false;
