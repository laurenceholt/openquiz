-- Requests never contain credentials or trigger a password change.
ALTER TABLE organization ADD COLUMN staff_invitations_requested boolean NOT NULL DEFAULT false;
