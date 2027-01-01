# Host Open Quiz

One server can run the student player, staff pages, API and PostgreSQL. The school controls its database. There is no central Open Quiz account to create. An [independent question bank](../independent-bank/README.md) and [staff-approved agent connections](agents.md) are optional.

[Local setup](#start-on-one-computer) · [School or cloud server](#serve-a-school-or-district) · [Backup and recovery](#back-up-and-restore) · [Upgrades](#upgrade)

## Start on one computer

Use fictional data for evaluation. Install [Docker with Compose](https://docs.docker.com/compose/install/) and Git. Use a current Docker Engine and Compose v2.24 or newer. Docker documents a [localhost exposure issue on older engines](https://docs.docker.com/engine/network/port-publishing/). Use Engine 28 or newer on a shared network. The optional maintenance commands below use zsh.

1. Start Docker. In a terminal, open the repository folder containing `compose.yaml`. For a new copy of the public release, run

   ```zsh
   git clone https://github.com/laurenceholt/openquiz.git
   cd openquiz
   ```

2. Start a school. The first run downloads the images and builds the web app. No database password file or Node installation is required on the host.

   ```zsh
   docker compose up -d
   ```

3. Open [Set up your school](http://127.0.0.1:8766/) in Chrome or Edge. Use the exact address shown. If the page is still starting, give it a few seconds. In the same terminal, get your single-use setup code.

   ```zsh
   docker compose exec web cat /tmp/setup-code
   ```

4. Paste the code into **Setup code**. Enter a school name, a short school code, the administrator's name and username, and a password of at least 15 characters. Keep these details in your password manager. Choose **Create school**, then **Go to sign in**. Choose **Staff** and sign in. Setup closes when the first school is created. Restarting before completion generates a new code.
5. Add [teachers, classes and students](school.md) or approve an [administrator agent](agents.md). A new school includes example standards and Learning Components. It starts without demonstration accounts, questions or rosters.

Use `docker compose stop` to pause the school and `docker compose up -d` to resume it. To diagnose a startup problem, run `docker compose ps -a` and `docker compose logs --tail 30 migrate web`. The keys and migration jobs should exit successfully. The database and web services stay running.

The default project is `open-quiz-ts`. Three Docker volumes hold PostgreSQL data and the separate owner and application keys. Keep them together. **Removing those volumes destroys your installation.** Earlier Python deployments use a separate project. Keep using [the Python instructions](operations.md) for those deployments.

## Serve a school or district

For a school server or a cloud VM, use the same package with persistent storage. Plan for updates, backups and a school-controlled HTTPS address before inviting users. Review the [readiness checklist](operations.md#before-real-student-data).

1. Point a school hostname at the server. In the repository folder add the following line to a private `.env` file, substituting the actual school address. Omit the trailing slash.

   ```text
   OQ_PUBLIC_ORIGIN=https://quiz.school.example
   ```

2. Run `docker compose up -d` in the repository folder. Keep PostgreSQL private. The application listens on the host's loopback interface. Put an HTTPS reverse proxy on that host. Forward the original Host header, every path including the API and agent endpoints, and unbuffered event streams for the live grid. A minimal [Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy) site block is

   ```caddyfile
   quiz.school.example {
       reverse_proxy 127.0.0.1:8766
   }
   ```

3. Verify the certificate and use the HTTPS school address for setup and sign-in. Run the setup-code command on the server. Check login, a fictional assignment and a restore before classroom use. Keep credentials, request bodies, personal information and backups out of logs and Git. Only give trusted operators Docker access.

If your district already runs PostgreSQL, use the [standalone Node installation](../school-ts/README.md#run-a-fictional-school-locally) with a dedicated school database. The [Netlify instructions](../school-ts/README.md#deploy-to-netlify) cover running the server and database in your own Netlify account. Each installation has its own migration procedure. Use the commands below only for the TypeScript Compose package.

## Back up and restore

Run these commands from the same checkout and Compose project you used to start the school. The backup command writes a new owner-only PostgreSQL archive in `~/.open-quiz/backups` and prints its full path. Set `OQ_BACKUP_DIR` to choose another private directory. The dump contains student data and authentication records. Store copies on encrypted, access-controlled storage outside the server and back up your configuration separately.

```zsh
./school backup
```

To test recovery with a new backup, choose an unused project name and port. The command below starts a **separate** installation. For disaster recovery, use the path of a previously saved, [trusted archive](https://www.postgresql.org/docs/17/app-pgrestore.html) instead of taking a new backup.

```zsh
archive="$(./school backup)"
./school restore "$archive" recovery-check 8767
```

The restore command refuses existing projects. It restores into an empty database, revokes restored session credentials, runs migrations and serves the copy at [the local recovery address](http://127.0.0.1:8767/). Sign in again. Verify rosters, permissions and saved results. Review restored login links, agent grants and secrets before connecting anyone. An operator must explicitly move traffic. To stop the copy, use `docker compose -p recovery-check stop`. Manage recovered data under the school's retention policy.

## Upgrade

Plan a maintenance window. Record the working revision with `git rev-parse HEAD` and keep a verified backup. Check out the reviewed release in the same folder. Keep your configuration and project name. Run

```zsh
./school upgrade
```

The command builds the checked-out code, stops the web app, takes another backup, then starts the school with the new schema. Wait for healthy services and verify staff sign-in and a saved quiz. If a backup or migration fails, investigate before restarting. For rollback use the previous code and restore its backup into a new project. Never run older code against a newer schema. Major PostgreSQL upgrades require separate planning.

## Check the package with fictional data

With the [school development dependencies](../school-ts/README.md) and Playwright Chromium installed, run `node school-ts/tests/docker-school.mjs` from the repository root. It builds and tests disposable Docker projects, including sign-in and recovery, then removes those test projects.
