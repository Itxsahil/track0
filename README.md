# track0

A self-hostable, open-source issue tracker: Linear's speed with Jira's flexibility where it's needed, built for AI agents from day one. track0 is completely free and open source under the [AGPL-3.0](LICENSE). There's no enterprise edition and no paid features: SSO, the audit log and everything else ship to everyone. It's funded by [sponsors](#sponsoring).

This project was created with [Better-T-Stack](https://github.com/AmanVarshney01/create-better-t-stack), a modern TypeScript stack that combines Next.js, Hono, ORPC, and more.

## Features

- **TypeScript** - For type safety and improved developer experience
- **Next.js** - Full-stack React framework
- **TailwindCSS** - Utility-first CSS for rapid UI development
- **Shared UI package** - shadcn/ui primitives live in `packages/ui`
- **Hono** - Lightweight, performant server framework
- **oRPC** - End-to-end type-safe APIs with OpenAPI integration
- **Bun** - Runtime environment
- **Drizzle** - TypeScript-first ORM
- **PostgreSQL** - Database engine
- **Authentication** - Better-Auth
- **Turborepo** - Optimized monorepo build system

## Getting Started

You need [Bun](https://bun.sh) 1.4.4 or newer and a Postgres database, such as a cloud one.

Install the dependencies:

```bash
bun install
```

Create your local env files. This copies `apps/server/.env` and `apps/web/.env` from their `.env.example` files and generates an auth secret. Running it again keeps your existing `.env` files.

```bash
bun run setup
```

Set `DATABASE_URL` in `apps/server/.env` to your database, then run `bun run setup` again to push the schema.

To run track0 on a server, use the [one-command install](#one-command) instead. `docker-compose.yml` builds the whole stack (web, server, Postgres and zero-cache) from this repository; its Postgres isn't published to the host, so only the server can reach it.

## Running the apps

Run the development servers:

```bash
bun run dev
```

Open [http://localhost:3001](http://localhost:3001) in your browser to see the web application.
The API is running at [http://localhost:3000](http://localhost:3000).

To run the production builds instead, without hot reload:

```bash
bun run start
```

This builds everything first, then serves the web app on port 3001 and the API on port 3000, the same as `bun run dev`.

### Sync (Zero)

track0 uses [Zero](https://zero.rocicorp.dev) to keep a copy of your issues in the browser, so lists and boards open at once and changes show before the server answers. Zero's `zero-cache` server replicates the issue tables from Postgres and streams updates to every open tab. Without it, the web app loads everything from the API as before.

To run it locally:

1. Start Postgres with logical replication: `wal_level = logical` in `postgresql.conf` (or `-c wal_level=logical`), then restart it. Cloud providers call this logical replication; see [Zero's provider notes](https://zero.rocicorp.dev/docs/connecting-to-postgres).
2. Run `bun run dev:zero` next to `bun run dev`. It needs [Node.js](https://nodejs.org) 22 or newer, creates the `track0_zero` publication if `bun run setup` pushed the schema without it, and serves zero-cache on port 4848.
3. Set `NEXT_PUBLIC_ZERO_URL=http://localhost:4848` in `apps/web/.env` and restart the web app.

How it fits together:

- **What syncs:** the `track0_zero` publication (a migration) lists the tables and columns zero-cache may copy. Sign-in data, secrets and the search index stay in Postgres. The Zero schema in `packages/zero` must match it.
- **Who sees what:** zero-cache asks the API (`/zero/query`) for each query, and the API answers for the signed-in user only, with the same team rules as the rest of track0.
- **Signing in:** the web app gets a short-lived token from `/zero/token` with its session, and zero-cache passes it to the API. The session cookie itself isn't used, because it's `SameSite=None`.

### Sign-in

There's one screen for signing in and signing up: **a code sent by email, Google, GitHub or SSO**. The first sign-in makes the account. There are no passwords, in development either, and every way in proves who owns the email. A method that's off is refused by the server, not only hidden.

| Setting        | Default | What it turns on                                                                                      |
| -------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `AUTH_EMAIL`   | `true`  | "Continue with email", which sends a 6-digit code; needs [email](#email) set up in production         |
| `AUTH_GOOGLE`  | `false` | "Continue with Google"; needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`                           |
| `AUTH_GITHUB`  | `false` | "Continue with GitHub"; needs `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`                           |
| `AUTH_SSO`     | `true`  | Workspace SSO, set up in Settings → SSO (below)                                                       |
| `AUTH_PASSKEY` | `true`  | "Sign in with a passkey" (Face ID, Touch ID, Windows Hello, security keys), added in Account settings |

- **The code email** also has a "Sign in to track0" button, as in Linear. It opens the login page with the code filled in after the `#` (a part of a link that never reaches a server), and asks for one click, so email scanners that open every link can't use the code up.
- **Passkeys,** as in Linear: people add them under **Account settings** once signed in, then sign in with one, from the button or straight from the email field's autofill. A passkey belongs to the web app's domain (`CORS_ORIGIN`), so moving the web app to another domain means adding passkeys again. Account settings also list every signed-in device, with a button to sign each out.
- **No throwaway addresses:** an account can't be made for an address at a throwaway email service such as Mailinator, whichever way someone signs up, unless a workspace invited that address. The 12,000-domain list comes from [disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains) (public domain); refresh it with `bun run throwaway-domains` in `packages/auth`. Accounts that already exist aren't affected.
- **Email in development:** with email set up (such as Resend), codes arrive by email as in production. Development servers (`NODE_ENV` other than `production`) also print each code in their log, so test accounts work without real addresses, and email codes work there even without an email provider.
- **Google:** create an OAuth client of type "Web application" in Google Cloud, with `<BETTER_AUTH_URL>/api/auth/callback/google` as a redirect URI (`http://localhost:3000/api/auth/callback/google` in development).
- **GitHub:** create an OAuth app under GitHub → Settings → Developer settings, with `<BETTER_AUTH_URL>/api/auth/callback/github` as the callback URL. It's separate from the GitHub App that links pull requests.
- **Docker Compose runs in production,** so set up email, Google or GitHub before `docker compose up`.

The server won't start if a method is on without its keys, or in production with none of email, Google and GitHub on: SSO is set up inside a workspace, so it can't sign up the first person on a new server. Invitations work through all of them: an invited person signs in under the invited email, then accepts.

**One person, one user.** Signing in with GitHub, then Google, then SSO under the same email signs in to the same user each time, adding the new way in. Google or GitHub must have verified the email (an address GitHub hasn't verified doesn't count). SSO signs in to an existing user with the same email, because the workspace proved it owns the domain. Better Auth adds a new way in only when both sides proved the email, and every way in proves it. Accounts made with a password in earlier development builds lost their password in an upgrade (and were signed out if their email was never proven): signing in once with an email code proves the address, keeps their workspaces and issues, and lets Google and GitHub join after that.

### Workspace sign-in settings

Owners and admins choose, in **Settings → Security** (as in Linear):

- **Ways to sign in:** every way the server offers, or only some (email code, Google, GitHub, passkey, SSO). Someone signed in another way sees "Acme asks you to sign in with Google or SSO" and a button to sign in again; their other workspaces aren't affected. The rule holds everywhere the workspace's data is read or changed: the API, sync, live updates and Better Auth's member and invitation routes. Each session records how it signed in. API keys aren't sign-ins, so they keep working. The person saving can't leave out the way they signed in that time, so nobody locks themselves out.
- **Approved email domains:** people who prove an address at these domains can join as members from the onboarding page, without an invitation. A domain can be approved only by someone with a verified email there, or after it's verified in Settings → SSO. Public providers (Gmail, Outlook…) and throwaway services can't be approved.

Changes go to the audit log.

Workspaces are Better Auth organizations, with members, roles and invitations.

### Single sign-on (SAML and OpenID Connect)

SSO is free for every workspace. An owner or admin sets it up in Settings → SSO:

1. **Add a connection.** For SAML, enter your identity provider's sign-in URL, its entity ID and its signing certificate. For OpenID Connect, enter the issuer URL, client ID and client secret; track0 reads the endpoints from the issuer's discovery document, so the issuer must use https and be reachable from the internet. Add the email domain your people use, such as `acme.com`.
2. **Set up track0 in your identity provider** with the values the page shows: for SAML the ACS URL (`<BETTER_AUTH_URL>/api/auth/sso/saml2/sp/acs/<id>`) and the entity ID / metadata URL; for OpenID Connect the redirect URI (`<BETTER_AUTH_URL>/api/auth/sso/callback/<id>`). SAML must send the email as the NameID or an `email` attribute, sign the assertions, and include validity times (Okta, Entra ID and Google Workspace do all three by default).
3. **Verify the domain** by adding the TXT record the page shows (`_track0-sso-<id>.acme.com`) and pressing Verify. Until then the connection can't be used.

After that, "Use single sign-on (SSO)" on the login page takes anyone with an `@acme.com` email to your identity provider. People signing in for the first time get an account and join the workspace as members (if an invitation is waiting for them, they accept it instead); people who already have an account keep it and can use either way. A few rules keep this safe:

- A domain verified by one workspace can't be added or verified by another.
- Only emails inside the connection's verified domains are accepted, so an identity provider can't sign in or create accounts for other companies' addresses.
- OpenID Connect endpoints on private or local addresses are refused, so a connection can't reach the server's own network.
- Adding, changing, verifying and removing connections, and people joining through SSO, go to the audit log.

Removing someone from the workspace doesn't stop them signing in through SSO again, so remove them in your identity provider too. Once a domain is verified, people who sign in with Google using a verified `@acme.com` address also join the workspace as members.

### Roles and team access

| Role   | Sees                                                   | Can change                                                                                          |
| ------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Owner  | Every team                                             | Everything                                                                                          |
| Admin  | Every team                                             | Everything except deleting the workspace, including who is on which team                            |
| Member | Public teams, and private teams they belong to         | Issues, comments, labels, cycles, projects and views in those teams                                 |
| Guest  | Only teams they're added to, on the team's Members tab | Issues and comments in those teams. No projects, views, settings, API keys or other people's emails |

A **private team** (tick the box when you create it, or on the team's Members tab) is visible only to its members and to owners and admins. Anything in a team someone can't see, such as an issue, comment or relation, answers "not found", so its existence doesn't leak. API keys and the MCP server go through the same checks, as whoever the key belongs to (a person or an agent). Live updates follow the same rules: an open tab only hears about issues, comments, labels and cycles in teams its person can see, and only about its own inbox.

### Audit log

Settings → Audit log shows owners and admins who changed what in the workspace's settings and access, and from where:

- members: invitations, joining, role changes, removals
- teams, private teams and team membership
- workflows, labels and custom fields
- API keys, agents and webhooks (including revealing or rotating a webhook secret)
- GitHub and imports
- SSO connections (adding, changing, verifying, removing) and people joining through SSO

Changes made with an API key say which key. Filter by area or person, page back through history, or download a CSV. Entries can't be edited and are kept until the workspace is deleted. Issue changes stay in each issue's own history.

Behind a reverse proxy, every request seems to come from the proxy. Set `TRUST_PROXY_HEADERS=true` in `apps/server/.env` to take the client's address from `X-Forwarded-For`, which the audit log, the API rate limits and Better Auth's own limits all use. Only do that if your proxy sets the header.

### Email

track0 sends invitation emails and notification digests through **Resend** or **any SMTP server** (your own, or a provider's SMTP relay). Set one in `apps/server/.env`:

```bash
# Resend: an API key from resend.com/api-keys, and a sender on a domain you verified there
RESEND_API_KEY=re_...
EMAIL_FROM="track0 <no-reply@example.com>"

# or SMTP
SMTP_URL=smtps://user:password@smtp.example.com:465
EMAIL_FROM="track0 <no-reply@example.com>"
```

track0 uses whichever is set (Resend first if both are). `EMAIL_PROVIDER=smtp`, `resend` or `log` picks one explicitly; `log` prints emails instead of sending them. Without a provider, invitation links are printed in the server log and digests are skipped. The server log says which provider it uses when it starts.

Check the setup with a real email:

```bash
cd apps/server && bun run email:test you@example.com
```

Emails carry a category (`invitation`, `digest`), which shows as a tag in Resend. A digest also carries an idempotency key, so if track0 retries one after a send that went through, Resend drops the copy.

**Adding a provider.** Each provider is one file in `packages/email/src/providers/` that says when its settings are present and how to send one email; the rest of track0 only sees the `Mailer` interface. To add one (an email API of your own, say), write the file, list it in `providers/index.ts`, and add its settings to `EmailConfig` and `apps/server/.env.schema`. `resend.ts` is a good template for any HTTP API.

### Images and videos

Paste, drop or attach images (PNG, JPEG, GIF, WebP, AVIF) and videos (MP4, WebM, MOV) in descriptions and comments. Files are stored in Cloudflare R2, which has no egress fees, so watching videos costs nothing extra. They go straight from the browser to the bucket and never through the track0 server. Descriptions link to them as `/api/attachments/<id>/<name>`; track0 checks that the viewer can see the issue, then redirects to a short-lived signed URL, so videos stream and seek straight from R2.

To set it up in the Cloudflare dashboard:

1. **R2 → Create bucket**, for example `track0`. Keep it private: no public access or custom domain is needed.
2. **R2 → Manage API tokens → Create API token** with **Object Read & Write**, limited to that bucket. Note the access key ID, the secret access key and the S3 endpoint, `https://<account id>.r2.cloudflarestorage.com`.
3. **Your bucket → Settings → CORS policy**, so the web app can upload to the bucket and play videos from it (use your web app's address):

   ```json
   [
     {
       "AllowedOrigins": ["https://track0.example.com"],
       "AllowedMethods": ["GET", "PUT", "HEAD"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["Content-Range", "Accept-Ranges", "Content-Length", "ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

4. Set these in `apps/server/.env`:

   ```bash
   S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
   S3_BUCKET=track0
   S3_REGION=auto
   S3_ACCESS_KEY_ID=...
   S3_SECRET_ACCESS_KEY=...
   # Largest image and video, in megabytes
   ATTACHMENT_MAX_IMAGE_MB=20
   ATTACHMENT_MAX_VIDEO_MB=200
   ```

5. Check the setup:

   ```bash
   bun run storage:check
   ```

   It uploads a tiny test image through a signed URL, reads part of it back (as video seeking does), checks the CORS policy for the web app's address (`CORS_ORIGIN`), and deletes it, with a hint for anything that fails. It never prints the keys.

Without the `S3_` settings, attachments are off. The access key ID appears in every signed URL, as S3 signing works, so only the secret access key is treated as a secret.

An hourly job removes files nobody can reach any more: uploads never finished or never added to a description or comment after a day, and files a description or comment stopped linking to (an image deleted from it, a deleted comment) after a week, which leaves time to undo.

The settings work with any S3-compatible store, too. For local development without an R2 account, RustFS runs in one container:

```bash
docker run -d --name track0-s3 -p 9000:9000 -e RUSTFS_ACCESS_KEY=localkey -e RUSTFS_SECRET_KEY=localsecret rustfs/rustfs /data
```

Create a bucket and the same CORS rule with any S3 tool, then set `S3_ENDPOINT=http://localhost:9000` and `S3_REGION=us-east-1`.

### Notifications

Each person's Inbox collects what happened on issues they follow: they're assigned, someone comments, the status changes, or the issue is marked urgent. People follow issues they created, are assigned to or commented on, and anyone can subscribe or unsubscribe on the issue page. Notifications are made from `issue_event` by a job that runs every few seconds. With email set up, unread notifications also go out as a daily digest (or hourly, or off, chosen in the Inbox).

### GitHub

With a GitHub App connected, a pull request whose branch (like `eng-142-fix-login`) or title names an issue is linked to that issue, and merging it moves the issue to Done. Each self-hosted instance registers its own app, once:

1. On GitHub, go to **Settings → Developer settings → GitHub Apps → New GitHub App** (under your organization's settings to own it there).
2. **Homepage URL**: your track0 web address.
3. **Callback URL**: `<BETTER_AUTH_URL>/api/github/setup`, and tick **Request user authorization (OAuth) during installation**. track0 uses that sign-in to check that the person connecting can see the installation.
4. **Webhook**: active, URL `<BETTER_AUTH_URL>/api/github/webhook`, and a secret (for example from `openssl rand -hex 32`).
5. **Permissions**: Repository → **Pull requests: Read-only**. Under **Subscribe to events**, tick **Pull request**.
6. Create the app, then generate a client secret on its page.

Put the values in `apps/server/.env`:

```bash
GITHUB_APP_SLUG=your-app-name        # from https://github.com/apps/<slug>
GITHUB_APP_CLIENT_ID=Iv1.…
GITHUB_APP_CLIENT_SECRET=…
GITHUB_WEBHOOK_SECRET=…              # the webhook secret from step 4
```

Then a workspace owner or admin connects GitHub from **Integrations** in the sidebar. GitHub has to reach the server over HTTPS to deliver webhooks; in development, use a tunnel.

### Importing from Linear or Jira

Workspace owners and admins can copy a Linear team or a Jira Cloud project into a track0 team from **Import** in the sidebar: status, priority, assignee (matched by email), labels, due date, sub-issues and comments. Linear needs a personal API key; Jira needs your email and an API token. Keys are used for that run only and never stored. Imported issues get new track0 numbers, and their history notes the original identifier. Running an import again only adds issues that weren't copied before.

### Cycles

Teams can turn on cycles (sprints) from their Cycles page. track0 then plans the current cycle and the next few, back to back, and when a cycle ends it moves the cycle's unfinished issues to the next one. This runs on a one-minute timer inside the server process, so it needs nothing extra to deploy. The jobs lock the rows they change, so running several servers is safe.

### Insights

**Insights** in the sidebar shows, for all teams or one, over the last 4 to 52 weeks:

- **Throughput:** issues finished and opened each week.
- **Cycle time:** the median days from started to done, by the week the issue finished. An issue moved straight to done counts from its creation.
- **Totals:** finished, median cycle time (both against the period before), opened, and in progress now.
- **By assignee:** how many each person finished, and their median cycle time.

A cycle's page has a **burndown**: the issues still open and the cycle's whole scope at each midnight, against a straight line to zero. It's rebuilt from the issue history, so issues that join, leave or roll over the cycle are counted when they did. Weeks and days are in UTC, canceled issues don't count as done, and each chart has a table view with the same numbers. Insights count only teams the viewer can see, and guests don't see them.

### Triage and SLAs

Both are per team, set by owners and admins at the top of the team's **Workflow** tab.

**Triage.** With it on, new issues filed without a status, and every issue a guest or agent files, wait on the team's **Triage** tab instead of going straight to the board. From there a member:

- **accepts** an issue, into its backlog state or any status they pick;
- **declines** it, which moves it to the team's first canceled state, with the reason added as a comment;
- **snoozes** it until tomorrow, in 3 days or next week.

Marking an issue a duplicate, or changing its status anywhere, also takes it out of triage. Turning triage off moves everything waiting to the backlog. The team's issue list leaves triage issues out, and `is:triage` finds them anywhere.

**SLAs.** An SLA gives each priority a number of hours (or days) to finish an issue: say urgent in 4 hours and high in 1 day.

- **The clock** starts when an issue gets a priority that has an SLA, and counts clock hours, not working hours. Changing the priority moves the deadline but keeps the start.
- **Badges** on issues show the time left. They turn amber once 75% of the time is used and red when it runs out, always with an icon and words.
- **Warnings:** a one-minute job inside the server warns the issue's followers at 75% and again at the deadline, each once. The warnings show up in their inbox, the activity feed and webhooks (as `issue.updated`).
- **Queries:** `sla:breached`, `sla:at-risk`, `sla:on-track`, `sla:met`, `sla:missed` and `sla:none`.
- **Changing the policy** moves the deadlines of the team's open issues.

### Automations

Owners and admins set up rules under **Settings → Automations**. A rule has three parts:

- **A trigger:** an issue is created, changes status (optionally into a kind of status, such as completed), changes priority, gets a label, changes assignee or gets a comment. Or a time-based one: an open issue hasn't changed for some number of days.
- **An optional condition:** a TQL query the issue must match, such as `priority:urgent assignee:none`.
- **Up to five actions:** set the status, set the priority, assign someone (or the issue's creator), add or remove a label, comment, or archive.

A rule can be limited to one team. The page starts with a few examples to adapt.

How they run:

- **Timing:** a background job inside the server checks new issue events every few seconds. Time-based rules are checked once a minute, and each acts once per issue until the issue changes again.
- **As track0:** automations act as track0 itself, so the activity feed and notifications read "Automation “Urgent issues go to Grace” assigned it to Grace Hopper".
- **No loops:** changes an automation makes never start another automation.
- **Run log:** every run is logged under its rule with what it did, or why it failed (for example, the person it assigns has left). Failures in the last week are counted on the rule.
- **Audit:** creating, changing, turning on or off and deleting a rule is recorded in the audit log.
### Roadmap

**Roadmap** in the sidebar shows projects on a timeline: one bar per project from its start to its target date, filled as far as its issues are done, with its milestones as diamonds (filled once all their issues are done) and a dashed line for today.

- **Moving dates:** drag a bar to move it, or drag either end to change that date; dates snap to whole days. Projects with no dates get a row to click on, which places a four-week bar on the day you click.
- **Keyboard:** focus a bar with Tab, then use ← and → to move it a day. Hold Shift to change the target date, or Alt for the start date.
- **Views:** zoom between weeks, months and quarters, filter by team, show or hide finished projects, and switch to a table with the same dates and progress.
- **Who sees what:** guests don't see it, and private teams' projects show only to people who can see them.

### Workflows

Each team has its own workflow, on its Workflow tab. Workspace owners and admins can add, rename, recolor and reorder states. Every state belongs to one of five fixed categories:

1. backlog
2. unstarted
3. started
4. completed
5. canceled

The category decides what a state means: cycle progress, cycle time, rollover and the GitHub app all go by categories, so states can be named however a team works. States stay grouped by category, and board columns follow their order.

Deleting a state moves its issues to a state you pick. Each move shows in the issue's history, and the issue's started, completed and canceled times follow the new state's category. A team always keeps at least one state in each category.

### Search

Press ⌘K and type to search issues, or open the Search page for snippets and a team filter. Search uses Postgres full-text search over titles, descriptions and comments (every word matches as a prefix, so "logi" finds "login"), plus `pg_trgm` for typos in titles. An identifier like `ENG-142` jumps straight to that issue. The migration enables `pg_trgm`; it's a trusted extension, so the database owner can create it without superuser rights.

### Queries (TQL)

The box above every issue list takes a query. It suggests filter names and values as you type (Tab completes, ↑↓ choose); press Enter to run it, or the `?` button for examples. Queries live in the URL (`?q=`) and in saved views, and the API (`issues.list`'s `query`) and the MCP server's `list_issues` take the same text.

```text
assignee:me is:open sort:priority
label:bug,regression -state:Done team:ENG
(is:overdue OR due:<+7d) priority:urgent,high
"Customer tier":Gold created:>-30d checkout
```

- `key:value` filters must all match. Commas mean either value (`label:bug,regression`), `-` or `NOT` excludes, and `OR` with parentheses combines. Quote anything with spaces: `state:"In Progress"`.
- `team`, `state`, `assignee` / `creator` (`me`, `none`, a name or email), `label`, `priority` (`urgent`, `high`, `medium`, `low`, `none`), `cycle` (`current`, `next`, `previous`, a number), `project`, `parent` (`ENG-12`), `title`, and `none` wherever a value can be missing.
- `is:` takes `open`, `closed`, `backlog`, `unstarted`, `started`, `completed`, `canceled`, `blocked`, `blocking`, `overdue` and `archived` (archived issues are left out otherwise).
- `due`, `created`, `updated`, `completed` and `estimate` compare with `<`, `<=`, `>`, `>=`. Dates are `2027-01-31`, `today`, `yesterday`, `tomorrow`, or relative to now: `-7d`, `+2w`.
- Any custom field works by its name, quoted if it has spaces: select options by name, numbers and dates with comparisons, checkboxes with `yes` / `no`, text and links by what they contain.
- `sort:` takes `priority`, `created`, `updated`, `due`, `title` or `identifier`; `-` reverses it (`sort:-created`).
- Words without a key search titles, descriptions and comments; an identifier finds that issue.

A query only sees the teams you can see. A misspelled name is an error with a suggestion (`No label "bgu". Did you mean "Bug"?`), never a silently empty list.

### Saved views and relations

Filter a team's issues, then use the bookmark button to save the filters as a view: shared with the workspace, or private to you. Views appear in the sidebar. Issues can block each other, duplicate one another or just be related. Blocked issues show a "Blocked" tag until their blockers are done, and an issue marked as a duplicate moves to its team's Duplicate state.

### Custom fields

Workspace owners and admins can add fields to issues under Settings → Custom fields: select (with colored options), text, number, date, checkbox and link. A field applies to every team or to one team. Each issue shows its fields in the sidebar.

A change to a field shows in the issue's history and is sent to webhooks as an `issue.updated` event with `change: "field_changed"`. Renaming a select option keeps it on issues, and removing one clears it from the issues that had it. Through the API, a select field takes an option's id or its name. The MCP server's `get_issue` returns an issue's fields by name, and `set_field` sets one.

### Public API

Create a key under Settings → API keys and send it as `Authorization: Bearer t0_…`. A key works only in the workspace it was created in, and acts as the person who created it. track0 stores only a hash of each key, so a key is shown once. The API accepts only keys, never browser cookies.

For everyday work there are plain REST routes. They take names instead of ids (a team key, a state name, `me` or a person's name or email) and no `workspaceId`, because a key belongs to one workspace:

| Route                                          | What it does                                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/me`                               | who the key acts as, and the teams with their states                                                               |
| `GET /api/v1/teams`                            | the teams the key can see                                                                                          |
| `GET /api/v1/issues?query=…&team=ENG&limit=50` | issues, filtered with a [TQL](#queries-tql) query                                                                  |
| `GET /api/v1/issues/ENG-12`                    | one issue                                                                                                          |
| `POST /api/v1/issues`                          | create: `team`, `title`, and optionally `description`, `priority` (`urgent`…`none`), `state`, `assignee`, `parent` |
| `PATCH /api/v1/issues/ENG-12`                  | change `title`, `description`, `priority`, `state`, `assignee` or `dueDate` (`null` clears)                        |
| `GET` / `POST /api/v1/issues/ENG-12/comments`  | read or add comments (Markdown `body`)                                                                             |

```bash
curl -X POST http://localhost:3000/api/v1/issues \
  -H "Authorization: Bearer t0_…" \
  -H "Content-Type: application/json" \
  -d '{"team":"ENG","title":"Created from the API","priority":"high","assignee":"me"}'

curl "http://localhost:3000/api/v1/issues?query=assignee:me%20is:open" \
  -H "Authorization: Bearer t0_…"
```

Everything else, every procedure the app uses, is available as `POST /api/v1/<router>/<procedure>` with a JSON body that includes `workspaceId`. The server serves interactive docs for both at `/api/v1` and the OpenAPI spec at `/api/v1/spec.json`.

Each key may make 600 requests a minute to the API and the MCP server together, in bursts of up to 600; requests without a key get 60 a minute per address. Responses carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` headers, and a refused request gets `429` with `Retry-After`. Set `API_RATE_LIMIT_PER_MINUTE` in `apps/server/.env` to change the limit, or `0` to turn limits off. The limits are kept in each server process.

### Agents

Workspace owners and admins can add AI agents and bots under Settings → Agents. An agent is a workspace member with no login: assign it issues like anyone else, then give it an API key from the same page. With that key it reads its inbox (`notifications/list`), comments and updates issues through the public API, and its work shows under its own name. Agents get no email. Removing an agent revokes its keys and unassigns its issues; its past comments and history stay.

### MCP server

The API server also runs an [MCP](https://modelcontextprotocol.io) server at `/mcp` (Streamable HTTP), so AI clients can work in track0. It takes the same API keys as the public API; use an agent's key so the work shows under the agent's name. With Claude Code:

```bash
claude mcp add --transport http track0 http://localhost:3000/mcp \
  --header "Authorization: Bearer t0_…"
```

Tools: `whoami`, `list_issues`, `search_issues`, `get_issue`, `create_issue`, `update_issue`, `add_comment`, `list_notifications` and `mark_notifications_read`. They take what an agent knows, such as identifiers (`ENG-12`), team keys, state names and people's names or "me", and each call goes through the same permission checks as the app. The server keeps no sessions: every request carries its key.

### Webhooks

Workspace owners and admins can add webhooks under Settings → Webhooks. track0 sends a `POST` with a JSON body for `issue.created`, `issue.updated` (the body's `change` says what changed, such as `state_changed`) and `comment.created`. Each delivery has these headers:

- `X-Track0-Event`: the event name.
- `X-Track0-Delivery`: a unique id for the delivery.
- `X-Track0-Timestamp`: the time it was signed.
- `X-Track0-Signature`: `sha256=` followed by an HMAC-SHA256 of `<timestamp>.<body>`, keyed with the webhook's secret.

The settings page shows how to check the signature.

Deliveries come from a queue in Postgres, filled from the issue history, so a change and its webhook event are never out of step. A delivery that doesn't get a 2xx answer is retried after 1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours, then marked failed. The settings page lists recent deliveries, can redeliver one, and can send a test ping.

Webhooks refuse URLs that are, or resolve to, private or local addresses (localhost, 10.x, 192.168.x, cloud metadata at 169.254.169.254, and so on), and they don't follow redirects. This stops a webhook being used to reach the server's own network. To test against a receiver on your own machine, set `WEBHOOK_ALLOW_PRIVATE_URLS=true` in `apps/server/.env`.

## Changing the database schema

The schema lives in `packages/db/src/schema`. `auth.ts` is generated (see [Better Auth Schema Generation](#better-auth-schema-generation)); the tracker tables are in `tracker.ts`.

1. Edit the schema, then run `bun run db:push` to apply it to your local database while you iterate.
2. When it's ready, run `bun run db:generate` and commit the new folder in `packages/db/src/migrations`.

CI fails if the schema changed without a matching migration. In production, the `migrate` service in `docker-compose.yml` applies pending migrations before the server starts.

## Tests

```bash
bun run test
```

The tests need their own database. Set `TEST_DATABASE_URL` to a throwaway Postgres database whose name ends in `_test`, such as a separate `track0_test` database or branch. Each test run deletes everything in it and rebuilds it from the migrations, so never point it at your dev database. The tests refuse to run against a database whose name doesn't end in `_test`.

```bash
TEST_DATABASE_URL=postgresql://…/track0_test bun run test
```

## UI Customization

React web apps in this stack share shadcn/ui primitives through `packages/ui`.

- Change design tokens and global styles in `packages/ui/src/styles/globals.css`
- Update shared primitives in `packages/ui/src/components/*`
- Adjust shadcn aliases or style config in `packages/ui/components.json` and `apps/web/components.json`

### Add more shared components

Run this from the project root to add more primitives to the shared UI package:

```bash
npx shadcn@latest add accordion dialog popover sheet table -c packages/ui
```

Import shared components like this:

```tsx
import { Button } from "@track0/ui/components/button";
```

### Add app-specific blocks

If you want to add app-specific blocks instead of shared primitives, run the shadcn CLI from `apps/web`.

## Environment Configuration

Each app owns its environment schema in `.env.schema`. Varlock generates `src/env.ts` during installation. Run `bun run env:generate` after changing a schema. Commit schemas, and keep secrets in ignored env files or your deployment platform.

Import the generated `ENV` accessor in application code. Shared database and auth packages receive configuration or initialized clients from the application. See [Varlock's monorepo guide](https://varlock.dev/guides/monorepos/).

Bun's automatic env loading is disabled in `bunfig.toml`. The framework integration or server bootstrap loads Varlock. Node deployments must include Varlock and its dependencies alongside the app schema.

Run standalone Node/Bun tools that use Varlock from the owning app directory so they load that app's schema and env files. `env:generate` only generates TypeScript files; it does not initialize environment values in a subsequent command.

## Deployment

### One command

On a Linux server with ports 80 and 443 open, and a domain pointing at it:

```bash
curl -fsSL https://raw.githubusercontent.com/Itxsahil/track0/main/install.sh | sudo bash
```

It installs Docker if it's missing, then asks for:

- **your domain**, such as `track.example.com`. Caddy gets its HTTPS certificate from Let's Encrypt and renews it. Type `localhost` to try track0 on your own machine.
- **a way to sign in**, at least one of: email codes through [Resend](https://resend.com) (the sender's domain must be verified there), Google, or GitHub. It prints the callback URL to give Google or GitHub.
- **a bucket for attachments**, optionally: Cloudflare R2, AWS S3 or any S3-compatible store. Skip it to leave attachments off.

Then it makes every secret, writes them to `/opt/track0/.env` (readable by root only), and starts track0 from ready-made images (`ghcr.io/itxsahil/track0-web` and `-server`, for x86 and ARM). Everything runs behind Caddy on one address: the app at `/`, the API at `/api`, `/rpc`, `/mcp` and `/ws`, and Zero's sync at `/sync`. Postgres runs with logical replication on, which Zero needs.

Afterwards, the `track0` command manages it:

| Command                                  | What it does                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| `track0 update`                          | Pulls the latest version; database migrations run before the server starts |
| `track0 backup [file]`                   | Dumps the database to `/opt/track0/backups`                                |
| `track0 restore <file>`                  | Puts a dump back, replacing the current data                               |
| `track0 status`, `track0 logs [service]` | What's running, and its logs                                               |
| `track0 start`, `track0 stop`            | Applies changes to `.env`, or stops everything                             |

For unattended installs, give the answers as environment variables (`TRACK0_DOMAIN`, `RESEND_API_KEY`, `EMAIL_FROM`, `GOOGLE_CLIENT_ID`…; see the top of `install.sh`) and set `TRACK0_YES=1`. Your own changes to the services go in `/opt/track0/compose.override.yml`, which updates never touch. SMTP works too: set `SMTP_URL` in `.env`.

### Building from source

`docker-compose.yml` builds the images from this repository instead, for working on track0 itself or running your own changes.

- Target: web + server + Postgres + zero-cache, plus a one-shot `migrate` service that applies database migrations before the server starts
- Config: `docker-compose.yml` (app Dockerfiles live in `apps/*/Dockerfile`)
- Set a real `POSTGRES_PASSWORD` before deploying; the default is only for local use
- `bun run setup` writes `ZERO_ADMIN_PASSWORD` to `.env` next to `docker-compose.yml`; compose won't start without it. Upgrading an existing install: run `bun run setup` once, or add the line yourself
- Postgres runs with `wal_level=logical` for zero-cache; the setting takes effect when the container restarts
- zero-cache listens on port 4848 and keeps its replica in the `track0_zero_data` volume. Browsers connect to it directly, so behind a domain give it its own address (such as `https://sync.example.com`) and build the web image with `ZERO_PUBLIC_URL` set to it. Set `ZERO_PUBLIC_URL=` (empty) to build without sync
- zero-cache holds a replication slot in Postgres: while it's stopped, Postgres keeps the changes it hasn't read, so don't leave it stopped for long, or remove the slot (`track0_0_*` in `pg_replication_slots`) if you drop zero-cache
- Build images: bun run docker:build
- Start: bun run docker:up
- Logs: bun run docker:logs
- Stop: bun run docker:down

Environment variables are read from each app's `.env` file (baked into web builds for public variables) and overridden in `docker-compose.yml` for container networking.

For more details, see the guide on [Deploying with Docker Compose](https://www.better-t-stack.dev/docs/guides/docker).

## Project Structure

```
track0/
├── apps/
│   ├── web/         # Frontend application (Next.js)
│   └── server/      # Backend API (Hono, ORPC)
├── packages/
│   ├── ui/          # Shared shadcn/ui components and styles
│   ├── api/         # API layer / business logic
│   ├── auth/        # Authentication configuration & logic
│   ├── db/          # Database schema & queries
│   └── zero/        # Zero sync: synced schema, queries, permissions
```

## Available Scripts

- `bun run dev`: Start all applications in development mode
- `bun run build`: Build all applications
- `bun run dev:web`: Start only the web application
- `bun run dev:server`: Start only the server
- `bun run dev:zero`: Start zero-cache, the sync server (see [Sync (Zero)](#sync-zero))
- `bun run start`: Build everything, then run the production builds (API on 3000, web on 3001)
- `bun run start:web`: Build and run only the web application
- `bun run start:server`: Build and run only the server
- `bun run setup`: Create `.env` files and push the schema once `DATABASE_URL` is set
- `bun run check-types`: Check TypeScript types across all apps
- `bun run test`: Run the tests against `TEST_DATABASE_URL`
- `bun run check` / `bun run fix`: Lint and format with Ultracite
- `bun run db:push`: Push schema changes to the local database
- `bun run db:generate`: Generate a SQL migration from schema changes
- `bun run db:migrate`: Apply pending migrations
- `bun run db:studio`: Open database studio UI
- `bun run docker:build`: Build the Docker Compose images
- `bun run docker:up`: Build and start the Docker Compose stack
- `bun run docker:logs`: Tail logs from the Docker Compose stack
- `bun run docker:down`: Stop the Docker Compose stack

## Better Auth Schema Generation

After changing auth plugins or schema options, run `bun run auth:generate` from the project root. The script runs the Better Auth CLI through `varlock run` from the owning app directory, loading the auth instance from `src/services.ts`. Review the schema changes, then use your ORM's migration workflow to apply them.

## Sponsoring

track0 is free for everyone, and sponsorship is how it stays that way. If your team uses it, please [sponsor track0 on GitHub](https://github.com/sponsors/Itxsahil), monthly or once.

Company sponsors get a logo here and on the website, a mention in release notes, and priority on the issues they report. The higher tiers add a monthly call or help setting up. Sponsorship buys support and visibility, never features: every feature stays free for everyone.

Owners and admins can also find "Sponsor track0" in the account menu at the bottom of the sidebar.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

track0 is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). You may use, change and self-host it freely. If you run a modified version for other people over a network, you must offer them its source code under the same license.
