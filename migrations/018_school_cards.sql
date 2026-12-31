-- Do not broaden access for cards already handed out for one class.
ALTER TABLE learner_card ADD COLUMN school_wide boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX one_school_card ON learner_card(school_id,person_id) WHERE school_wide;
ALTER TABLE credential ADD COLUMN school_card boolean NOT NULL DEFAULT false;
ALTER TABLE organization ADD COLUMN card_expiry date;
ALTER TABLE organization_person_role ADD COLUMN cards_requested boolean NOT NULL DEFAULT false;
