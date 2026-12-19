# Cloudflare Workers

For an app with its own API on a Cloudflare Worker. The template is
`backend/`. Delete that folder if the app has none.

## The risk

Cloudflare turns two public addresses **on** for every new Worker:

- `workers.dev`: `https://<name>.<account>.workers.dev` serves the live version.
- **Preview URLs**: `https://<version>-<name>.<account>.workers.dev` serves
  _every uploaded version_, old ones and test uploads too, each with the
  bindings it was uploaded with.

A Ski Legs test version stayed reachable on a preview address with the
production database ([XFO-1789](/XFO/issues/XFO-1789)). A sweep then found the
default still on for 10 of our 15 Workers
([XFO-1796](/XFO/issues/XFO-1796)). With neither line in the Wrangler config
a new Worker starts with both on, and Wrangler never turns preview URLs off
for you: when `preview_urls` is missing it leaves the setting as it is.

## One Worker per app ([XFO-2844](/XFO/issues/XFO-2844))

Owner rule ([XFO-396](/XFO/issues/XFO-396)): **one Worker per app. Development
goes to a Preview of that Worker, release goes to production. No agent creates
a new `*-dev`, `*-staging`, `*-test` or `*-preview` Worker, and no `[env.*]`
block for one.** `npm run worker:check` fails both, with the message "One
Worker per app: use a `previews` block".

|                        | Production                                                                                             | Preview (`previews` block)                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| How it gets there      | merge to `main`, then `wrangler deploy`                                                                | each PR: `wrangler preview --name pr-<n>`; deleted when the PR closes                                                     |
| Address                | custom domain; `workers_dev = false`; `APP_ENV = "production"` answers 404 on any `*.workers.dev` host | a **preview-only custom domain**, `pr-<n>.<worker>-previews.xfour.co.uk`, **behind Cloudflare Access**. Never workers.dev |
| `preview_urls`         | `false`                                                                                                | `false` (the Worker is never on preview URLs: see below)                                                                  |
| D1, KV, R2, Hyperdrive | the production ids                                                                                     | its own `<app>-preview` store, test data only; **never a production id**                                                  |
| Secrets                | `wrangler secret put`; names in `secrets.required`                                                     | `wrangler preview base-config secret put`; names in `secrets.preview`; test or sandbox keys only                          |
| Service bindings       | allowed                                                                                                | **fail**: a Preview's service binding calls the production deployment                                                     |
| Request logs           | `observability.enabled = false`                                                                        | `[previews.observability] enabled = false`                                                                                |
| Routes, cron triggers  | the production ones                                                                                    | none (they stay on production)                                                                                            |
| Email                  | Cloudflare Email Sending                                                                               | only to the test inbox (`xfour-test-inbox`)                                                                               |

A Preview runs the **same Worker** with its own code, config, URL and logs. It
gets **none** of the production settings: vars, bindings and secrets come only
from the `previews` block in the Wrangler file and from
`wrangler preview base-config secret put` / `wrangler preview secret put`.
Production secrets are never copied. D1, KV, R2, Hyperdrive and queues are
isolated only when the `previews` block binds a different id. Durable Objects
and Containers get a new namespace for each Preview. Needs Wrangler 4.135 or
later (`npx wrangler@4`).

We do **not** use `wrangler versions upload --preview-alias`: those version
URLs run with the production bindings and secrets (the
[XFO-1789](/XFO/issues/XFO-1789) leak).

```sh
cd backend
npx wrangler@4 preview --name my-branch    # create or update a Preview
npx wrangler@4 preview delete --name my-branch
```

CI does this for you on each same-repo PR (`.github/workflows/worker-preview.yml`,
never for a fork PR): it runs `worker:check`, sets the Previews Base secrets named
in `secrets.preview` from the GitHub `preview` environment, uploads the Preview,
runs the smoke test and posts the URL on the PR. When the PR closes it deletes
the Preview. When a PR merges to `main`, `worker-deploy.yml` runs `wrangler deploy`,
then `worker:verify` and `worker:verify --previews`. Both need `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` in the GitHub `preview` and `production` environments.

### The `previews` block, and what `worker:check` holds on it

