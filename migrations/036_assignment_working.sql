-- Snapshot the teacher's selection on this assignment only. Question
-- revisions and bank copies are shared across assignments and stay immutable.
ALTER TABLE assessment_form_section_item
    ADD COLUMN allow_working boolean NOT NULL DEFAULT false;

UPDATE assessment_form_section_item AS q SET allow_working=true
FROM assessment_item i WHERE q.item_id=i.id AND i.item_type <> 'WrittenResponse'
AND i.config @> '{"allowWorking": true}';

-- Student delivery, draft saves and final submissions use one decision.
CREATE FUNCTION assigned_config(task uuid, question uuid, settings jsonb)
RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN q.allow_working THEN settings || '{"allowWorking":true}'::jsonb
                ELSE settings - 'allowWorking' END
    FROM assessment_form_section_item q
    WHERE q.assignment_id=task AND q.item_id=question
$$;
