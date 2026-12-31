-- A follow-up is an ordinary assignment. Pin its source to a registration in
-- the same class. Retain the link after cancellation so retries never reassign it.
ALTER TABLE assessment_form
    ADD COLUMN follow_up_for uuid,
    ADD COLUMN follow_up_learner uuid,
    ADD CONSTRAINT follow_up_pair CHECK ((follow_up_for IS NULL) = (follow_up_learner IS NULL)),
    ADD CONSTRAINT follow_up_source FOREIGN KEY(school_id,class_id,follow_up_for)
        REFERENCES assessment_form(school_id,class_id,id),
    ADD CONSTRAINT follow_up_registration FOREIGN KEY(follow_up_for,follow_up_learner)
        REFERENCES assessment_registration(assignment_id,learner_id),
    ADD CONSTRAINT follow_up_once UNIQUE(follow_up_for,follow_up_learner);

-- Shared by the standalone server and the hosted classroom. Only the demo
-- enables its installation-wide catalog. School installs use school-owned IDs.
-- The caller checks live teacher, class and learner access in the same transaction.
CREATE FUNCTION practice_plan(p_school uuid, p_class uuid, p_source uuid, p_learner uuid,
                              p_shared boolean)
RETURNS jsonb LANGUAGE sql STABLE AS $plan$
WITH origin AS (
    SELECT f.id, f.title, child.id AS existing, child.status AS child_status
    FROM assessment_form f JOIN assessment_registration r ON r.assignment_id=f.id
    LEFT JOIN assessment_form child ON child.follow_up_for=f.id AND child.follow_up_learner=r.learner_id
    WHERE f.school_id=p_school AND f.class_id=p_class AND f.id=p_source
      AND f.status='active' AND r.learner_id=p_learner
), evidence AS (
    SELECT q.item_id, q.sequence_number, q.standard_id, q.release,
           i.subject, i.grade, i.family_id, i.item_type, c.state, k.kind, a.score_value,
           row_number() OVER (PARTITION BY i.family_id ORDER BY a.submitted_at,a.id) AS family_try
    FROM origin o JOIN assessment_form_section_item q ON q.assignment_id=o.id
    JOIN assessment_item i ON i.id=q.item_id
    LEFT JOIN catalog_item c ON c.id=i.catalog_id
    LEFT JOIN catalog_alignment k ON k.catalog_id=c.id AND k.primary_alignment
    LEFT JOIN assessment_item_response a ON a.assignment_id=q.assignment_id AND a.item_id=q.item_id
         AND a.learner_id=p_learner AND a.attempt_number=1
), totals AS (
    SELECT count(*) AS total, count(score_value) AS answered,
           count(*) FILTER (WHERE score_value=0) AS missed FROM evidence
), misses AS (
    SELECT DISTINCT ON (e.release,e.standard_id,e.grade,e.state) e.*,
           array_agg(e.sequence_number) OVER (
             PARTITION BY e.release,e.standard_id,e.grade,e.state ORDER BY e.sequence_number
             ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS source_numbers
    FROM evidence e,totals t
    WHERE e.score_value=0 AND e.family_try=1 AND t.answered=t.total AND t.total>0
      AND e.release <> 'variant-labels-v1'
      AND (e.state IS NULL OR e.kind='standard')
    ORDER BY e.release,e.standard_id,e.grade,e.state,e.sequence_number
), seen AS (
    SELECT i.id, i.catalog_id, i.family_id
    FROM assessment_registration r JOIN assessment_form_section_item q ON q.assignment_id=r.assignment_id
    JOIN assessment_item i ON q.item_id=i.id
    WHERE r.school_id=p_school AND r.class_id=p_class AND r.learner_id=p_learner
), candidates AS (
    SELECT i.id,i.family_id,i.subject,i.grade,i.item_type,i.stem,i.config,c.state,c.variant,
           c.presentation,k.release,k.standard_id,coalesce(c.review_status,k.review_status) AS review
    FROM assessment_item i JOIN competency_def_association k ON k.item_id=i.id AND k.primary_alignment
    LEFT JOIN catalog_item c ON c.id=i.catalog_id
    WHERE i.school_id=p_school AND i.published AND k.review_status IN ('approved','demo')
      AND (i.catalog_id IS NULL OR (NOT p_shared AND c.published AND EXISTS
          (SELECT 1 FROM catalog_alignment a WHERE a.catalog_id=c.id AND a.primary_alignment AND a.kind='standard')))
    UNION ALL
    SELECT c.id,c.family_id,'Mathematics',c.grade,c.item_type,c.stem,c.config,c.state,c.variant,
           c.presentation,k.release,k.standard_id,c.review_status
    FROM catalog_item c JOIN catalog_alignment k ON k.catalog_id=c.id AND k.primary_alignment
    WHERE p_shared AND c.published AND k.kind='standard'
), eligible AS (
    SELECT c.*, m.item_id AS source_item, m.sequence_number AS source_number,m.source_numbers,
           c.item_type=m.item_type AS same_type, c.family_id=m.family_id AS parallel,
           d.code
    FROM misses m JOIN candidates c ON (c.release,c.standard_id,c.subject,c.grade)=
                                       (m.release,m.standard_id,m.subject,m.grade)
    JOIN competency_definition d ON (d.release,d.id)=(c.release,c.standard_id)
    WHERE (m.state IS NULL OR c.state=m.state)
      AND NOT EXISTS (SELECT 1 FROM seen s WHERE s.id=c.id OR (p_shared AND s.catalog_id=c.id))
      AND (c.family_id=m.family_id OR NOT EXISTS(SELECT 1 FROM seen s WHERE s.family_id=c.family_id))
), distinct_families AS (
    SELECT DISTINCT ON (family_id) * FROM eligible
    ORDER BY family_id, parallel, same_type DESC,source_number,variant,id
), ranked AS (
    SELECT *, row_number() OVER(PARTITION BY release,standard_id
            ORDER BY parallel, same_type DESC, family_id,id) AS n
    FROM distinct_families
), chosen AS (
    SELECT * FROM ranked
    WHERE NOT parallel OR n=1
    ORDER BY n, parallel, source_number,id LIMIT 3
), answers AS (
    SELECT jsonb_agg(jsonb_build_object(
        'id',id,'familyId',family_id,'state',state,'grade',grade,'variant',variant,
        'stem',stem,'itemType',item_type,'config',config,'presentation',presentation,
        'sourceItemId',source_item,'sourceNumber',source_number,'sourceNumbers',source_numbers,'standardId',standard_id,
        'standardCode',code,'release',release,'reviewStatus',review,
        'reason',CASE WHEN parallel THEN 'parallel_variant' ELSE 'new_family' END
    ) ORDER BY n,parallel,source_number,id) AS items FROM chosen
)
SELECT jsonb_build_object(
    'sourceAssignmentId',o.id,'sourceTitle',o.title,'learnerId',p_learner,
    'answeredCount',t.answered,'itemCount',t.total,'missedCount',t.missed,
    'existingAssignmentId',o.existing,
    'status',CASE WHEN o.existing IS NOT NULL THEN
                    CASE WHEN o.child_status='active' THEN 'assigned' ELSE 'cancelled' END
                  WHEN t.answered<t.total THEN 'incomplete'
                  WHEN t.missed=0 THEN 'all_correct'
                  WHEN a.items IS NULL THEN 'no_match' ELSE 'ready' END,
    'items',CASE WHEN o.existing IS NULL THEN coalesce(a.items,'[]'::jsonb) ELSE '[]'::jsonb END
) FROM origin o,totals t,answers a
$plan$;

-- Serialize competing follow-ups for a learner and re-read the plan after
-- waiting. A cancelled source or a mismatched registration cannot be used.
CREATE FUNCTION lock_practice_source(p_school uuid, p_class uuid, p_source uuid, p_learner uuid)
RETURNS uuid LANGUAGE plpgsql AS $body$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_learner::text, 90472));
    RETURN (SELECT r.learner_id FROM assessment_registration r
        JOIN assessment_form f ON f.id=r.assignment_id
        WHERE r.school_id=p_school AND r.class_id=p_class AND r.assignment_id=p_source
          AND r.learner_id=p_learner AND f.status='active' FOR SHARE OF f FOR UPDATE OF r);
END
$body$;
