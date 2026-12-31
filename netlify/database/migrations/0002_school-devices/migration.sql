-- Keep the shared schema migration recorded for the Python API as well.
CREATE TABLE oq_migrations (
  name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz DEFAULT now()
);
INSERT INTO oq_migrations(name,checksum) VALUES
    ('001_core.sql', '34120ba5d26fdb9e7543768f766fcf7f81b660ae98a829e2bd65b64e11f7c1d6');

-- Public example graph from examples/standards.json, shared across demo schools.
INSERT INTO competency_framework VALUES
    ('v1.18.0', 'c0f7b38d-fa1f-53aa-9ea2-ef16bf6e24ea', 'Mathematics', 'Multi-State', 'Common Core State Standards for Math'),
    ('v1.18.0', '041f20c4-3272-522f-b982-2136ba1ed596', 'Mathematics', 'New York', 'New York State Next Generation Mathematics Learning Standards');
INSERT INTO competency_definition VALUES
    ('v1.18.0', '0ba241e7-36d0-59db-be96-4f58c06685fc', 'c0f7b38d-fa1f-53aa-9ea2-ef16bf6e24ea', '6.RP.A.2', 'Describe the unit rate associated with a ratio and use rate language.', 'Knowledge Graph is provided by Learning Commons under the CC BY-4.0 license. Common Core Mathematics standards provided by Common Good Learning Tools available at https://corestandards.org/wp-content/uploads/2023/09/Math_Standards1.pdf.', 'https://creativecommons.org/licenses/by/4.0/'),
    ('v1.18.0', 'e517ebad-b8d2-5567-a116-93d160d583fd', '041f20c4-3272-522f-b982-2136ba1ed596', 'NY-6.RP.2', 'Explain what a unit rate means for a ratio and use it in context.', 'Knowledge Graph is provided by Learning Commons under the CC BY-4.0 license. New York Mathematics standards provided by New York State Education Department available at http://www.nysed.gov/common/nysed/files/programs/curriculum-instruction/nys-next-generation-mathematics-p-12-standards.pdf.', 'https://creativecommons.org/licenses/by/4.0/'),
    ('v1.18.0', 'dd4df76e-e13f-567e-9d63-bb3106686876', 'c0f7b38d-fa1f-53aa-9ea2-ef16bf6e24ea', '6.RP.A.1', 'Describe relationships between quantities using ratios.', 'Knowledge Graph is provided by Learning Commons under the CC BY-4.0 license. Common Core Mathematics standards provided by Common Good Learning Tools available at https://corestandards.org/wp-content/uploads/2023/09/Math_Standards1.pdf.', 'https://creativecommons.org/licenses/by/4.0/'),
    ('v1.18.0', 'ce32628a-fad8-58e6-b0c1-2d52be7f8b6c', 'c0f7b38d-fa1f-53aa-9ea2-ef16bf6e24ea', '5.NF.B.7', 'Divide unit fractions by whole numbers and whole numbers by unit fractions.', 'Knowledge Graph is provided by Learning Commons under the CC BY-4.0 license. Common Core Mathematics standards provided by Common Good Learning Tools available at https://corestandards.org/wp-content/uploads/2023/09/Math_Standards1.pdf.', 'https://creativecommons.org/licenses/by/4.0/'),
    ('v1.18.0', 'dee15279-a6ee-5f57-8daa-bef58bdc2a51', 'c0f7b38d-fa1f-53aa-9ea2-ef16bf6e24ea', '4.OA.A.2', 'Use multiplication and division to solve multiplicative comparison problems.', 'Knowledge Graph is provided by Learning Commons under the CC BY-4.0 license. Common Core Mathematics standards provided by Common Good Learning Tools available at https://corestandards.org/wp-content/uploads/2023/09/Math_Standards1.pdf.', 'https://creativecommons.org/licenses/by/4.0/'),
    ('v1.18.0', '4718652f-0ac6-56f9-98a6-6a1e68718240', 'c0f7b38d-fa1f-53aa-9ea2-ef16bf6e24ea', '5.NF.B.3', 'Use a fraction to represent the result of dividing two whole numbers.', 'Knowledge Graph is provided by Learning Commons under the CC BY-4.0 license. Common Core Mathematics standards provided by Common Good Learning Tools available at https://corestandards.org/wp-content/uploads/2023/09/Math_Standards1.pdf.', 'https://creativecommons.org/licenses/by/4.0/');
INSERT INTO standard_link VALUES
    ('v1.18.0', 'e517ebad-b8d2-5567-a116-93d160d583fd', '0ba241e7-36d0-59db-be96-4f58c06685fc', 'hasStandardAlignment', '1.0'),
    ('v1.18.0', 'dd4df76e-e13f-567e-9d63-bb3106686876', '0ba241e7-36d0-59db-be96-4f58c06685fc', 'buildsTowards', NULL),
    ('v1.18.0', 'ce32628a-fad8-58e6-b0c1-2d52be7f8b6c', '0ba241e7-36d0-59db-be96-4f58c06685fc', 'buildsTowards', NULL),
    ('v1.18.0', 'dee15279-a6ee-5f57-8daa-bef58bdc2a51', '0ba241e7-36d0-59db-be96-4f58c06685fc', 'buildsTowards', NULL),
    ('v1.18.0', '4718652f-0ac6-56f9-98a6-6a1e68718240', '0ba241e7-36d0-59db-be96-4f58c06685fc', 'buildsTowards', NULL);

-- Only an owner browser can switch between roles in its own fictional school.
CREATE TABLE demo_school (
    school_id uuid PRIMARY KEY REFERENCES organization,
    owner_digest bytea UNIQUE NOT NULL CHECK(octet_length(owner_digest) = 32),
    expires_at timestamptz NOT NULL
);
CREATE TABLE demo_profile (
    school_id uuid NOT NULL REFERENCES demo_school,
    person_id uuid PRIMARY KEY,
    credential_id uuid NOT NULL UNIQUE,
    position integer NOT NULL,
    FOREIGN KEY(school_id,person_id) REFERENCES person(school_id,id),
    FOREIGN KEY(school_id,credential_id) REFERENCES credential(school_id,id)
);
-- A pending code never grants access on its own until redeemed once.
-- Each student has at most one pending code and one active paired browser.
CREATE TABLE demo_phone (
    school_id uuid NOT NULL REFERENCES demo_school,
    class_id uuid NOT NULL,
    learner_id uuid PRIMARY KEY,
    role text NOT NULL DEFAULT 'student' CHECK(role='student'),
    issuer_id uuid NOT NULL,
    assignment_id uuid,
    code_digest bytea UNIQUE CHECK(octet_length(code_digest)=32),
    code_until timestamptz,
    device_digest bytea UNIQUE CHECK(octet_length(device_digest)=32),
    device_until timestamptz,
    FOREIGN KEY(school_id,class_id,learner_id,role)
        REFERENCES organization_person_role(school_id,class_id,person_id,role),
    FOREIGN KEY(school_id,class_id,assignment_id) REFERENCES assessment_form(school_id,class_id,id),
    FOREIGN KEY(school_id,issuer_id) REFERENCES person(school_id,id)
);