```toml
[previews.vars]
APP_ENV = "preview"
ACCESS_TEAM_DOMAIN = "<team>.cloudflareaccess.com"
ACCESS_AUD = "<AUD tag of the Preview Access policy>"

[previews.observability]
enabled = false

# [[previews.d1_databases]]
# binding = "DB"
# database_name = "<app>-preview"
# database_id = "..."          # its own id, never the production one
```

and, at the top level, `secrets = { required = [], preview = [] }`.

- `observability` is written in the block with `enabled = false`, with the same
  rules as a production Worker ([XFO-2061](/XFO/issues/XFO-2061)), `unsafe` too.
- Every data binding writes an id of its own, and the id is not a production
  id in the same file (same compare as [XFO-1839](/XFO/issues/XFO-1839): lower
  case, white space at the ends taken off). A D1 binding with a name and no
  `database_id` fails.
- `services`, `secrets_store_secrets` and `workflows` with a value fail: they
  reach production. A named exception needs Kai - Security on the PR.
- Analytics Engine datasets (`dataset`), Vectorize indexes (`index_name`),
  rate-limit namespaces (`namespace_id`) and queue producers (`queue`) follow
  the D1/KV/R2 rule: its own id, never a production one in the same file.
- No `routes`, no `triggers`.
- `APP_ENV = "preview"` and the two Access vars are required.
- `secrets.preview` is written (`[]` for none), holds names only, and a name
  is not also a var. A secret **value** is never in the file. Wrangler 4.171
  prints a warning for the `preview` key of `secrets` ("Unexpected fields");
  it is a warning, the deploy works, and `secrets.required` is not affected.
- The block is written as a `[previews]` table (`previews = { ... }` and dotted
  `previews.vars.X = ...` keys fail, as `[[env.dev]]` does).
