-- Preserve the existing credential-bound API audit and augment it with small,
-- explicitly typed UI events. No submitted values, student names or raw URLs.
ALTER TABLE audit_event
  ADD COLUMN event_id uuid,
  ADD COLUMN client_at timestamptz,
  ADD COLUMN assignment_id uuid,
  ADD COLUMN item_id uuid,
  ADD COLUMN signal_kind text CHECK (signal_kind IN ('hidden','returned','paste_blocked','fullscreen_exit')),
  ADD CONSTRAINT browser_event_pair CHECK ((client_at IS NULL) = (event_id IS NULL));
CREATE UNIQUE INDEX audit_once_per_client_event ON audit_event(credential_id,event_id) WHERE event_id IS NOT NULL;
CREATE INDEX audit_school_recent ON audit_event(school_id,id DESC);
