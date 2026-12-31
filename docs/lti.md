# LMS launch for a student

The Python service supports a limited [LTI 1.3 Resource Link Request](https://www.imsglobal.org/spec/lti/v1p3) for a single configured school and platform deployment. It opens an existing assignment for its linked learner. Neither learner provisioning nor grade passback occurs during launch. No live platform is configured by default.

## Registration

Use the HTTPS origin serving the school player and Python API. Register the following URLs with the LMS. Configure a top-level window so the browser can send secure cookies. Replace the example origin with the actual deployment.

| Platform setting | Open Quiz endpoint |
| --- | --- |
| Initiate login URL | `https://quiz.example/api/v1/lti/login` |
| Target link URI | `https://quiz.example/api/v1/lti/launch` |
| OIDC redirect URI | The same launch URL |

The operator supplies these server environment settings. An incomplete registration fails closed. Keep the school and LMS identifiers together. Changing them selects a separate registration.

- `OQ_LTI_SCHOOL_ID` is the local school UUID. An administrator can read it from `GET /api/v1/me`.
- `OQ_LTI_ISSUER`, `OQ_LTI_CLIENT_ID` and `OQ_LTI_DEPLOYMENT_ID` identify this platform and tool registration.
- `OQ_LTI_AUTH_URL` is the LMS OpenID Connect authorization endpoint.
- `OQ_LTI_LAUNCH_URL` is the registered target and redirect URL.
- `OQ_LTI_PLAYER_URL` is the trusted school player, for example `https://quiz.example/`. It must share the launch origin. Use HTTPS URLs without query strings or fragments for all four URL settings.
- `OQ_LTI_JWKS` contains a JSON Web Key Set with the platform’s **public** RS256 verification keys and distinct key IDs. Use the LMS administrator’s verified key set. Update the configured set during rotation. There is no automatic discovery and no private signing key is needed for this launch profile.

## Link identities and work

1. Enroll the learner in the class and assign them a quiz through the ordinary school and assignment APIs. Confirm both IDs on the authenticated school connection.
2. A signed-in school administrator uses `PUT /api/v1/admin/people/{personId}/lti` with `{"subject":"student-42"}`. Use the exact LMS subject claim for this registration. There is no automatic match on names, email or display labels. Administrator agents cannot change identity links.
3. A teacher or their delegated agent uses `PUT /api/v1/classes/{classId}/assignments/{assignmentId}/lti` with `{"resourceLinkId":"lesson-8-link"}`. Supply the LMS resource link ID. Each assignment has at most one link. A copied LMS activity with a different link ID needs its own mapping.
4. The learner launches that activity from the LMS. The school player should open only that assignment. The ordinary availability window, submission limits and evaluation policy still apply.

Either mapping can be removed using DELETE on its URL. Existing LTI sessions associated with the mapping are revoked. The PUT operations permit identical retries. Conflicting replacements return 409 until the previous mapping is removed.

## Protocol and restrictions

The [1EdTech security framework](https://www.imsglobal.org/spec/security/v1p0/) describes the OIDC flow. Login accepts GET or a URL-encoded POST. The registered platform receives the login hint, state and nonce. The callback requires a signed `form_post`, the same browser binding and a fresh, single-use challenge. It checks issuer, audience, authorized party, token lifetime, deployment, LTI version, message type, target, learner role, subject and resource. The five-minute challenge cannot be replayed.

After verification, a fragment carries a one-minute single-use code to the player. The browser posts that code with its secure HttpOnly cookie to `/api/v1/lti/redeem`. The player removes the fragment and uses the returned student credential for the one assignment. Both exchanges require the mapped learner to be active, enrolled and assigned. The issued credential lasts at most two hours. Another class or another assignment in the same class remains inaccessible through that credential.

Avoid request-body, query-string and redirect logging at the proxy. Launch hints, codes and identity tokens can identify learners. Use HTTPS and a trusted application origin without third-party scripts. Test the actual platform’s subject, deployment, resource ID and browser cookie behavior before classroom use.

The [integration tests](../tests/test_lti.py) use locally signed synthetic messages. No live LMS or certification suite has been exercised. The profile excludes anonymous launches, teacher launches, dynamic registration, Deep Linking, grade passback, roster services, third-party cookie workarounds and automatic platform key refresh.