- **`preview_urls = false` everywhere, no exception** (Kai's test, XFO-2846).
  With `preview_urls = true`, `<version>-<worker>.<account>.workers.dev` serves
  **every** version of the Worker, the old and the never-deployed ones, each
  with the secret it was uploaded with: a rotated key stays live. With it off,
  those URLs are 404. So Previews run on a preview-only custom domain: a route
  with `custom_domain = true`, `enabled = false` (never serves production) and
  `previews_enabled = true`. The check fails `preview_urls = true`, and fails a
  route with `previews_enabled = true` and no `enabled = false`. The Worker
  also needs a normal custom domain: a preview-only host is not its address.

### Access: two layers

1. **Cloudflare Access on all Workers preview URLs** (the shared policy: XFour
   staff emails and one service token for CI smoke tests). Set once by Kai.
2. **The Worker checks the token itself.** `requirePreviewAccess(request, env)`
   in `backend/src/access.js` verifies the `Cf-Access-Jwt-Assertion` header
   (RS256 signature against `https://xfour.cloudflareaccess.com/cdn-cgi/access/certs`,
   `iss`, `aud`, `exp`, `nbf`) when `APP_ENV = "preview"`, and answers 403 when
   it is not valid or the Access vars are missing. The team domain and the AUD
   are not secret; they are the `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` vars of
   the `previews` block (one AUD for every Worker's Previews). If someone turns
   Access off, the Preview still refuses requests.

Production has a **host guard**: with `APP_ENV = "production"`,
`rejectWorkersDevHost` answers 404 for any `*.workers.dev` host. If someone
turns `preview_urls` or `workers_dev` on later, production code still refuses
its version URLs. `APP_ENV` is a var in `worker-required.json`, so
`worker:verify` reads it back. Both lines are the first lines of `fetch`.

CI sends `CF-Access-Client-Id` / `CF-Access-Client-Secret` (org secrets
`CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`, the service token
`ci-worker-previews`) for the smoke test: 200 with the token, 302 without.
Only a PR from this repo gets the token, never a fork.

### Never promote a Preview

A Preview and an uploaded version run with the settings they were uploaded
with, so promoting one would put preview settings on production. A release is
one thing: **`wrangler deploy` in the job that runs on push to `main`** (a new
upload built from `main` with the production settings). `worker:check` reads
`.github/workflows/*` and the `scripts` of every `package.json`, and fails:
`wrangler versions deploy`, `wrangler versions upload`, `--preview-alias`,
`wrangler rollback`, `wrangler preview promote|deploy|publish|release`, and a
`wrangler deploy` of a Preview name; and a `wrangler deploy` in a workflow
whose one trigger is not `on: push: branches: [main]` (put it in a file of its
own, as `worker-deploy.yml` does). A rollback is a human step, never CI. The
message names the file and line, never the line.

### Preview settings vs production settings

A Preview gets **only** the `previews` block and the Previews Base secrets:
test or sandbox keys (test database, no or a test CRM key, RevenueCat sandbox,
the PostHog test project key, no APNs/FCM production key). A release is a new
`wrangler deploy` from `main` with the production settings. Nothing is
inherited from production, and Cloudflare does not give each Preview a copy of
everything. What it gives, and what we use instead (Base config is one set per
Worker, shared by all its Previews; a per-PR override is
`wrangler preview secret put NAME --name <preview>`). _confirm_ means it is
from the Cloudflare docs and not yet tested by us; the pilot
([XFO-2849](/XFO/issues/XFO-2849), `skilegs-api`) confirms it and Kai checks.

| Item                                                                                          | Per Preview?                                          | What we use instead                                                                                                                  |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Production secrets / vars                                                                     | Not inherited (good)                                  | Previews Base secrets: test or sandbox values only                                                                                   |
| D1, KV, R2, Hyperdrive, Queues (producer), Analytics Engine, Vectorize, rate-limit namespaces | Only if the `previews` block names a different id     | `<app>-preview` resources; the check fails a production id or a missing id                                                           |
| Durable Objects, Containers                                                                   | Yes, a new namespace per Preview                      | Nothing needed                                                                                                                       |
| Routes, custom domains, cron triggers                                                         | No: production only                                   | Previews on the preview-only host. Cron code is tested with unit tests and `wrangler dev --test-scheduled`, never against production |
| Queue **consumers**                                                                           | No: the consumer is the production Worker (_confirm_) | A Preview only produces to a `<app>-preview` queue; test consumer logic locally                                                      |
| Service bindings                                                                              | No: they call the target's production deployment      | Fail by default; a named exception needs Kai on the PR                                                                               |
| Workflows bindings                                                                            | No: the existing (production) Workflows               | Fail in the `previews` block; test with `wrangler dev`                                                                               |
| Secrets Store secrets                                                                         | No: account-wide store                                | Fail in the `previews` block; use Previews Base secrets                                                                              |
| Workers AI, Browser Rendering, Email Sending                                                  | Account-wide, billed or outward                       | AI/Browser only with a cost note on the PR; email only to `xfour-test-inbox`                                                         |
| Access app, CI service token                                                                  | One for all Previews                                  | The shared app `all_preview_workers` (Kai)                                                                                           |

### Read the Previews back

```sh
npm run worker:verify -- --previews         # needs CLOUDFLARE_API_TOKEN
npm run worker:verify -- --previews --print # the request, no network
```

**In an agent run** `CLOUDFLARE_API_TOKEN` is not in the shell: it is an `access` secret
([XFO-4135](/XFO/issues/XFO-4135)). Give it to the one command with the helper, where
`<key>` is the `key` column of `GET /api/agents/me/secrets`:

```sh
bash /paperclip/instances/default/skills/c7593891-3832-4d3f-847f-3225820beb3e/secret-hygiene/scripts/with-secret.sh \
  CLOUDFLARE_API_TOKEN=<key> -- npm run worker:verify -- --previews
```

The same goes for any `wrangler` command or Cloudflare API call you make. Never `curl` a
secret's `/value` yourself. The account id is not a secret: it is `account_id` in the Worker
config. CI is unchanged (GitHub Actions secrets).

It reads `GET /accounts/{account}/workers/scripts/{name}/subdomain`, which
must say `enabled = false` and `previews_enabled = false`, and
`GET /accounts/{account}/workers/workers/{name}`
(`previews_base_config.env`, the call `wrangler preview base-config` makes) and
compares it with the file: the secret names
are the ones on `secrets.preview` (an extra or a missing one is a mismatch),
the var names are the ones in `[previews.vars]`, no data binding has a
production id of the file, and there is no `service`, `secrets_store_secret`
or `workflow` binding. It prints counts and names, never a value. Exit 1: a
mismatch. Exit 2: it could not read. Both stop the release.

### First deploy of a new Worker

A Preview has no URL until the production Worker exists. The preview-only
host, `<worker>-previews.xfour.co.uk`, comes from the `routes` in a
`wrangler deploy`, which only the `main` job runs (`worker-deploy.yml`).
`wrangler preview` does not create it.

So for a **new** Worker:

1. The PR `Preview` job uploads the Preview, finds no URL, sees that the
   production Worker is not deployed (`wrangler deployments list` says it does
   not exist), prints a `::warning::` with the host names Wrangler returned,
   skips the smoke test and passes. Nobody can reach that Preview, so this is
   safe.
2. The first merge to `main` runs `wrangler deploy`. It creates the production
   Worker, its custom domain and the preview-only host.
3. From then on every PR Preview gets `pr-<n>.<worker>-previews.xfour.co.uk`,
   and the smoke test must pass: 200 with the Access service token, 302
   without. If the production Worker exists and the URL is still missing, the
   job **fails**.

The pilot [XFO-2849](/XFO/issues/XFO-2849) is the first live proof of the
smoke test.

The Worker has its own dependencies (`backend/package.json`: Hono, jose). Both
workflows install them with `npm ci --ignore-scripts` from `backend/package-lock.json`
(no install scripts: these jobs hold the Cloudflare token), and `worker-deploy.yml`
applies `backend/migrations` to the production D1 before it deploys. A Preview's
database (`<app>-preview`) is migrated by `npm run new-app` when it is made; a new
migration on a PR has to be applied to it by hand until a Preview job does it.

### Moving an old dev Worker

Old Workers that are still deployed are on `LEGACY_NON_PROD` in
`scripts/worker-config.mjs` (owner: Kai - Security; each entry has its task
and when it goes: `xfour-id-test` XFO-2851, by 2027-03-31; `skilegs-api-staging`
XFO-2849, `x4-website-preview` XFO-2850, `chore-chart-api-dev` and
`xfour-id-demo-test` XFO-2851, each by 2027-01-31). They keep the rules of a dev or preview Worker, below,
until they are moved to a Preview of the production Worker. Do not add a name
to the list to make a check pass.

## Rules for the old dev and preview Workers (legacy, on `LEGACY_NON_PROD` only)

|                        | Production                                 | Dev                                      |
| ---------------------- | ------------------------------------------ | ---------------------------------------- |
| Name                   | any name that does not end as on the right | ends in `-dev`, `-staging` or `-test`    |
| `workers_dev`          | `false`                                    | `true`                                   |
| `preview_urls`         | `false`                                    | `false`                                  |
| Address                | a custom domain (`custom_domain = true`)   | `workers.dev`                            |
| `routes`               | the custom domain                          | its own line; `routes = []` for none     |
| D1, KV, R2, Hyperdrive | the production ones                        | its own; never a production id or bucket |

**No request logs** ([XFO-2061](/XFO/issues/XFO-2061)): a production or dev Worker writes its own `observability` block with `enabled = false`, only the keys `worker:check` knows (`issues` is not one), no `logs`/`traces` part on, no destination, no `logpush = true` and no tail consumers; Workers Logs keep the IP address, place and user agent of every request, outside the EU. It also writes no `unsafe` with a value, at the top level or in its own env block (rule 6, [XFO-2106](/XFO/issues/XFO-2106)): `unsafe` can set the same upload settings. Only `unsafe = {}` passes; if an app needs `unsafe`, ask Kai - Security on a task.
If an app needs logs, ask Kai - Security on a task; do not edit the list in `scripts/worker-config.mjs`.

Both lines are written out at the top level **and** in every `[env.*]` block.
An env block inherits the two values when they are missing; we write them so
that the file says what the Worker does.

A third kind, **preview** (a name that ends in `-preview`), is the one
exception to `preview_urls = false`. It is legacy too: no new one is allowed.
It has its own part: [Preview Workers](#preview-workers).

`routes` is inherited in the same way, and that one bites: a dev block with no
`routes` line gets the production custom domain, and the next
`deploy --env dev` moves that domain to the dev Worker. A dev block always has
its own `routes` line. A copied line does the same, so `worker:check` also
fails when a dev or preview Worker writes a route pattern that a production
Worker in the same file writes (the same text; it does not work out
wildcards). In TOML, write a route with one quote and plain keys: an escape,
a `"""` or `'''` string, or a quoted key (`"pattern" = ...`) fails the check,
because each can write the same address with other text. The same holds for
the id of a data store (`d1_databases`, `kv_namespaces`, `r2_buckets`,
`hyperdrive`): write `database_id = "..."` with a plain key, one quote and no
backslash, or the check stops, because it cannot tell if a dev Worker shares
the production store. If a Hyperdrive `localConnectionString` has a
backslash, take the line out and set
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>` in the environment.

Three more rules hold for the id of a data store
([XFO-1839](/XFO/issues/XFO-1839)):

- **A D1 binding with `database_name` has `database_id` too**, in every
  Worker of the file. With a name and no id (or an empty one), Wrangler binds
  the database that has this name, and for a copied dev block that is the
  production one. Write the `database_id` line, or take `database_name` out
  to get a new database for this Worker. A binding with `binding` only passes.
- **A preview id is never a production id.** `preview_database_id` (D1),
  `preview_id` (KV) and `preview_bucket_name` (R2), in any Worker of the file,
  must not be the id of a production store of the same kind: Wrangler uses
  the preview id when it runs the Worker for development.
- **Ids are compared in lower case, with the white space at the ends taken
  off**, so `AB12CD` in a dev block is the production `ab12cd`. The message
  prints the id as it is written.

The kind comes from the **name only**. A Worker whose name ends in `-dev`,
`-staging` or `-test` may be on `workers.dev`, and one whose name ends in
`-preview` may have both public addresses, so **never give a production
Worker a name with one of these endings**. `worker:check` prints the name and
kind of each Worker it passed. Read that line in every PR that changes a
Wrangler config:

```
ok    backend/wrangler.toml  (app-starter-api: production; required: 0 vars, 0 secrets; previews block: 3 vars, 0 secrets)
```

A name has only lowercase letters, digits, `-` and `_`. Any other name fails
the check, also the name an env block gets when it writes none
(`<top name>-<env>`), so the `ok` line cannot be made to read as something
else ([XFO-1821](/XFO/issues/XFO-1821)).

`npm run worker:check` holds these rules for every `wrangler.toml`,
`wrangler.json` and `wrangler.jsonc` in the repo, and for a config with a
longer name such as `wrangler.production.toml` (one you deploy with
`--config`). The file name is matched in any case (`Wrangler.toml` too). A
config file name has only letters, digits, `.`, `_` and `-`: a file with any
other character in its name (a space, a bracket) is found and **fails**,
because the name is on the `ok` line. Rename it. The whole path is on that
line, so `worker:check` holds the same rule on each directory in it: a
config under a directory such as `app/(tabs)/` fails. Rename the directory
or move the file ([XFO-1832](/XFO/issues/XFO-1832)). `worker:verify --config
<path>` does not have the directory rule. The check
runs in the PR gate
(the shared `quality.yml`) and in `npm run ci`, needs no credentials, and passes when
the repo has no Worker.

The longer-name rule takes every `wrangler.<anything>.toml`, `.json` and
`.jsonc` for a config. A file such as `wrangler.schema.json` that is not one
fails the check (`no name`). That is on purpose: the check does not guess.
Give such a file another name.

A config that the check cannot read in the same way as Wrangler **fails**
(`cannot read the config`); the check does not try to read it as Wrangler
would ([XFO-1832](/XFO/issues/XFO-1832)). Two cases: a `//` comment (JSON) or
a `#` comment (TOML) that has a carriage return with no line feed after it,
or the character U+2028 or U+2029; and a key named `__proto__` in any object
of a JSON config. A file with Windows line ends (CR LF) is fine, and gives
the result of the same file with LF line ends.

Two more cases, in TOML ([XFO-1839](/XFO/issues/XFO-1839)). An env block
written with two brackets, `[[env.dev]]` or `[[env]]`, fails: Wrangler reads
none of the keys in such a block, so the dev Worker gets the top-level
routes. Write `[env.dev]` with one bracket (`[[env.dev.d1_databases]]` and
every other longer path stay as they are). A table header or a key (plain,
dotted or quoted, also in an inline table) with a part named `__proto__`
fails, as it does in JSON. A `"""` or `'''` string with a quote just before the
three that close it fails too: TOML allows it, but the check and Wrangler
would then read other text as config. Take the quote out.

### Preview Workers (legacy: no new one)

A Worker whose name ends in `-preview` fails `worker:check` unless it is on
`LEGACY_NON_PROD`. Use the `previews` block above. The rules below hold for
an old one that is still deployed.

**A public preview address is allowed only where the code has no secret and
no data store.** `preview_urls = false` stays the rule for every production
and dev Worker ([XFO-1810](/XFO/issues/XFO-1810),
[XFO-1815](/XFO/issues/XFO-1815)).

A site that wants a public address for each branch gets a second Worker for
it, with a name that ends in `-preview` (`[env.preview]` under
`name = "x-site"` deploys as `x-site-preview`). Never turn preview URLs on
for the production Worker instead: its old versions keep its secrets.

|                               | Preview                                                   |
| ----------------------------- | --------------------------------------------------------- |
| Name                          | ends in `-preview`                                        |
| `workers_dev`, `preview_urls` | both written out; `true` is allowed for both              |
| Address                       | `workers.dev` and preview URLs; it needs no custom domain |
| `routes`                      | its own line when the top level has routes; `routes = []` |
| Bindings                      | static assets (`assets`) and plain `vars`. Nothing else   |
| Secrets                       | none. Never `wrangler secret put --env preview`           |

`worker:check` holds the bindings rule as an **allow-list of keys**
(`PREVIEW_KEYS` in `scripts/worker-config.mjs`): settings such as `main`,
`compatibility_date`, `build` and `observability`, then `assets` and `vars`.
Every other key fails when it has a value: D1, KV, R2, Hyperdrive, services,
Durable Objects, queues, cron triggers, and a binding type that does not
exist yet. Do not add a key to that list without Kai - Security.

An empty value is fine, and for an env block it is often needed. Wrangler
carries some top-level keys into an env block (`triggers` is one: without
`"triggers": { "crons": [] }` the preview runs the production cron). The
check keeps no list of which keys those are. When the top level has a key
that is outside the allow-list, the preview block **writes that key empty**:

```jsonc
"preview": {
  "name": "x-site-preview",
  "workers_dev": true,
  "preview_urls": true,
  "routes": [],
  "assets": { "directory": "./dist", "binding": "ASSETS" },
  "kv_namespaces": [],
  "triggers": { "crons": [] },
  "vars": { "X_PREVIEW": "1" }
}
```

A key with one plain value (`logpush = true`, `tsconfig = "..."`) has no
empty form, and any value for it in the preview block fails the allow-list.
When the top level has such a key, put the preview Worker in a config file
of its own (`wrangler.preview.toml` or `wrangler.preview.jsonc`, deployed
with `--config`). `worker:check` reads that file too. Do not take the check
out of the repo.

**A preview Worker is a new Worker.** Create it under a new `-preview` name.
Never rename or switch a Worker to preview when it has had a secret or a
data store in any earlier version. `worker:check` and `worker:verify` see
only what the Worker has now, and a preview URL also serves its old
versions: those keep the secret or the binding, and they become public.

A var is public on a preview Worker. Put nothing in `vars` that you would
not put on the website.

The config cannot show a secret, so `worker:verify -- --env preview` makes a
second read: `GET /accounts/{account}/workers/scripts/{name}/secrets` must
return an empty list. A secret there is a MISMATCH (exit 1). The output has
the count only, not the names. `--print` shows every request. To fix it,
delete the secret from the preview Worker, read back again, and tell Kai on
a task: the secret was within reach of a public address, so it may need a
new value.

The config cannot show a binding that was added in the dashboard either, so
it makes a third read: every item in `result.bindings` of
`GET /accounts/{account}/workers/scripts/{name}/settings` must have the type
`assets`, `plain_text` or `json`; any other type is a MISMATCH (exit 1), and
the output has the count and the types only, not the names. Run it after a
deploy to 100%: during a gradual rollout the read may not show an older
version that still gets traffic.

### Cloudflare Pages

A config with `pages_build_output_dir` at the top level is a Pages project,
not a Worker. The two lines above do not exist there, so `worker:check`
prints `skip  <file> (Pages project)` and `worker:verify` refuses the file
(exit 2).

The skip is not a way round the check. A Pages preview deployment is public
and old ones stay up, so a binding in a Pages config can reach production the
same way a preview URL does. A Pages config is skipped only when **every key
with a value**, at the top level and in each env block, is on this allow-list
(`PAGES_KEYS` in `scripts/worker-config.mjs`,
[XFO-1821](/XFO/issues/XFO-1821)):

`name`, `pages_build_output_dir`, `compatibility_date`,
`compatibility_flags`, `vars`, `send_metrics`, `$schema`

The top-level `env` is read as the env blocks, so it is not a key and not on
the list. An `env` inside an env block fails
([XFO-1832](/XFO/issues/XFO-1832)).

A Pages config **fails** when:

- it also has `main`, in any block. A config is a Worker or a Pages project,
  not both.
- it has a D1, KV, R2 or Hyperdrive binding, in any block. A Pages project
  with a data store has no rule yet: ask Kai on a task.
- it has any other key that is not on the allow-list, in any block: a
  service binding, a Durable Object, `assets`, `site`, a queue, a binding
  type that does not exist yet. The message names the key. There is no rule
  for it yet: ask Kai on a task. Do not add a key to the list without Kai -
  Security.

An empty value (`r2_buckets = []`) is fine, as for a preview Worker. A var
is public in a Pages preview deployment: put nothing in `vars` that you would
not put on the website.

## Required settings

A Worker can go live without a var or secret it needs, and code that treats the
setting as optional then skips a step we promise users (delete, revoke, push).
This happened on Ski Legs (XFO-942) and on `xfour-id` (XFO-1972: three Apple key
secrets and a hook URL missing). So each Worker says which names it needs, and
two checks fail when one is missing ([XFO-1978](/XFO/issues/XFO-1978),
[XFO-1984](/XFO/issues/XFO-1984)). **Names only. Never a value, here or in any
output.**

| Kind    | Where the names are                                                   | Why there                                              |
| ------- | --------------------------------------------------------------------- | ------------------------------------------------------ |
| Secrets | `secrets = { required = ["NAME", ...] }` in the Wrangler config       | Wrangler 4 refuses `wrangler deploy` if one is not set |
| Vars    | `"vars": ["NAME", ...]` in `worker-required.json`, next to the config | Wrangler has no key for a required var                 |

```toml
# backend/wrangler.toml
secrets = { required = ["APPLE_KEY_ID", "APPLE_KEY"] }   # `required = []` says "none"
vars = { HOOK_URL = "https://hooks.example.com/x" }
```

`backend/worker-required.json` is plain JSON, so it cannot hold a comment.
`"production"` is the top level:

```json
{ "production": { "vars": ["HOOK_URL"] }, "dev": { "vars": [] } }
```

Rules:

- Names match `/^[A-Za-z_][A-Za-z0-9_]*$/`. Anything else fails, so most
  pasted values cannot reach the output. A value made only of letters, digits
  and `_` passes the name rule and prints as a "missing name". The control for
  such a value is secret scanning, not this rule.
- `secrets` is not inherited into an env block, and nor is `vars`: each block
  writes its own list.
- The top level and each production env block must have `secrets.required` and
  a list entry. A dev block does not need either; what it does write is
  checked, and a plain var it lists must be in its own `vars`. A preview Worker
  has neither.
- Once `secrets` is in the config, `wrangler dev` loads only the listed names
  from `.dev.vars`. So the list must be complete, and `required = []` means
  local dev loads no secrets.
- If an env block is named `production`, it keeps that key in the list file
  and the top level is `top-level`.
- A config used with `--config` has its own list: `wrangler.production.toml`
  has `worker-required.production.json`.

`worker:check` (PR gate) fails when: the list file or a `production` entry is
missing; `secrets.required` is missing; a listed var is not a key in that
block's `vars`; a secret is also a key in `vars`, or a name is both var and
secret; the file names an env the config does not have; a `secrets` key is in
the list file (secrets live in the config).

`worker:verify` (after each deploy) reads `GET .../scripts/{name}/secrets` and
`GET .../scripts/{name}/settings` and exits 1 when a required secret is not in
the secrets list, or a required var is not a `plain_text` or `json` binding. It
prints the missing names only, never a value and never the names that are
there. With no list file it exits 2. `--print` shows both requests and the
expected names for the no-token path. Workers Scripts Read is enough.

**On a FAIL:** a missing secret: `npx wrangler@4 secret put NAME` on the right
Worker (`--env <name>` for an env block), then run `worker:verify` again. A
missing var: deploy again (a var comes from `vars` in the config), or take the
name off the list if the Worker does not need it. Ask the owner for a secret
value only through a task; never paste it.

## Test in a Preview, never with a production id or key

**Never upload a test version to the production Worker** (not with
`wrangler versions upload`, not with `wrangler deploy`, not through the API):
an uploaded version keeps its bindings, and one wrong setting makes it public.
Test in a Preview of the Worker. It has no production binding or secret, only
what the `previews` block gives it:

```sh
cd backend
npx wrangler@4 preview --name my-branch    # own code, URL and logs; test data only
```

Make its D1, KV and bucket separate resources and write their ids under
`[previews]`. `worker:check` fails if the block names a production id from the
same file.

## Deploy, then read back

A deploy is two steps. The second is not optional.

```sh
cd backend
npx wrangler@4 deploy && npm run worker:verify                      # production
npm run worker:verify -- --previews                                # the Previews settings
```

CI does both when a PR merges to `main`
(`.github/workflows/worker-deploy.yml`). A legacy dev Worker still uses
`npx wrangler@4 deploy --env <name> && npm run worker:verify -- --env <name>`.

`worker:verify` calls
`GET /accounts/{account}/workers/scripts/{name}/subdomain` and compares
`enabled` (`workers.dev`) and `previews_enabled` (preview URLs) with the
config. It also reads back the names in
[Required settings](#required-settings). For a [preview Worker](#preview-workers) it reads the secrets
list, which must be empty, and the deployed bindings, which must be static
assets and plain vars only. It needs `CLOUDFLARE_API_TOKEN` (Workers Scripts Read is enough) and
the account id from `CLOUDFLARE_ACCOUNT_ID` or `account_id` in the config (the Worker config
has it; an agent run needs only the token, through the helper above).

An account id is 32 hexadecimal characters (`0-9`, `a-f`, lowercase). It
goes into the address of the read-back, so `worker:check` fails any other
`account_id` in a config, and `worker:verify` exits 2 and reads nothing back
when `CLOUDFLARE_ACCOUNT_ID` has any other value
([XFO-1832](/XFO/issues/XFO-1832)).

| Exit | Meaning                                                                   | What to do            |
| ---- | ------------------------------------------------------------------------- | --------------------- |
| 0    | Cloudflare has the values in the config                                   | Carry on              |
| 1    | A value differs, or a preview Worker has a secret or a binding it may not | **The release stops** |
| 2    | The read-back did not run (no token, API error, an option it cannot read) | **The release stops** |

**No token** (an agent that deploys through the Cloudflare connector): run
`npm run worker:verify -- --print`. It prints the request and the expected
result (three requests for a preview Worker). Make each `GET` through the
connector, compare the values, and
put the result in the task comment. A deploy with no read-back in the comment
is not done.

The same read-back comes after any change made in the dashboard or through
the API, and after the first deploy of a new Worker.

### When the read-back differs

1. Set it right: `POST` the same path with
   `{"enabled": <workers_dev>, "previews_enabled": false}`, or deploy again
   with the fixed config.
2. Read back again. Both values must match.
3. If preview URLs were on for a production Worker for any length of time,
   tell Kai on a task: old versions may have been reachable, and Kai decides
   what to check.

## New Worker checklist

1. `npm run rename` has set the names in `backend/wrangler.toml`. Set
   `account_id` and the custom domain.
2. Make the production and the preview resources as separate ones
   (`<app>-preview`, test data only). Put the preview ids under `[previews]`.
   No `-dev` Worker, no `[env.dev]`. `npm run new-app` does this for D1 and R2,
   in the EU, and fills the ids in (see [BACKEND.md](BACKEND.md)).
3. Secrets go in with `wrangler secret put`, per Worker. Never in the repo.
   List each secret name in `secrets.required`, and each plain var name in
   `worker-required.json` (see [Required settings](#required-settings)). `{ "production": { "vars": [] } }`
   with `required = []` says "needs nothing", and is the only way to say it.
4. First deploy of each Worker, then `worker:verify` for each. A new Worker is
   where the default bites: check it before you send a request to it.
