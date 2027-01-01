# Python reference installation

For the TypeScript school, use the [self-hosting guide](self-hosting.md). The commands here preserve the previous Python service and its original Docker volume. Stop the other installation first if it uses port 8766.

The [school server](../openquizme/web.py) serves a student player, staff sign-in, the teacher grid and both agent APIs. The same PostgreSQL-backed Python service can run at a school or with a hosting partner. Launch `openquizme.main:app` for the API alone. The browser walkthrough, example credentials and optional NY/CA content stay separate. The [Netlify demo](hosted.md) runs its own adapter for a fictional school.

## Local installation with Docker Compose

Use this for a synthetic pilot. Start Docker and open a zsh terminal in this repository. The commands below create an empty school on this computer. Keep the generated environment file private. They leave an existing configuration in place.

```zsh
(umask 077; set -C; if [[ ! -e .env ]]; then
  printf 'OPENQUIZ_DB_PASSWORD=%s\n' "$(openssl rand -hex 32)" >.env
fi)
docker compose -f compose.python.yaml up --build --detach
docker compose -f compose.python.yaml exec web python -m openquizme.bootstrap \
  --school 'Maple Grove' --code maple --name 'Lee Hill' --username lee
```

1. Enter a new administrator password privately in the terminal twice. Expect a school ID. Use a separate school code if you already created this one.
2. Open [the local school](http://127.0.0.1:8766/). Enter school code **maple**, username **lee** and that password. The **Agent access** button lets you connect an approved admin client. Read the [connection guide](agents.md) before granting access.
3. Use the [school API](school.md) to add staff, students and classes. Assign the teacher, activate their account and enroll the students. A teacher can issue an individual sign-in card from a student’s page. Use the [authoring API](authoring.md) to populate a school collection and assign a quiz.
4. Stop the local installation with `docker compose -f compose.python.yaml stop`. Use `docker compose -f compose.python.yaml start` to resume it. Keep the named volume and the environment file together. The PostgreSQL service has no published port. The web port is bound to loopback.

For a native installation, use the [school setup guide](school.md). The service uses a direct PostgreSQL connection for the live grid. Proxies must support event streams without buffering. The API also works independently with on-demand grid reads.

## Optional content

A new school can use unaligned questions immediately. To add the small attributed reference graph without the walkthrough accounts, run this once. The example includes no student data or state test snapshots.

```zsh
docker compose -f compose.python.yaml exec web python -m openquizme.graph \
  --standards examples/standards.json --components examples/components.json
```

The reference graph is shared across an installation. Its importer accepts the versioned projection in those two files. Use only trusted operator data. Existing versioned IDs are preserved. Publish changed definitions as a new release. An imported question pack or native JSON collection has a separate permission boundary. See [content exchange](authoring.md).

## Recovery

The database contains student identities, answer keys and authentication records. Treat exports as confidential. Use encrypted storage with an explicit retention period. For a manual backup of the local example, in zsh run the following from the same folder.

```zsh
(umask 077; set -C
  docker compose -f compose.python.yaml exec -T postgres pg_dump -U openquiz -d openquiz \
    --format=custom --no-privileges >"school-$(date -u +%Y%m%dT%H%M%SZ).dump"
)
```

Check the command exit status before treating a file as usable. Restore to a **new empty database** on an isolated host with matching PostgreSQL client tools. Supply credentials through the host's managed PostgreSQL configuration. Use [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html) with `--no-owner --no-privileges --single-transaction --exit-on-error`. Verify migrations, school counts, permissions and saved results before routing traffic. Revoke credentials restored from older snapshots before reopening. Back up provider settings and secrets separately. [pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html) covers the application database. A hosted operator also needs a tested point-in-time recovery strategy, role provisioning and failover procedures.

Run `uv run --frozen python -m tests.restore_drill` on a machine with local PostgreSQL 17 server and client tools. This creates a fictional school, takes a logical backup, closes that cluster, restores into a second throwaway cluster, compares every public table and reapplies migrations. It ignores the configured school database.

## Before real student data

- Deploy behind HTTPS with trusted origin and host settings, request size and rate limits, no credentials or student data in logs, and a private database. Disable the walkthrough, public role selection and demo loaders.
- Use different PostgreSQL accounts for ownership, migrations and serving requests. The Python reference Compose file uses a single database owner. Test isolation and permission changes under concurrent load. Budget one listener per open live grid.
- Verify SSO and LMS registration against the actual district, including key rotation, recovery and withdrawal. Practice account recovery and incident response. Review subprocessors, licensed content, privacy terms, retention, export and deletion with the school.
- Review agent access, scope, storage and revocation with the district. Restrict approved clients to adult staff. A grant can read sensitive data and write classroom work. It cannot recall data already sent to another service.
- Verify the player on supported devices, including Safari, keyboards and assistive technologies. Offer accommodations. Keep a human in charge of identity conflicts and any review of session events.
