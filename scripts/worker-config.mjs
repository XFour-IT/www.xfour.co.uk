#!/usr/bin/env node
/**
 * Keeps a Cloudflare Worker off the public `workers.dev` addresses unless its
 * Wrangler config says so, and proves it after each deploy (XFO-1800).
 *
 *   npm run worker:check                    # every Wrangler config in the repo
 *   npm run worker:verify                   # read the deployed setting back
 *   npm run worker:verify -- --env dev
 *   npm run worker:verify -- --print        # expected values only, no network
 *
 * Why: Cloudflare turns `workers.dev` and preview URLs ON for a new Worker.
 * A preview URL serves any uploaded version, old ones too, with the live
 * bindings. A Ski Legs test version stayed open on a preview address with the
 * production database (XFO-1789), and 10 of our 15 Workers had the default on
 * (XFO-1796). A missing line in the config is the same as "on".
 *
 * `check` reads every `wrangler.toml` / `wrangler.json` / `wrangler.jsonc`,
 * and every `wrangler.<anything>.toml` / `.json` / `.jsonc` (a config used
 * with `wrangler deploy --config`), and fails when:
 *
 *   - `workers_dev` or `preview_urls` is not written out, at the top level
 *     and in every `[env.*]` block (an env block inherits silently; we want
 *     to read the value, not work it out);
 *   - `preview_urls` is anything but `false`, on a production or dev Worker;
 *   - a production Worker has `workers_dev = true` or no custom domain route;
 *   - a dev block writes no `routes` of its own while the top level has some
 *     (Wrangler would hand it the production address);
 *   - a dev or preview Worker writes a route pattern that a production Worker
 *     in the same file also writes (a copied line takes the same address);
 *   - a dev Worker shares a D1 database, KV namespace, R2 bucket or
 *     Hyperdrive id with a production Worker in the same file. Ids are
 *     compared in lower case, with the white space at the ends taken off;
 *   - a preview id (`preview_database_id`, `preview_id`,
 *     `preview_bucket_name`), in any Worker, is the id of a production store;
 *   - a D1 binding writes `database_name` and no `database_id`, in any
 *     Worker: Wrangler then binds the database that has this name (XFO-1839);
 *   - a production or dev Worker can keep or send out a record of its
 *     requests (XFO-2061, see "Request logs" below);
 *   - a preview Worker has anything but static assets and plain `vars`
 *     (see below);
 *   - an `account_id` is not 32 hexadecimal characters (`verify` puts it in
 *     the API path);
 *   - the file can be read in another way by Wrangler's parser than by this
 *     one: a `//` or `#` comment with a carriage return that has no line feed
 *     after it, a `__proto__` key in a JSON or TOML config (XFO-1832), or an
 *     env block written with two brackets, `[[env.dev]]` (XFO-1839). The
 *     check does not try to read such a file as Wrangler would. It fails it.
 *
 * A Worker is dev when its deployed name ends in `-dev`, `-staging` or
 * `-test`. Every other name is production, so never give a production Worker
 * a name with one of these endings. `[env.dev]` under `name = "x-api"`
 * deploys as `x-api-dev`, as Wrangler names it. The kind comes from the name
 * only, so the `ok` line prints the name and kind of each Worker: read it.
 * That line must stay true, so a deployed name that is not a plain Worker
 * name (lowercase letters, digits, `-`, `_`) fails, and nothing a config
 * holds can start a new line in the output (XFO-1821). The path is on that
 * line too: the file name, and in `check` each directory name, has only
 * letters, digits, `.`, `_` and `-` (XFO-1832).
 *
 * A Worker is preview when its deployed name ends in `-preview` (XFO-1815).
 * It is the one place where `workers_dev = true` and `preview_urls = true`
 * are both allowed, because it has nothing to protect: a public preview
 * address is allowed only where the code has no secret and no data store.
 * So a preview Worker may write only the keys in `PREVIEW_KEYS` (settings,
 * `assets`, `vars`). Every other key must be empty, in its own block and,
 * for an env block, at the top level unless the block writes it empty
 * itself. That is an allow-list: a binding type nobody thought of fails too.
 * It still writes both lines, and its own `routes` line when the top level
 * has routes.
 *
 * Request logs (XFO-2061). Workers Logs keep the IP address, the place and
 * the user agent of every request, and not in the EU. So a production or dev
 * Worker passes only when its config says that nothing about a request is
 * kept or sent out. The rule is the one in `tests/production-logs.test.ts` in
 * xfour-id (XFO-1993), with `enabled = false` required:
 *
 *   - each Worker writes its own `observability` block (an env block too, not
 *     the top-level one), and `enabled = false` in it;
 *   - every key in the block is in `OBSERVABILITY_KEYS`, with the right type
 *     of value. Any other key fails, `issues` (Workers Issues) too: ask Kai -
 *     Security, do not add it to the list;
 *   - `logs.enabled` and `traces.enabled` are not true, and
 *     `logs.destinations` and `traces.destinations` are empty or not written;
 *   - `logpush` is not true (an env block gets it from the top level), and
 *     `tail_consumers` and `streaming_tail_consumers` are empty or not
 *     written.
 *
 * A preview Worker has its own allow-list (below); this rule is not held on it.
 *
 * A config with a top-level `pages_build_output_dir` is a Cloudflare Pages
 * project, not a Worker. The Worker keys do not exist there, so `check`
 * prints `skip` for it and `verify` refuses it (XFO-1810). The skip is not a
 * way round the check: a Pages config that also has `main`, or any D1, KV,
 * R2 or Hyperdrive binding, fails. Wrangler is not the control here; it has
 * a path that deploys such a file. The skip is an allow-list too (XFO-1821):
 * a Pages config is skipped only when every key with a value is in
 * `PAGES_KEYS`. A Pages preview deployment is public and old ones stay up,
 * so a service or Durable Object binding there reaches the production Worker
 * the same way a preview URL does.
 *
 * One Worker per app (XFO-2844). A name, or an `[env.*]` block, that ends in
 * `-dev`, `-staging`, `-test` or `-preview` fails, unless it is on
 * `LEGACY_NON_PROD` (old Workers, Kai - Security owns the list; they keep the
 * dev and preview rules above until moved). Development goes to a Worker
 * Preview: the `previews` block (`[previews.vars]` ...) is checked for its own
 * data ids (never a production id of the file), no `services`, `workflows` or
 * `secrets_store_secrets`, no routes or triggers, `observability` off,
 * `APP_ENV = "preview"` and the Access vars, and `secrets.preview` (names).
 * `preview_urls = true` fails everywhere; a route with `previews_enabled = true`
 * needs `enabled = false` (a preview-only host). The check also fails any
 * workflow or `package.json` script that promotes a Preview or uploads a
 * version (`wrangler versions deploy|upload`, `--preview-alias`, `rollback`),
 * and a `wrangler deploy` outside a workflow that runs only on push to `main`.
 * `verify --previews` reads the Previews Base config back (names and counts).
 * `preview-secrets` prints the `secrets.preview` names for CI.
 *
 * `verify` calls `GET /accounts/{account}/workers/scripts/{name}/subdomain`
 * and compares `enabled` and `previews_enabled` with the config. A difference
 * exits 1. A read-back that could not run (no token, API error) exits 2. Both
 * stop the release. For a preview Worker it makes one more read,
 * `GET .../scripts/{name}/secrets`, which must return an empty list: a
 * secret there is a mismatch (exit 1), and a third,
 * `GET .../scripts/{name}/settings`: every item in `result.bindings` must
 * have a type in `PREVIEW_BINDING_TYPES`. That read sees a binding added in
 * the dashboard, which the config cannot show (XFO-1826). An option it cannot
 * place (`--env` with no value, a misspelt option) exits 2 and reads nothing
 * back, because the fallback would be the production Worker (XFO-1804). The
 * account id goes into the API path as it is, so a `CLOUDFLARE_ACCOUNT_ID`
 * that is not 32 hexadecimal characters exits 2 as well (XFO-1832).
 *
 * No dependencies, so a repo that is not cut from the starter can copy this
 * one file. The TOML reader below covers what a Wrangler config uses. It
 * stops with an error on anything it cannot place, it never guesses. A route
 * and the id of a data store are compared as text, so it reads them only in
 * the plain form (a plain key, one quote, no backslash) and stops on every
 * other form (XFO-1826, XFO-1830).
 *
 * The output goes to the CI log, so a message never prints the text of a
 * line or of a value that the check could not read: it gives the line number
 * and the key (XFO-1840). What a message does print from a config: a key, a
 * table header that the check could read (brackets and a name, nothing after
 * it), the name of an env block, a Worker name, an `account_id`, a
 * route pattern, and the id of a store that a dev Worker shares with
 * production. In a `[define]` or `[alias]` table any key passes, and the
 * check reads nothing from it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// `wrangler.toml`, and `wrangler.production.toml` for `deploy --config`.
// Any case: on a Mac or Windows disk Wrangler opens `Wrangler.toml` as
// `wrangler.toml`, so the check must find it too (XFO-1821).
// The pattern stays loose on purpose: a file that is not found is not checked.
const CONFIG_NAME = /^wrangler\.(.+\.)?(toml|json|jsonc)$/i;
// A found file with any other character in its name fails. The name is on the
// `ok` line, and `wrangler.toml  (prod-api: dev) .toml` reads there as another
// file and another Worker (XFO-1821).
// In `check` each directory in the printed path has the same rule: a
// directory named `x.toml  (prod-api: production) ` did the same (XFO-1832).
const FILE_NAME = /^[A-Za-z0-9._-]+$/;
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.expo',
  '.wrangler',
  'dist',
  'ios',
  'android',
  'coverage',
]);
// The name of a var or a secret in a required list (XFO-1984). The same
// reason as the Worker name rule (XFO-1821): a name is printed, and a name
// with a new line or a `:` could fake a line of the output.
const SETTING_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DEV_NAME = /-(dev|staging|test)$/;
const PREVIEW_NAME = /-preview$/;
/**
 * One Worker per app (XFO-2844, owner rule XFO-396). A name, or an `[env.*]`
 * block, that ends in `-dev`, `-staging`, `-test` or `-preview` is a new
 * non-production Worker and fails. Development goes to a Worker Preview of the
 * one Worker: the `previews` block, `wrangler preview --name <branch>`.
 *
 * The names below are the old Workers that are still deployed. They keep the
 * rules of a dev (or preview) Worker until they are moved. The list is owned
 * by Kai - Security: do not add a name to make a check pass. Each entry has the
 * task that moves it, and when it must go.
 */
const LEGACY_NON_PROD = new Map([
  [
    'xfour-id-test',
    {
      task: 'XFO-2851',
      removeBy: '2027-03-31',
      note: '2 weeks after XFO-1404 closes at the latest',
    },
  ],
  // Until each repo moves to a Preview (a repo that copies this check before
  // its move would fail on day one). Each one goes by 2027-01-31.
  ['skilegs-api-staging', { task: 'XFO-2849', removeBy: '2027-01-31' }],
  ['x4-website-preview', { task: 'XFO-2850', removeBy: '2027-01-31' }],
  ['chore-chart-api-dev', { task: 'XFO-2851', removeBy: '2027-01-31' }],
  ['xfour-id-demo-test', { task: 'XFO-2851', removeBy: '2027-01-31' }],
]);
/** Is this a name on the legacy list? The one place the list is read (tests patch this line). */
const isLegacy = (name) => LEGACY_NON_PROD.has(name);
const PREVIEWS_REQUIRED_VARS = ['APP_ENV', 'ACCESS_TEAM_DOMAIN', 'ACCESS_AUD'];
/** Keys that make a Preview reach production, or run on a schedule or address of its own. */
const PREVIEWS_FORBIDDEN_KEYS = [
  ['services', 'a service binding calls the production deployment of the bound Worker'],
  ['secrets_store_secrets', 'a Secrets Store binding reads a shared secret'],
  ['workflows', 'a Workflow binding uses the existing (production) Workflows'],
  ['routes', 'a route takes the production address'],
  ['route', 'a route takes the production address'],
  ['triggers', 'a cron trigger stays on production'],
];
/**
 * Every key a preview Worker may write with a value (XFO-1815). `assets` and
 * `vars` are the only two that give the code something at run time; the rest
 * are settings that bind nothing. Any other key must be empty. Do not add a
 * key here without Kai - Security: each one is a thing a public preview
 * address can then reach.
 */
const PREVIEW_KEYS = new Set([
  '$schema',
  'name',
  'account_id',
  'main',
  'compatibility_date',
  'compatibility_flags',
  'workers_dev',
  'preview_urls',
  'route',
  'routes',
  'build',
  'rules',
  'minify',
  'no_bundle',
  'upload_source_maps',
  'observability',
  'assets',
  'vars',
]);
/**
 * The binding types a deployed preview Worker may have, as the Cloudflare API
 * names them in `result.bindings[].type` (XFO-1826). They are the deployed
 * form of `assets` and `vars`: a string var is `plain_text`, any other var is
 * `json`. Every other type is a mismatch, a new one too. The same rule as for
 * `PREVIEW_KEYS`: do not add a type here without Kai - Security.
 */
const PREVIEW_BINDING_TYPES = new Set(['assets', 'plain_text', 'json']);
/**
 * Every key a Pages config may write with a value and still be skipped
 * (XFO-1821). Any other key with a value fails: a binding in a Pages project
 * has no rule yet. Do not add a key here without Kai - Security.
 * `env` is not here (XFO-1832): the top-level `env` is read as the env
 * blocks and is never a key, so `env` could only match an `env` inside an
 * env block, and that one would be skipped unread.
 */
const PAGES_KEYS = new Set([
  '$schema',
  'name',
  'pages_build_output_dir',
  'compatibility_date',
  'compatibility_flags',
  'vars',
  'send_metrics',
]);
/**
 * A deployed Worker name (XFO-1821). Wrangler's own rule for a written
 * `name` is `/^$|^[a-z0-9_][a-z0-9-_]*$/` (`isValidName`, workers-sdk
 * 41bacf7). This one is stricter in three places, on purpose:
 *   - an empty name fails;
 *   - it is held on the name an env block gets when it writes none
 *     (`<top>-<env>`). Wrangler does not check that one, and a JSON env key
 *     can be any text;
 *   - Wrangler takes any string with `--dispatch-namespace`. Not here.
 */
const WORKER_NAME = /^[a-z0-9_][a-z0-9_-]*$/;
/**
 * A Cloudflare account id (XFO-1832). `verify` puts it in the API path as it
 * is, so `ACC/workers/scripts/other-worker/subdomain?` read another Worker
 * back, and a new line in it wrote lines into the `--print` output.
 * Cloudflare's API spec is looser (`workers_identifier`: a string of up to 32
 * characters, no pattern; cloudflare/api-schemas, 27 Nov 2026). Every real id
 * is 32 lowercase hexadecimal characters, and that is the rule here.
 */
const ACCOUNT_ID = /^[0-9a-f]{32}$/;
/** What to say when `CLOUDFLARE_API_TOKEN` is not set (XFO-4165). The token is an `access`
 * secret: an agent run never has it in the shell, it gets it for one command from the helper
 * (secret-hygiene skill; `<key>` is the `key` column of `GET /api/agents/me/secrets`). */
const tokenNotSet = (command) =>
  'CLOUDFLARE_API_TOKEN is not set. In an agent run, give it to this command only:\n  ' +
  'bash /paperclip/instances/default/skills/c7593891-3832-4d3f-847f-3225820beb3e/secret-hygiene/scripts/with-secret.sh ' +
  `CLOUDFLARE_API_TOKEN=<key> -- ${command}\n` +
  'Elsewhere, set it in the environment.';
// Tables (TOML) or keys (JSON) whose `id` names a data store.
const ID_TABLES = new Set(['kv_namespaces', 'hyperdrive']);
// Every table or key that binds a data store, with an id or without one.
const STORE_KEYS = new Set(['d1_databases', 'kv_namespaces', 'r2_buckets', 'hyperdrive']);
/**
 * Stores that Cloudflare names by a key of their own (XFO-2844): the name of
 * an Analytics Engine dataset, a Vectorize index, a rate-limit namespace id or
 * a queue (`queues.producers`). A Preview must name its own, never a
 * production one, like D1, KV and R2. `queues` is the key of the table; its
 * items are in `producers`.
 */
const NAMED_STORES = {
  analytics_engine_datasets: 'dataset',
  vectorize: 'index_name',
  ratelimits: 'namespace_id',
  queues: 'queue',
};
/** The store and id key of an open table path inside a scope, or null. */
function namedStoreOf(rest) {
  if (rest[0] === 'queues') return rest[1] === 'producers' ? ['queues', 'queue'] : null;
  return Object.hasOwn(NAMED_STORES, rest[0]) ? [rest[0], NAMED_STORES[rest[0]]] : null;
}
/** The ids in the inline value of one of `NAMED_STORES` (plain strings only). */
function collectNamedIds(scope, key, raw) {
  const idKey = NAMED_STORES[key];
  if (key === 'queues' && !/producers/.test(raw)) return;
  if (tomlIsEmpty(raw)) return;
  scope.stores.add(key);
  const own = new RegExp(`(?<![A-Za-z0-9_-])${idKey}\\s*=\\s*("[^"\\\\]*"|'[^']*')`, 'g');
  for (const m of raw.matchAll(own)) noteId(scope, key, idKey, m[1].slice(1, -1));
}
/**
 * The keys that hold the id of a data store whatever table they are in, and
 * the store each one names. `id` and `preview_id` are not here: they name a
 * store only in a table of `ID_TABLES` (`preview_id` only in `kv_namespaces`).
 */
const ID_KEY_STORE = {
  database_id: 'd1_databases',
  preview_database_id: 'd1_databases',
  bucket_name: 'r2_buckets',
  preview_bucket_name: 'r2_buckets',
};
/**
 * The preview ids (XFO-1839). Wrangler uses one in place of the id when it
 * runs the Worker for development against Cloudflare (`wrangler dev` with a
 * remote binding, `wrangler kv ... --preview`, `wrangler d1 execute
 * --preview`): `convertConfigToBindings` with `usePreviewIds` in
 * `packages/workers-utils/src/binding-utils.ts` reads all three
 * (cloudflare/workers-sdk 41bacf7, 26 Nov 2026). So a preview id that is a
 * production id puts development traffic on the production store.
 */
const PREVIEW_ID_KEYS = new Set(['preview_database_id', 'preview_id', 'preview_bucket_name']);
/**
 * The only keys a production or dev `observability` block may hold, each with
 * the type of value it may have (XFO-2061). The same list as `KNOWN` in
 * xfour-id `tests/production-logs.test.ts` (XFO-1993), where a test reads
 * wrangler's config schema for the names. `issues` (Workers Issues) is in that
 * schema and is left out on purpose: Kai decided it is not allowed on a
 * production Worker. Do not add a key here to make the check pass. If an app
 * needs logs, ask Kai - Security on a task.
 */
const OBSERVABILITY_KEYS = {
  top: {
    enabled: 'boolean',
    head_sampling_rate: 'number',
    redact_query_string: 'boolean',
    logs: 'object',
    traces: 'object',
  },
  logs: {
    enabled: 'boolean',
    head_sampling_rate: 'number',
    invocation_logs: 'boolean',
    persist: 'boolean',
    destinations: 'array',
  },
  traces: {
    enabled: 'boolean',
    head_sampling_rate: 'number',
    persist: 'boolean',
    destinations: 'array',
  },
};
/**
 * The other ways a record of each request leaves the Worker (XFO-1988 in
 * xfour-id). Both are lists of Workers. Wrangler does not hand them from the
 * top level to an env block (config schema 4.166); `logpush` it does.
 */
const TAIL_KEYS = ['tail_consumers', 'streaming_tail_consumers'];

// ── Reading a config ─────────────────────────────────────────────────────────

/** One scope of a config: the top level, or one `[env.*]` block. */
function newScope() {
  return {
    name: undefined,
    account_id: undefined,
    workers_dev: undefined,
    preview_urls: undefined,
    customDomain: false,
    routesWritten: false,
    // The text of every route pattern written in this scope.
    routePatterns: new Set(),
    // One item for each route written as an object (XFO-2844):
    // `{ pattern, custom_domain, enabled, previews_enabled }`, each `undefined`
    // when it is not written. A string route has only a `pattern`.
    routeEntries: [],
    // Every data store id written in this scope: `{ store, key, text }`, the
    // text as it is written. `sameId` makes the form that is compared.
    ids: [],
    // One item for each D1 binding: does it write `database_name`, and does
    // it write a `database_id` that is not empty (XFO-1839)?
    d1: [],
    main: false,
    stores: new Set(),
    // Every key written in this scope: true when it has a value, false when
    // it is written empty (`[]`, `{}`, `{ crons = [] }`).
    keys: new Map(),
    // Keys whose value is one plain value (true, a string, a number). Such a
    // key has no empty form.
    scalars: new Set(),
    // The `observability` block of this scope as read, or undefined when the
    // scope does not write one (XFO-2061).
    observability: undefined,
    // `[observability...]` headers seen, to refuse one written twice.
    observabilityHeaders: new Set(),
    // `logpush` as written; undefined when it is not.
    logpush: undefined,
    // Each key of `TAIL_KEYS` this scope writes with anything but `[]`.
    tails: new Set(),
    // True when this scope writes `unsafe` with anything but `{}` (XFO-2106).
    unsafe: false,
    // The names of the plain vars written in this scope (XFO-1984). Only the
    // names; a value is never read or kept.
    vars: new Set(),
    // `secrets.required` of this scope (XFO-1984): `null` when it is not
    // written, else a list with one item for each entry: the text, or `null`
    // for an entry that is not a string. Wrangler does not inherit it.
    secrets: null,
    // Why `secrets` could not be read (a message with no config text), or null.
    secretsProblem: null,
    // `secrets.preview` (XFO-2844): the names of the secrets the Previews of
    // this Worker may have, `null` when it is not written. Top level only.
    previewSecrets: null,
    // The value of the var `APP_ENV`: a string, `undefined` when it is not
    // written, `null` when it is written in a form that is not read.
    appEnv: undefined,
  };
}

/** One data store id, kept as it is written. */
function noteId(scope, store, key, text) {
  scope.ids.push({ store, key, text: String(text) });
}

/**
 * The form of an id that is compared (XFO-1839): lower case, no white space
 * at the ends. `AB12CD` and `ab12cd ` can be one store, so they are one here.
 */
const sameId = (id) => `${id.store}:${id.text.trim().toLowerCase()}`;

/** A key is marked once it has a value; an empty write never unmarks it. */
function noteKey(scope, key, hasValue) {
  scope.keys.set(key, scope.keys.get(key) === true || hasValue);
}

// ── Required var and secret names (XFO-1984) ─────────────────────────────────

const KEY_PART_SRC = String.raw`"[^"]*"|'[^']*'|[A-Za-z0-9_-]+`;

/**
 * The parts of a TOML key, without their quotes: `A`, `"A.B"` and `a.b` give
 * `['A']`, `['A.B']` and `['a', 'b']`. A key written in any other way is not
 * read. No message prints the key.
 */
function tomlKeyParts(key) {
  const whole = new RegExp(`^(?:${KEY_PART_SRC})(?:\\.(?:${KEY_PART_SRC}))*$`);
  if (!whole.test(key)) {
    throw new Error(
      'cannot read a key under `vars` or `secrets`. Write it as a plain name, or in one pair ' +
        'of quotes',
    );
  }
  return key
    .match(new RegExp(KEY_PART_SRC, 'g'))
    .map((part) => (/^["']/.test(part) ? part.slice(1, -1) : part));
}

/**
 * The text of each string in a TOML list such as `["A", 'B']`, in the plain
 * form (one quote, no backslash). Anything else (a number, a nested list, two
 * strings with no comma, a `"""` string) is not read. Never guess.
 */
function tomlNameList(raw, what) {
  const fail = () =>
    new Error(
      `cannot read the value of \`${what}\`. Write it as a list of names in quotes, ` +
        '`["NAME", ...]`: one quote each, no backslash, nothing else in the list',
    );
  const list = /^\[([\s\S]*)\]$/.exec(raw.trim());
  if (!list) throw fail();
  const names = [];
  let rest = list[1].trim();
  while (rest !== '') {
    const item = /^("[^"\\]*"|'[^']*')\s*(?:,\s*|$)/.exec(rest);
    if (!item) throw fail();
    names.push(item[1].slice(1, -1));
    rest = rest.slice(item[0].length);
  }
  return names;
}

/**
 * The keys of an inline table: `{ A = "x", B = { c = 1 } }` gives `A` and
 * `B`. Only the names are kept: the check never reads a value of `vars`.
 */
function tomlInlineKeys(raw) {
  const text = raw.trim();
  if (text[0] !== '{') return [];
  if (/"""|'''/.test(text)) {
    throw new Error('cannot read `vars` written with """ or \'\'\'; write each value on one line');
  }
  const key = new RegExp(`(${KEY_PART_SRC})(?:\\.(?:${KEY_PART_SRC}))*\\s*=`, 'y');
  const names = [];
  let depth = 0;
  let expectKey = false;
  for (let i = 0; i < text.length;) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (expectKey && depth === 1 && ch !== '}') {
      key.lastIndex = i;
      const found = key.exec(text);
      if (!found) {
        throw new Error('cannot read a key in the `vars` table. Write it as `NAME = value`');
      }
      const first = found[1];
      names.push(/^["']/.test(first) ? first.slice(1, -1) : first);
      i = key.lastIndex;
      expectKey = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const str = ch === '"' ? /"(?:[^"\\]|\\.)*"/y : /'[^']*'/y;
      str.lastIndex = i;
      if (!str.exec(text)) throw new Error('cannot read a string in the `vars` table');
      i = str.lastIndex;
      continue;
    }
    if (ch === '{' || ch === '[') {
      depth++;
      if (depth === 1 && ch === '{') expectKey = true;
    } else if (ch === '}' || ch === ']') {
      depth--;
    } else if (ch === ',' && depth === 1) {
      expectKey = true;
    }
    i++;
  }
  return names;
}

function setSecrets(scope, names, key = 'required') {
  const field = key === 'preview' ? 'previewSecrets' : 'secrets';
  if (scope[field] !== null) throw new Error(`\`secrets.${key}\` is written twice`);
  scope[field] = names;
}

const ODD_SECRETS =
  'cannot read this `secrets` value. It has two keys, `required` and `preview`. Write ' +
  '`[secrets]` with `required = ["NAME", ...]` and `preview = ["NAME", ...]`';

/** `{ required = [...], preview = [...] }`: each key once, any order. Null when it is not that. */
function inlineSecretLists(raw) {
  const found = [];
  const rest = raw.replace(/\b(required|preview)\s*=\s*(\[[^\]]*\])/g, (all, key, list) => {
    found.push([key, list]);
    return '';
  });
  if (found.length === 0 || !/^\{[\s,]*\}$/.test(rest.trim())) return null;
  return found;
}

/**
 * The names of the plain vars, and `secrets.required`, from one `key = value`
 * line (XFO-1984). `rest` is the table path inside the scope, `[]` at the
 * top of a block. Wrangler reads `vars` and `secrets` as a table (`[vars]`),
 * as an inline table, or as dotted keys, and so does this.
 */
function readSettingNames(scope, rest, key, raw) {
  const inTable = rest[0] === 'vars' || rest[0] === 'secrets';
  const atTop = rest.length === 0 && /^["']?(vars|secrets)["']?(\.|$)/.test(key);
  if (!inTable && !atTop) return;
  const path = [...rest, ...tomlKeyParts(key)];
  if (path[0] === 'vars') {
    if (path.length === 1) {
      for (const name of tomlInlineKeys(raw)) scope.vars.add(name);
      // `APP_ENV = "preview"` inside an inline table: the one var whose value is read.
      const inline = /(?:^|[{,\s])APP_ENV\s*=\s*("[^"\\]*"|'[^']*')/.exec(raw);
      if (inline) scope.appEnv = inline[1].slice(1, -1);
      else if (scope.vars.has('APP_ENV')) scope.appEnv = null;
    } else {
      scope.vars.add(path[1]);
      if (path.length === 2 && path[1] === 'APP_ENV') {
        const value = /^"([^"\\]*)"$/.exec(raw.trim()) ?? /^'([^']*)'$/.exec(raw.trim());
        scope.appEnv = value ? value[1] : null;
      }
    }
    return;
  }
  if (path.length === 1) {
    if (/^\{\s*\}$/.test(raw.trim())) return;
    const inline = inlineSecretLists(raw.trim());
    if (!inline) throw new Error(ODD_SECRETS);
    for (const [name, list] of inline)
      setSecrets(scope, tomlNameList(list, `secrets.${name}`), name);
  } else if (path.length === 2 && (path[1] === 'required' || path[1] === 'preview')) {
    setSecrets(scope, tomlNameList(raw, `secrets.${path[1]}`), path[1]);
  } else {
    throw new Error(ODD_SECRETS);
  }
}

/** TOML: `[]`, `{}`, or an inline table or array of nothing but those. */
function tomlIsEmpty(raw) {
  return /^[[\]{}\s,]+$/.test(raw.replace(/[A-Za-z0-9_-]+\s*=/g, ''));
}

/** JSON: `[]`, `{}`, or an object or array of nothing but those. */
function jsonIsEmpty(value) {
  if (Array.isArray(value)) return value.every(jsonIsEmpty);
  if (value !== null && typeof value === 'object') return Object.values(value).every(jsonIsEmpty);
  return false;
}

/**
 * The index where the line comment that starts at `start` ends: the next line
 * feed, or the end of the text. Wrangler's parsers do not agree with that for
 * every file (XFO-1832). `jsonc-parser` ends a `//` comment at a carriage
 * return too, so it reads the text after a lone one as config, and this check
 * threw that text away: `// note<CR> "name": "x-api"` passed as the dev Worker
 * written before it. `smol-toml` refuses such a `#` comment today. U+2028 and
 * U+2029 are line ends for some parsers and versions. The check does not
 * depend on which: a comment with one of these in it cannot be read.
 * A carriage return with a line feed after it (a Windows line end) is fine.
 * `windowsEndsOut`: the caller took every Windows line end out of `text`, so
 * each carriage return that is left had no line feed after it.
 */
function lineCommentEnd(text, start, windowsEndsOut = false) {
  let i = start;
  while (i < text.length && text[i] !== '\n') {
    const ch = text[i];
    const loneReturn = ch === '\r' && (windowsEndsOut || text[i + 1] !== '\n');
    if (loneReturn || ch === '\u2028' || ch === '\u2029') {
      throw new Error(
        'a comment has a carriage return with no line feed after it, or the character ' +
          'U+2028 or U+2029. Wrangler can read the text after it as config. Take the ' +
          'character out, or take the comment out',
      );
    }
    i++;
  }
  return i;
}

/**
 * Comments out, and every statement on one line: a newline inside a string or
 * inside `[...]` / `{...}` becomes a space. String contents are kept. Each
 * statement comes with the number of the line it starts on.
 *
 * A Windows line end (CR LF) is read as a line feed, as TOML says, so the
 * file gives the result of the same file with LF line ends (XFO-1839). It is
 * done on the whole text first: every later step then sees the LF file. A
 * carriage return that is left had no line feed after it, and is read as it
 * was before: it fails in a comment, and it is kept as a character outside
 * one, where a line that holds it cannot be read.
 */
function tomlStatements(fileText) {
  const text = fileText.replace(/\r\n/g, '\n');
  const lines = [];
  let current = '';
  // Where the statement in `current` starts in `text`.
  let start = 0;
  let depth = 0;
  let quote = null; // '"', "'", '"""' or "'''"
  let i = 0;
  const push = (statement) => lines.push({ text: statement.trim(), start });
  while (i < text.length) {
    const ch = text[i];
    if (quote === null && current.trim() === '') start = i;
    if (quote !== null) {
      if (text.startsWith(quote, i)) {
        // TOML lets one or two quotes stand just before the closing three:
        // `'''a''''` is the text `a'`. This reader closes the string at the
        // first three, so the fourth quote would open a string that Wrangler
        // does not see, and from there the two read other text as config: a
        // `preview_urls = false` line that is inside a string for Wrangler
        // passed (review of PR #64, XFO-1842). Never guess: refuse.
        if (quote.length === 3 && text[i + 3] === quote[0]) {
          throw new Error(
            `a ${quote} string has a quote just before the ${quote} that closes it. ` +
              'Take the quote out, or write the string on one line with one quote',
          );
        }
        current += quote;
        i += quote.length;
        quote = null;
        continue;
      }
      if (ch === '\\' && quote.startsWith('"')) {
        current += ch + (text[i + 1] ?? '');
        i += 2;
        continue;
      }
      if (ch === '\n') {
        if (quote.length === 1) throw new Error('a string runs past the end of its line');
        current += ' ';
      } else {
        current += ch;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = text.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      current += quote;
      i += quote.length;
      continue;
    }
    if (ch === '#') {
      i = lineCommentEnd(text, i, true);
      continue;
    }
    if (ch === '\n') {
      if (depth > 0) {
        current += ' ';
      } else {
        push(current);
        current = '';
      }
      i++;
      continue;
    }
    // A `[` that opens a line is a table header, not an array.
    const isHeader = ch === '[' && depth === 0 && current.trim() === '';
    if (isHeader) {
      const end = text.indexOf('\n', i);
      const header = text.slice(i, end === -1 ? text.length : end);
      if (header.includes('#')) lineCommentEnd(text, i + header.indexOf('#'), true);
      push(header.replace(/#.*$/, ''));
      i = end === -1 ? text.length : end + 1;
      continue;
    }
    if (ch === '[' || ch === '{') depth++;
    if (ch === ']' || ch === '}') depth--;
    current += ch;
    i++;
  }
  if (quote !== null) throw new Error('a string is never closed');
  if (depth !== 0) throw new Error('a [ or { is never closed');
  push(current);
  // The line number is the only thing a message says about a line it cannot
  // read (XFO-1840), so each statement keeps the number of its first line.
  return lines
    .filter((line) => line.text !== '')
    .map((line) => ({
      text: line.text,
      line: text.slice(0, line.start).split('\n').length,
    }));
}

/**
 * What a message may say about a line that cannot be read (XFO-1840): the key
 * it starts with, never the text of the line. The line can hold a connection
 * string with a password, and the output of the check goes to the CI log,
 * which more people and tools read than the repo.
 *
 * The key is the letters, digits, `_`, `-` and `.` at the start of the line,
 * 40 at most, and only when `=` comes after them, or `:` and then a space or
 * a quote (`key: "text"`). Not "the text before `=`": a connection string can
 * hold `=`. A line that starts in any other way (a token or `user:password@`
 * on a line of its own, a longer word) is not named at all: its start can be
 * the secret. `parseToml` puts the line number before the
 * message.
 */
function unreadLine(line) {
  const key = /^([A-Za-z0-9_.-]{1,40})(?![A-Za-z0-9_.-])[ \t]*(?:=|:(?=[ \t"']))/.exec(line)?.[1];
  const what =
    key === undefined
      ? 'cannot read this line. It does not start with a key that has only letters, digits, ' +
        '`_`, `-` and `.`, with `=` after it. Write it as `key = value`'
      : `cannot read the line that starts with the key \`${key}\`. Write it as ` +
        `\`${key} = value\`, on one line, with \`=\``;
  return /[\r\u2028\u2029]/.test(line)
    ? `${what}. The line has a carriage return with no line feed after it, or the ` +
        'character U+2028 or U+2029: take the character out'
    : what;
}

/**
 * `true`, `false`, or the text of a string in the plain form. The message
 * names the key and never prints the value (XFO-1840): in `hyperdrive` an
 * `id` with no quotes was printed, and it can be a connection string.
 */
function tomlScalar(raw, key) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const quoted = /^"([^"\\]*)"$/.exec(raw) ?? /^'([^']*)'$/.exec(raw);
  if (quoted) return quoted[1];
  throw new Error(
    `cannot read the value of \`${key}\`. Write it as \`${key} = "..."\`: on one line, in ` +
      'one pair of quotes, with no backslash (or as true or false with no quotes)',
  );
}

const ROUTE_FIELDS = ['pattern', 'custom_domain', 'enabled', 'previews_enabled'];

/** `true`, `false` or the text of a string, from one value written in a route; else `null`. */
function routeValue(text) {
  const t = text.trim();
  if (t === 'true') return true;
  if (t === 'false') return false;
  const quoted = /^"([^"\\]*)"$/.exec(t) ?? /^'([^']*)'$/.exec(t);
  return quoted ? quoted[1] : null;
}

/**
 * The routes in the inline value of `route` / `routes` (XFO-2844): each
 * `{ ... }` is one object, a string alone is a route with only a pattern.
 * Never prints the value.
 */
function collectInlineRoutes(scope, raw) {
  const parts = raw.split(/("(?:[^"\\]|\\.)*"|'[^']*')/);
  let depth = 0;
  let entry = null;
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      // A string: a bare string route, or the value after `pattern =` and the like.
      if (depth === 0) scope.routeEntries.push({ pattern: parts[i].slice(1, -1) });
      continue;
    }
    for (const m of parts[i].matchAll(/[{}]|(?<![A-Za-z0-9_-])([A-Za-z_]+)\s*=\s*(true|false)?/g)) {
      if (m[0] === '{') {
        depth++;
        if (depth === 1) {
          entry = {};
          scope.routeEntries.push(entry);
        }
      } else if (m[0] === '}') {
        depth--;
        if (depth === 0) entry = null;
      } else if (entry !== null && depth === 1 && ROUTE_FIELDS.includes(m[1])) {
        if (m[2] !== undefined) entry[m[1]] = m[2] === 'true';
        else {
          // The value is a string: the next odd part.
          const after = parts[i + 1];
          const atEnd = parts[i].slice(m.index + m[0].length).trim() === '';
          if (atEnd && after !== undefined) entry[m[1]] = routeValue(after);
        }
      }
    }
  }
}

/**
 * The route patterns in the value of a `route` / `routes` line: each string
 * that stands alone (`"x.co.uk/*"`) or is the value of `pattern`.
 */
function collectInlinePatterns(scope, raw) {
  // TOML drops the newline after an opening """ or '''; this reader would
  // keep it as a space and store other text for the same address.
  if (/"""|'''/.test(raw)) {
    throw new Error('cannot read a route written with """ or \'\'\'; write it with one quote');
  }
  const strings = /(?:([A-Za-z0-9_-]+)\s*=\s*)?("(?:[^"\\]|\\.)*"|'[^']*')/g;
  for (const [, key, quoted] of raw.matchAll(strings)) {
    if (key !== undefined && key !== 'pattern') continue;
    // An escape can write the same address with other text. Never guess.
    if (quoted.includes('\\')) throw new Error(`cannot read the route pattern ${quoted}`);
    if (quoted.length > 2) scope.routePatterns.add(quoted.slice(1, -1));
  }
}

function collectInlineIds(scope, raw, key) {
  const anywhere =
    /\b(database_id|bucket_name|preview_database_id|preview_bucket_name)\s*=\s*["']([^"']+)["']/g;
  for (const m of raw.matchAll(anywhere)) noteId(scope, ID_KEY_STORE[m[1]], m[1], m[2]);
  if (ID_TABLES.has(key)) {
    const own =
      key === 'kv_namespaces'
        ? /\b(id|preview_id)\s*=\s*["']([^"']+)["']/g
        : /\b(id)\s*=\s*["']([^"']+)["']/g;
    for (const m of raw.matchAll(own)) noteId(scope, key, m[1], m[2]);
  }
}

/** The key that holds the id of each data store, for the messages. */
const STORE_ID_KEY = {
  d1_databases: 'database_id',
  kv_namespaces: 'id',
  r2_buckets: 'bucket_name',
  hyperdrive: 'id',
};

/**
 * A string form this reader does not read, in the value of a data store key
 * or table (XFO-1830). Each one can write the same id with other text, so a
 * dev Worker on the production store would pass. Never guess: refuse.
 *
 * `key` is the key of the line in a store table; with no `key` it is the
 * inline value of the store. The messages never print the value: in
 * `hyperdrive` it can be a connection string with a password, and the output
 * of the check goes to the CI log.
 */
function refuseOddStoreValue(raw, store, key) {
  const where =
    key === undefined
      ? `the \`${store}\` value`
      : `the value of \`${key}\` in a \`${store}\` table`;
  if (/"""|'''/.test(raw)) {
    throw new Error(
      `cannot read ${where}, written with """ or '''; write it on one line with one quote, ` +
        `as \`${key ?? STORE_ID_KEY[store]} = "..."\``,
    );
  }
  if (raw.includes('\\')) {
    throw new Error(
      `cannot read ${where}, written with a backslash; write the text itself, with no escape` +
        (store === 'hyperdrive'
          ? '. If it is `localConnectionString`, take the line out and set ' +
            'CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING> in the environment'
          : ''),
    );
  }
}

/**
 * The ids in the inline value of `d1_databases`, `kv_namespaces`,
 * `r2_buckets` or `hyperdrive` (XFO-1830). It reads `key = "text"` with a
 * plain key and one quote, and stops on every other way to write an id.
 * As above, no message prints the value.
 */
function collectStoreIds(scope, raw, store) {
  refuseOddStoreValue(raw, store);
  const idKey = STORE_ID_KEY[store];
  // The preview ids are read the same way (XFO-1839). `preview_id` is a KV key.
  const idKeys = [
    ...Object.keys(ID_KEY_STORE),
    ...(ID_TABLES.has(store) ? ['id'] : []),
    ...(store === 'kv_namespaces' ? ['preview_id'] : []),
  ];
  // With no backslash and no """ or ''', a string ends at the next quote of
  // its kind. Odd places hold the strings, even places the text between them.
  const parts = raw.split(/("[^"]*"|'[^']*')/);
  for (let i = 0; i < parts.length; i += 2) {
    const between = parts[i];
    if (/["']/.test(between)) {
      throw new Error(
        `cannot read the \`${store}\` value; write the id as \`${idKey} = "..."\`, in quotes`,
      );
    }
    // `"database_id" = ...` is the same key as `database_id`.
    if (i > 0 && /^\s*=/.test(between)) {
      throw new Error(
        `write the quoted key in \`${store}\` as a plain key, with no quotes ` +
          `(\`${idKey} = "..."\`)`,
      );
    }
    const keyBefore = /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]+)\s*=\s*$/.exec(between)?.[1];
    const text = parts[i + 1]?.slice(1, -1);
    if (text !== undefined && text !== '' && idKeys.includes(keyBefore)) {
      noteId(scope, ID_KEY_STORE[keyBefore] ?? store, keyBefore, text);
    }
    // An id key whose value is not a string: there is nothing to compare.
    const bare = new RegExp(`(?<![A-Za-z0-9_-])(${idKeys.join('|')})\\s*=\\s*[^\\s"']`).exec(
      between,
    );
    if (bare) {
      throw new Error(
        `cannot read the value of \`${bare[1]}\` in \`${store}\`; write it as ` +
          `\`${bare[1]} = "..."\`, in quotes`,
      );
    }
  }
}

/**
 * The D1 bindings in the inline value of `d1_databases` (XFO-1839): one item
 * for each `{ ... }`. Call it after `collectStoreIds`, which leaves only
 * plain strings (one quote, no backslash) in `raw`.
 * `database_name` counts wherever it is in the item. `database_id` counts
 * only as a key of the item itself, with a string that is not empty:
 * `a.database_id = "x"` is the key `a`, and Wrangler binds by the name
 * (review of PR #64, XFO-1842).
 */
function collectD1Items(scope, raw) {
  const parts = raw.split(/("[^"]*"|'[^']*')/);
  const word = /[{}]|(?<![A-Za-z0-9_-])(database_name|database_id)(?![A-Za-z0-9_-])/g;
  let depth = 0;
  let item = null;
  for (let i = 0; i < parts.length; i += 2) {
    for (const m of parts[i].matchAll(word)) {
      if (m[0] === '{') {
        if (depth === 0) {
          item = { name: false, id: false };
          scope.d1.push(item);
        }
        depth++;
      } else if (m[0] === '}') {
        depth--;
        if (depth === 0) item = null;
      } else if (item !== null && m[1] === 'database_name') {
        item.name = true;
      } else if (item !== null && depth === 1) {
        // A part of a dotted key: `a.database_id`, `"a" . database_id`.
        if (/\.\s*$/.test(parts[i].slice(0, m.index))) continue;
        const isLastKey = /^\s*=\s*$/.test(parts[i].slice(m.index + m[0].length));
        const value = parts[i + 1]?.slice(1, -1) ?? '';
        if (isLastKey && value.trim() !== '') item.id = true;
      }
    }
  }
}

const PROTO_KEY = 'a key is named `__proto__`. Take it out';
const TOML_ESCAPES = {
  b: '\b',
  t: '\t',
  n: '\n',
  f: '\f',
  r: '\r',
  e: '\u001b',
  '"': '"',
  '\\': '\\',
};

/** The text of a TOML `"..."` string, given what is between the quotes. */
function tomlBasicText(body) {
  return body.replace(
    /\\(u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|x[0-9A-Fa-f]{2}|[\s\S])/g,
    (whole, escape) => {
      if (escape.length > 1) {
        const point = parseInt(escape.slice(1), 16);
        // `\U99999999`: `String.fromCodePoint` stops with a message of its own.
        if (point > 0x10ffff) {
          throw new Error('cannot read a `\\U` escape in a quoted key: no such character');
        }
        return String.fromCodePoint(point);
      }
      if (!Object.hasOwn(TOML_ESCAPES, escape)) {
        throw new Error(`cannot read the escape ${whole} in a quoted key`);
      }
      return TOML_ESCAPES[escape];
    },
  );
}

/**
 * A key with a part named `__proto__`, in one TOML statement (XFO-1839): the
 * key of the line (plain, dotted or quoted) and every key of an inline table
 * in its value. `smol-toml` keeps it as a plain key, as `JSON.parse` does,
 * and the risk is the one `refuseProtoKey` names. The text `__proto__` as a
 * value (`NOTE = "__proto__"`) is not a key and passes.
 */
function refuseTomlProtoKey(key, raw) {
  // The pattern for a line lets no backslash into `key`.
  const parts = key.match(/"[^"]*"|'[^']*'|[^.'"]+/g) ?? [];
  if (parts.some((part) => part.replace(/^(["'])(.*)\1$/, '$2') === '__proto__')) {
    throw new Error(PROTO_KEY);
  }
  refuseTomlProtoInValue(raw);
}

/** The second half of `refuseTomlProtoKey`: the keys of an inline table in a value. */
function refuseTomlProtoInValue(raw) {
  // Odd places hold the strings, even places the text between them.
  const pieces = raw.split(/("""(?:[^\\]|\\[\s\S])*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\.)*"|'[^']*')/);
  for (let i = 0; i < pieces.length; i += 2) {
    // Outside a string a word is a key: a value there is true, false, a
    // number or a date.
    if (/(?<![A-Za-z0-9_-])__proto__(?![A-Za-z0-9_-])/.test(pieces[i])) throw new Error(PROTO_KEY);
    const quoted = pieces[i + 1];
    if (quoted === undefined || /^("""|''')/.test(quoted)) continue;
    // A string is a key when `=` or `.` comes after it, or `.` before it.
    const isKey = /^\s*[=.]/.test(pieces[i + 2] ?? '') || /\.\s*$/.test(pieces[i]);
    if (!isKey) continue;
    const body = quoted.slice(1, -1);
    if ((quoted[0] === '"' ? tomlBasicText(body) : body) === '__proto__')
      throw new Error(PROTO_KEY);
  }
}

/**
 * The two tables where any key passes (XFO-1840). The keys of `[define]` are
 * JavaScript expressions (`"process.env.NODE_ENV"`) and the keys of `[alias]`
 * are module names (`"node:fs"`, `"@scope/pkg"`), so a normal config writes
 * them quoted, with `.`, `:`, `/` or `@`. Wrangler gives both to the bundler
 * and binds nothing from them, so the check reads nothing from a line there:
 * not a route, not an id, not a setting.
 *
 * Only a table written `[define]`, `[alias]`, `[env.<name>.define]` or
 * `[env.<name>.alias]`, with one bracket. A quoted or dotted key in any other
 * place is read as before. Do not add a table here without Kai - Security.
 */
const FREE_TABLES = new Set(['define', 'alias']);
// One part of a TOML key: plain, `"..."` with escapes, or `'...'`.
const KEY_PART = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')`;
const FREE_LINE = new RegExp(String.raw`^(${KEY_PART}(?:[ \t]*\.[ \t]*${KEY_PART})*)[ \t]*=(.*)$`);

/**
 * One line of a `[define]` or `[alias]` table: gives back the value, as
 * written. The line still must be `key = value` with a key that ends, and a
 * key part named `__proto__` fails as in every other table. A carriage return
 * with no line feed after it, U+2028 and U+2029 fail here too, as on a line
 * of any other table (XFO-1832).
 */
function readFreeLine(line, tableName) {
  const pair = /[\r\u2028\u2029]/.test(line) ? null : FREE_LINE.exec(line);
  if (!pair) {
    throw new Error(
      /^["']/.test(line)
        ? `cannot find the end of the quoted key at the start of a line in a \`${tableName}\` ` +
            'table. Write the line as `"key" = "value"`: one quoted key, then `=`'
        : unreadLine(line),
    );
  }
  for (const part of pair[1].match(new RegExp(KEY_PART, 'g'))) {
    const body = part.slice(1, -1);
    const name = part[0] === '"' ? tomlBasicText(body) : part[0] === "'" ? body : part;
    if (name === '__proto__') throw new Error(PROTO_KEY);
  }
  const raw = pair[2].trim();
  refuseTomlProtoInValue(raw);
  return raw;
}

// ── Reading `observability` in TOML (XFO-2061) ──────────────────────────────

/**
 * The tables of an `observability` block that were written as a value
 * (`logs = { ... }`). TOML does not let a `[...]` header add to such a table,
 * so the check refuses it too: the two would read other values.
 */
const INLINE_TABLES = new WeakSet();

/**
 * `text` cut at each comma that is not inside a string, `[...]` or `{...}`.
 * Call it on text with no backslash and no `"""` or `'''`.
 */
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[' || ch === '{') {
      depth++;
    } else if (ch === ']' || ch === '}') {
      depth--;
    } else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * One value in an `observability` block: true, false, a number, a string in
 * one pair of quotes with no backslash, a list or an inline table of these.
 * Anything else stops the check: it never guesses at a value that turns logs
 * on or off. `path` names the key in the message; the value is never printed.
 */
function observabilityValue(raw, path) {
  const text = raw.trim();
  const cannot = () =>
    new Error(
      `cannot read the value of \`${path}\`. Write true, false, a number, a string in one ` +
        'pair of quotes with no backslash, a list `[...]` or a table `{ key = value }`',
    );
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(text)) {
    return Number(text.replace(/_/g, ''));
  }
  if (/^"[^"\\]*"$/.test(text) || /^'[^']*'$/.test(text)) return text.slice(1, -1);
  if (/\\|"""|'''/.test(text)) throw cannot();
  const isList = text.startsWith('[') && text.endsWith(']');
  const isTable = text.startsWith('{') && text.endsWith('}');
  if (!isList && !isTable) throw cannot();
  const parts = splitTopLevel(text.slice(1, -1));
  if (isList) {
    // TOML lets a list end with a comma.
    if (parts.at(-1).trim() === '') parts.pop();
    if (parts.some((part) => part.trim() === '')) throw cannot();
    return parts.map((part, i) => observabilityValue(part, `${path}[${i}]`));
  }
  const table = {};
  INLINE_TABLES.add(table);
  if (parts.length === 1 && parts[0].trim() === '') return table;
  for (const part of parts) {
    const pair = /^\s*([A-Za-z0-9_-]+)\s*=([\s\S]*)$/.exec(part);
    if (!pair) {
      throw new Error(
        `cannot read a key in \`${path}\`. Write each key as \`key = value\`: a plain key, ` +
          'with no dot and no quotes',
      );
    }
    const [, key, value] = pair;
    if (Object.hasOwn(table, key)) throw new Error(`\`${path}.${key}\` is written twice`);
    table[key] = observabilityValue(value, `${path}.${key}`);
  }
  return table;
}

/**
 * Opens an `[observability]` or `[observability.<part>...]` table of one
 * scope, and gives back the object its keys go into. `path` is the part of
 * the header after `observability`; `name` is the whole header.
 */
function openObservabilityTable(scope, path, name, isList) {
  if (isList) {
    throw new Error(
      `[[${name}]] has two brackets. Write \`[${name}]\` with one bracket: it is a table, ` +
        'not a list',
    );
  }
  if (scope.observabilityHeaders.has(name)) throw new Error(`the table [${name}] is written twice`);
  scope.observabilityHeaders.add(name);
  const twice = () =>
    new Error(`\`${name}\` is written twice: once as a \`[...]\` table and once as a value`);
  // A table a header may add keys to: not a value, not a list, not inline.
  const open = (node) =>
    node !== null && typeof node === 'object' && !Array.isArray(node) && !INLINE_TABLES.has(node);
  scope.observability ??= {};
  let node = scope.observability;
  if (!open(node)) throw twice();
  for (const part of path) {
    if (!Object.hasOwn(node, part)) node[part] = {};
    node = node[part];
    if (!open(node)) throw twice();
  }
  return node;
}

/**
 * Reads a TOML config. An error from one statement gets the number of the
 * line the statement starts on: no message prints the text of a line
 * (XFO-1840), so the number is how the builder finds it.
 */
function parseToml(text) {
  const at = { line: 0 };
  try {
    return readToml(text, at);
  } catch (error) {
    throw at.line > 0 ? new Error(`line ${at.line}: ${error.message}`) : error;
  }
}

function readToml(text, at) {
  const top = newScope();
  // No prototype: `[env.constructor]` or `[env.__proto__]` must open a block of
  // its own, as it does for Wrangler, and not find the inherited property.
  const envs = Object.create(null);
  let table = [];
  // 'define' or 'alias' while the open table is one of `FREE_TABLES`.
  let free = null;
  let pages = false;
  // The object the keys of the open `[...observability...]` table go into;
  // null when the open table is another one (XFO-2061).
  let observabilityTable = null;

  // The `[previews]` block (XFO-2844): one scope, written as a table.
  let previews = null;

  const scopeOf = (path) => {
    if (path[0] === 'previews') {
      previews ??= newScope();
      return { scope: previews, rest: path.slice(1) };
    }
    if (path[0] !== 'env') return { scope: top, rest: path };
    if (path.length < 2) throw new Error('a bare `[env]` table is not supported');
    envs[path[1]] ??= newScope();
    return { scope: envs[path[1]], rest: path.slice(2) };
  };

  for (const statement of tomlStatements(text)) {
    const line = statement.text;
    at.line = statement.line;
    if (line.startsWith('[')) {
      // Set again below, once the header is read. A header that fails must
      // not leave the table before it open.
      free = null;
      const header = /^\[\[?\s*([A-Za-z0-9_.-]+)\s*\]\]?$/.exec(line);
      // No text of the line: a line that starts with `[` and is not a
      // header can be a value (a list on the line after its key, or keys
      // written after the header on one line), and can hold a password.
      if (!header) {
        throw new Error(
          'cannot read this line as a table header. Write `[name]` or `[[name]]` ' +
            'on a line of its own: letters, digits, `_`, `-` and `.` in the name, no quotes',
        );
      }
      table = header[1].split('.');
      // `[__proto__]`, `[env.__proto__]`, `[env.dev.__proto__]` (XFO-1839).
      if (table.includes('__proto__')) throw new Error(PROTO_KEY);
      // `[[env.dev]]` makes `env.dev` a list with one item (XFO-1839).
      // Wrangler reads an env block key by key and does not check that it is
      // a table (`validateRoutes`: `rawEnv.routes === undefined`, in
      // `packages/workers-utils/src/config/validation.ts`, workers-sdk
      // 41bacf7). On a list every key is "not written", so the Worker gets
      // the top-level routes, and this reader took the block for a correct
      // one. A longer path (`[[env.dev.d1_databases]]`) is a list on purpose.
      if (line.startsWith('[[') && table[0] === 'env' && table.length <= 2) {
        const block = `[env.${table[1] ?? '<name>'}]`;
        throw new Error(
          `${line} has two brackets. Wrangler then reads none of the keys in the block, ` +
            `and the Worker gets the top-level settings. Write \`${block}\` with one bracket`,
        );
      }
      if (line.startsWith('[[') && table[0] === 'previews' && table.length === 1) {
        throw new Error(
          `${line} has two brackets. Write \`[previews]\` with one bracket: the block is one table`,
        );
      }
      const opened = scopeOf(table);
      if (!line.startsWith('[[') && opened.rest.length === 1 && FREE_TABLES.has(opened.rest[0])) {
        free = opened.rest[0];
      }
      // `[vars.NAME]` is the var NAME (XFO-1984). `secrets` has one key, and
      // it is a list, so a table of tables there is not read.
      if (opened.rest[0] === 'vars' && opened.rest.length >= 2) {
        opened.scope.vars.add(opened.rest[1]);
      }
      if (opened.rest[0] === 'secrets' && (line.startsWith('[[') || opened.rest.length > 1)) {
        throw new Error(ODD_SECRETS);
      }
      if (opened.rest[0] === 'routes' || opened.rest[0] === 'route')
        opened.scope.routesWritten = true;
      // One item for each `[[routes]]`, and for `[route]` / `[routes]` (XFO-2844).
      if ((opened.rest[0] === 'routes' || opened.rest[0] === 'route') && opened.rest.length === 1) {
        opened.scope.routeEntries.push({});
      }
      if (STORE_KEYS.has(opened.rest[0])) opened.scope.stores.add(opened.rest[0]);
      if (
        namedStoreOf(opened.rest) &&
        opened.rest.length === (opened.rest[0] === 'queues' ? 2 : 1)
      ) {
        opened.scope.stores.add(opened.rest[0]);
      }
      // Each `[[d1_databases]]` header starts one D1 binding.
      if (opened.rest.length === 1 && opened.rest[0] === 'd1_databases') {
        opened.scope.d1.push({ name: false, id: false });
      }
      // The keys of this table go into the `observability` block (XFO-2061).
      observabilityTable =
        opened.rest[0] === 'observability'
          ? openObservabilityTable(
              opened.scope,
              opened.rest.slice(1),
              table.join('.'),
              line.startsWith('[['),
            )
          : null;
      // `[[tail_consumers]]` is one tail Worker; `[tail_consumers]` is not a
      // list, and is not read as an empty one either.
      if (TAIL_KEYS.includes(opened.rest[0])) opened.scope.tails.add(opened.rest[0]);
      // `[unsafe.metadata]`, `[unsafe.bindings]`, `[[unsafe]]`: a value under
      // `unsafe`, even with no key in it (rule 6, XFO-2106). Only a bare
      // `[unsafe]` with no line in it is empty.
      if (opened.rest[0] === 'unsafe' && (opened.rest.length > 1 || line.startsWith('[['))) {
        opened.scope.unsafe = true;
      }
      // `[x]` is empty until a key in it has a value. `[[x]]` is one item.
      if (opened.rest.length > 0) noteKey(opened.scope, opened.rest[0], line.startsWith('[['));
      continue;
    }
    if (free !== null) {
      // Any key passes, and nothing is read from the line. The table itself
      // stays a key of its block, as before: a preview Worker and a Pages
      // config must not have it with a value.
      noteKey(scopeOf(table).scope, free, !tomlIsEmpty(readFreeLine(line, free)));
      continue;
    }
    const pair = /^([A-Za-z0-9_.'"-]+)\s*=\s*(.*)$/.exec(line);
    if (!pair) throw new Error(unreadLine(line));
    const [, key, raw] = pair;
    refuseTomlProtoKey(key, raw);
    const { scope, rest } = scopeOf(table);
    noteKey(scope, rest[0] ?? key.replace(/['"]/g, '').split('.')[0], !tomlIsEmpty(raw));
    if (rest.length === 0 && !/[.'"]/.test(key) && !/^[[{]/.test(raw)) scope.scalars.add(key);
    readSettingNames(scope, rest, key, raw);
    // Any line in an `[unsafe...]` table is a value under `unsafe` (rule 6,
    // XFO-2106); `metadata = {}` too, as `{}` there sets a key.
    if (rest[0] === 'unsafe') scope.unsafe = true;

    if (observabilityTable !== null) {
      // A line of an `[...observability...]` table (XFO-2061). A dotted or
      // quoted key can set the same value as a plain one; never guess.
      const name = table.join('.');
      if (!/^[A-Za-z0-9_-]+$/.test(key)) {
        throw new Error(
          `write \`${key}\` in the table [${name}] as a plain key, with no dot and no quotes`,
        );
      }
      if (Object.hasOwn(observabilityTable, key)) {
        throw new Error(`\`${name}.${key}\` is written twice`);
      }
      observabilityTable[key] = observabilityValue(raw, `${name}.${key}`);
      continue;
    }

    if (STORE_KEYS.has(rest[0])) {
      // A data store table (XFO-1830). `"database_id" = ...` is the same key
      // as `database_id`; skipped, it would hide a shared store.
      if (/['"]/.test(key)) {
        throw new Error(
          `write ${key} in a \`${rest[0]}\` table as a plain key, with no quotes ` +
            `(\`${STORE_ID_KEY[rest[0]]} = "..."\`)`,
        );
      }
      refuseOddStoreValue(raw, rest[0], key);
    }
    // The name or id of a named store (XFO-2844), as a plain key.
    const named = namedStoreOf(rest);
    if (named && key === named[1] && rest.length === (rest[0] === 'queues' ? 2 : 1)) {
      const value = tomlScalar(raw, key);
      if (typeof value === 'string') noteId(scope, named[0], key, value);
    }
    // `database_name`, and `database_name.x`, in a `[[d1_databases]]` table.
    if (rest.length === 1 && rest[0] === 'd1_databases' && key.split('.')[0] === 'database_name') {
      scope.d1.at(-1).name = true;
    }
    if (/['"]/.test(key) && (rest[0] === 'routes' || rest[0] === 'route')) {
      // `"pattern" = ...` is the same key as `pattern`. Skipped, it would
      // hide a copied route.
      throw new Error(`write ${key} in a route table as a plain key, with no quotes`);
    }
    if (/[.'"]/.test(key)) {
      // A dotted or quoted key can set the same values a table does. Refuse
      // the ones this check is about and let the rest (vars) through.
      if (
        /(^|\.)(env|previews|workers_dev|preview_urls|routes?|name|main|pages_build_output_dir|d1_databases|kv_namespaces|r2_buckets|hyperdrive|analytics_engine_datasets|vectorize|ratelimits|queues|services|workflows|secrets_store_secrets|triggers|observability|logpush|tail_consumers|streaming_tail_consumers|unsafe)(\.|$)/.test(
          key.replace(/['"]/g, ''),
        )
      ) {
        throw new Error(`write \`${key}\` as a table and a plain key, not a dotted key`);
      }
      continue;
    }

    if (rest.length === 0) {
      if (key === 'env') throw new Error('write each environment as an `[env.<name>]` table');
      if (key === 'previews' && scope === top) {
        throw new Error('write the Previews settings as a `[previews]` table');
      }
      if (key === 'workers_dev' || key === 'preview_urls') {
        const value = tomlScalar(raw, key);
        if (typeof value !== 'boolean') throw new Error(`\`${key}\` must be true or false`);
        scope[key] = value;
      }
      if (key === 'name' || key === 'account_id') {
        const value = tomlScalar(raw, key);
        // `name = true` is not the Worker "true". Wrangler refuses it as well.
        if (key === 'name' && typeof value !== 'string') throw new Error('`name` must be a string');
        // An `account_id` is kept as written: `accountIdProblems` judges it.
        scope[key] = value;
      }
      if (key === 'main') scope.main = true;
      // Request logs (XFO-2061). `logpush` is kept as written, and
      // `requestLogProblems` judges it.
      if (key === 'observability') {
        if (scope.observability !== undefined) {
          throw new Error(
            '`observability` is written twice: once as a `[...]` table and once as a value',
          );
        }
        scope.observability = observabilityValue(raw, table.concat(key).join('.'));
      }
      if (key === 'logpush') scope.logpush = tomlScalar(raw, key);
      // Only `unsafe = {}` is empty (rule 6, XFO-2106).
      if (key === 'unsafe' && !/^\{\s*\}$/.test(raw)) scope.unsafe = true;
      if (TAIL_KEYS.includes(key) && !/^\[\s*\]$/.test(raw)) scope.tails.add(key);
      if (key === 'pages_build_output_dir' && scope === top) pages = true;
      if (STORE_KEYS.has(key) && !/^\[\s*\]$/.test(raw)) scope.stores.add(key);
      if (key === 'routes' || key === 'route') {
        scope.routesWritten = true;
        // Strings out first: the same text inside a route pattern is not the setting.
        const bare = raw.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
        if (/\bcustom_domain\s*=\s*true\b/.test(bare)) scope.customDomain = true;
        collectInlinePatterns(scope, raw);
        collectInlineRoutes(scope, raw);
      }
      if (Object.hasOwn(NAMED_STORES, key)) collectNamedIds(scope, key, raw);
      if (STORE_KEYS.has(key)) collectStoreIds(scope, raw, key);
      else collectInlineIds(scope, raw, key);
      if (key === 'd1_databases') collectD1Items(scope, raw);
      continue;
    }

    if (rest[0] === 'routes' && key === 'custom_domain' && raw === 'true')
      scope.customDomain = true;
    if (
      (rest[0] === 'routes' || rest[0] === 'route') &&
      rest.length === 1 &&
      ROUTE_FIELDS.includes(key)
    ) {
      const entry = scope.routeEntries.at(-1);
      if (entry) entry[key] = routeValue(raw);
    }
    if ((rest[0] === 'routes' || rest[0] === 'route') && rest.length === 1 && key === 'pattern') {
      const pattern = tomlScalar(raw, key);
      if (typeof pattern === 'string' && pattern !== '') scope.routePatterns.add(pattern);
    }
    if (Object.hasOwn(ID_KEY_STORE, key)) {
      const value = tomlScalar(raw, key);
      noteId(scope, ID_KEY_STORE[key], key, value);
      if (
        key === 'database_id' &&
        rest.length === 1 &&
        rest[0] === 'd1_databases' &&
        typeof value === 'string' &&
        value.trim() !== ''
      ) {
        scope.d1.at(-1).id = true;
      }
    }
    if (
      (key === 'id' && ID_TABLES.has(rest[0])) ||
      (key === 'preview_id' && rest[0] === 'kv_namespaces')
    ) {
      noteId(scope, rest[0], key, tomlScalar(raw, key));
    }
    collectInlineIds(scope, raw, key);
  }
  return { top, envs, previews, pages };
}

/** JSONC to JSON: comments and trailing commas out, strings untouched. */
function stripJsonc(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      const start = i;
      i++;
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      i++;
      out += text.slice(start, i);
    } else if (text.startsWith('//', i)) {
      i = lineCommentEnd(text, i);
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw new Error('a /* comment is never closed');
      i = end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  // A comma followed only by white space and a closing bracket. Safe outside
  // strings only, so walk again with the same string rule.
  let clean = '';
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    if (ch === '"') {
      const start = j;
      j++;
      while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1;
      clean += out.slice(start, j + 1);
    } else if (ch === ',' && /^\s*[}\]]/.test(out.slice(j + 1))) {
      // dropped
    } else {
      clean += ch;
    }
  }
  return clean;
}

/**
 * A key named `__proto__`, in any object of a JSON config (XFO-1832).
 * `JSON.parse` keeps it as a plain key that this check does not read. Code
 * that copies the object key by key makes it the prototype, and then
 * `env.dev.d1_databases` is the list written under `__proto__`: a dev block
 * that writes no database had the production one, and passed.
 */
function refuseProtoKey(value) {
  if (value === null || typeof value !== 'object') return;
  for (const key of Object.keys(value)) {
    if (key === '__proto__') {
      throw new Error('a key is named `__proto__`. Take it out');
    }
    refuseProtoKey(value[key]);
  }
}

function parseJson(text) {
  // Outside the `try`: an error from `stripJsonc` is one of ours and is kept.
  const json = stripJsonc(text);
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    // The message of `JSON.parse` quotes the text around the place where it
    // stops, and that text can be a secret (XFO-1840). Say only that it failed.
    throw new Error(
      'the file is not JSON (or JSON with comments) that can be read. A JSON editor shows ' +
        'the place',
    );
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('the config is not a JSON object');
  }
  refuseProtoKey(data);
  const read = (obj, isTop) => {
    const scope = newScope();
    for (const [key, value] of Object.entries(obj)) {
      // The top-level `env` holds the other Workers; it is not a setting.
      if (isTop && key === 'env') continue;
      noteKey(scope, key, !jsonIsEmpty(value));
      if (value === null || typeof value !== 'object') scope.scalars.add(key);
    }
    for (const key of ['workers_dev', 'preview_urls']) {
      if (obj[key] === undefined) continue;
      if (typeof obj[key] !== 'boolean') throw new Error(`\`${key}\` must be true or false`);
      scope[key] = obj[key];
    }
    // A `name` that is not a string must not fall back to `<top>-<env>`.
    if (obj.name !== undefined && typeof obj.name !== 'string') {
      throw new Error('`name` must be a string');
    }
    if (typeof obj.name === 'string') scope.name = obj.name;
    // Kept as written, a number or a list too: `accountIdProblems` judges it.
    if (obj.account_id !== undefined) scope.account_id = obj.account_id;
    scope.main = obj.main !== undefined;
    // Request logs (XFO-2061), kept as written: `null` is written too.
    if (Object.hasOwn(obj, 'observability')) scope.observability = obj.observability;
    if (Object.hasOwn(obj, 'logpush')) scope.logpush = obj.logpush;
    // Rule 6 (XFO-2106): only `"unsafe": {}` is empty; `null` and a list are
    // values too.
    const unsafe = obj.unsafe;
    scope.unsafe =
      Object.hasOwn(obj, 'unsafe') &&
      !(valueKind(unsafe) === 'object' && Object.keys(unsafe).length === 0);
    for (const key of TAIL_KEYS) {
      const value = obj[key];
      if (Object.hasOwn(obj, key) && !(Array.isArray(value) && value.length === 0)) {
        scope.tails.add(key);
      }
    }
    // The names of the plain vars and `secrets.required` (XFO-1984).
    if (obj.vars !== null && typeof obj.vars === 'object' && !Array.isArray(obj.vars)) {
      for (const name of Object.keys(obj.vars)) scope.vars.add(name);
      if (Object.hasOwn(obj.vars, 'APP_ENV')) {
        scope.appEnv = typeof obj.vars.APP_ENV === 'string' ? obj.vars.APP_ENV : null;
      }
    }
    if (obj.secrets !== undefined) {
      if (obj.secrets === null || typeof obj.secrets !== 'object' || Array.isArray(obj.secrets)) {
        scope.secretsProblem = '`secrets` is not an object that has a `required` list';
      } else if (obj.secrets.required !== undefined) {
        if (Array.isArray(obj.secrets.required)) {
          scope.secrets = obj.secrets.required.map((name) =>
            typeof name === 'string' ? name : null,
          );
        } else {
          scope.secretsProblem = '`secrets.required` is not a list';
        }
      }
      // `secrets.preview` (XFO-2844): kept as written, `null` for an item that is not a string.
      if (
        obj.secrets !== null &&
        typeof obj.secrets === 'object' &&
        obj.secrets.preview !== undefined
      ) {
        if (Array.isArray(obj.secrets.preview)) {
          scope.previewSecrets = obj.secrets.preview.map((name) =>
            typeof name === 'string' ? name : null,
          );
        } else {
          scope.secretsProblem = '`secrets.preview` is not a list';
        }
      }
    }
    for (const key of STORE_KEYS) {
      const value = obj[key];
      if (Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null) {
        scope.stores.add(key);
      }
    }
    scope.routesWritten = obj.route !== undefined || obj.routes !== undefined;
    const routes = [obj.route, ...(Array.isArray(obj.routes) ? obj.routes : [obj.routes])];
    scope.customDomain = routes.some((r) => r && typeof r === 'object' && r.custom_domain === true);
    for (const route of routes) {
      const pattern = typeof route === 'string' ? route : route?.pattern;
      if (typeof pattern === 'string' && pattern !== '') scope.routePatterns.add(pattern);
      if (typeof route === 'string') scope.routeEntries.push({ pattern: route });
      else if (route && typeof route === 'object') {
        const entry = {};
        for (const field of ROUTE_FIELDS)
          if (route[field] !== undefined) entry[field] = route[field];
        scope.routeEntries.push(entry);
      }
    }
    const each = (key, field) => {
      for (const item of Array.isArray(obj[key]) ? obj[key] : []) {
        if (item && typeof item[field] === 'string') noteId(scope, key, field, item[field]);
      }
    };
    each('d1_databases', 'database_id');
    each('r2_buckets', 'bucket_name');
    for (const key of ID_TABLES) each(key, 'id');
    // The preview ids (XFO-1839).
    for (const [store, idKey] of Object.entries(NAMED_STORES)) {
      if (store === 'queues') continue;
      each(store, idKey);
      const value = obj[store];
      if (Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null) {
        scope.stores.add(store);
      }
    }
    const producers =
      obj.queues !== null && typeof obj.queues === 'object' ? obj.queues.producers : undefined;
    if (Array.isArray(producers) && producers.length > 0) {
      scope.stores.add('queues');
      for (const item of producers) {
        if (item && typeof item.queue === 'string') noteId(scope, 'queues', 'queue', item.queue);
      }
    }
    each('d1_databases', 'preview_database_id');
    each('r2_buckets', 'preview_bucket_name');
    each('kv_namespaces', 'preview_id');
    // One item for each D1 binding. A `database_name` with any value, `null`
    // too, is written. Wrangler wants a list; one object is read as one item.
    const d1 = obj.d1_databases;
    for (const item of Array.isArray(d1) ? d1 : [d1]) {
      if (item === null || typeof item !== 'object') continue;
      scope.d1.push({
        name: item.database_name !== undefined,
        id: typeof item.database_id === 'string' && item.database_id.trim() !== '',
      });
    }
    return scope;
  };
  const envs = Object.create(null);
  if (data.env !== undefined) {
    if (data.env === null || typeof data.env !== 'object' || Array.isArray(data.env)) {
      throw new Error('`env` must be an object of environments');
    }
    for (const [envName, env] of Object.entries(data.env)) {
      if (env === null || typeof env !== 'object')
        throw new Error(`\`env.${envName}\` is not an object`);
      envs[envName] = read(env, false);
    }
  }
  let previews = null;
  if (data.previews !== undefined) {
    if (
      data.previews === null ||
      typeof data.previews !== 'object' ||
      Array.isArray(data.previews)
    ) {
      throw new Error('`previews` must be an object');
    }
    previews = read(data.previews, false);
  }
  return {
    top: read(data, true),
    envs,
    previews,
    pages: data.pages_build_output_dir !== undefined,
  };
}

// ── The rules ────────────────────────────────────────────────────────────────

const parseConfig = (text, fileName) =>
  /\.toml$/i.test(fileName) ? parseToml(text) : parseJson(text);

/**
 * Every Worker one config deploys, with the settings it must have.
 * `env` is `null` for the top level.
 */
export function workersIn(text, fileName) {
  return workersOf(parseConfig(text, fileName));
}

function workersOf({ top, envs }) {
  const workers = [{ env: null, scope: top, name: top.name }];
  for (const [env, scope] of Object.entries(envs)) {
    workers.push({ env, scope, name: scope.name ?? (top.name ? `${top.name}-${env}` : undefined) });
  }
  return workers.map((w) => ({
    env: w.env,
    name: w.name,
    // false: the name is `<top>-<env>`, as Wrangler makes it.
    ownName: w.scope.name !== undefined,
    kind: kindOf(w.name),
    accountId: w.scope.account_id ?? top.account_id,
    workers_dev: w.scope.workers_dev,
    preview_urls: w.scope.preview_urls,
    customDomain: w.scope.customDomain,
    // Wrangler hands the top-level `route` / `routes` to an env block that
    // writes none of its own.
    inheritsRoutes: w.env !== null && !w.scope.routesWritten && top.routesWritten,
    routePatterns: w.scope.routePatterns,
    routeEntries: w.scope.routeEntries,
    ids: w.scope.ids,
    d1: w.scope.d1,
    keys: w.scope.keys,
    topKeys: w.env === null ? null : top.keys,
    topScalars: w.env === null ? null : top.scalars,
    // Request logs (XFO-2061). `observability` and the tail lists are the
    // block's own; `logpush` comes from the top level when the block does
    // not write it, as Wrangler hands it down.
    observability: w.scope.observability,
    observabilityPath: w.env === null ? 'observability' : `env.${w.env}.observability`,
    logpush: w.env !== null && !w.scope.keys.has('logpush') ? top.logpush : w.scope.logpush,
    logpushWritten: w.scope.keys.has('logpush') || (w.env !== null && top.keys.has('logpush')),
    logpushInherited: w.env !== null && !w.scope.keys.has('logpush') && top.keys.has('logpush'),
    tails: w.scope.tails,
    // Rule 6 (XFO-2106): the block's own `unsafe`, and the top-level one for
    // an env block. Wrangler 4.160 does not hand `unsafe` down; the check does
    // not count on that.
    unsafe: w.scope.unsafe,
    topUnsafe: w.env !== null && top.unsafe,
    vars: w.scope.vars,
    secrets: w.scope.secrets,
    secretsProblem: w.scope.secretsProblem,
  }));
}

function kindOf(name) {
  if (name === undefined) return 'production';
  if (PREVIEW_NAME.test(name)) return 'preview';
  return DEV_NAME.test(name) ? 'dev' : 'production';
}

/**
 * What a preview Worker has that it must not have (XFO-1815). The rule is an
 * allow-list, so it needs no list of binding types.
 */
function previewProblems(w, label) {
  const problems = [];
  const own = [...w.keys].filter(([key, hasValue]) => hasValue && !PREVIEW_KEYS.has(key));
  for (const [key] of own.sort()) {
    problems.push(
      `${label}: \`${key}\` on a preview Worker. Its address is public, so it may have only ` +
        'static assets (`assets`) and plain `vars`. Take it out, or write it empty.',
    );
  }
  // `[unsafe.metadata]` with no line in it still sets `metadata` (XFO-2106).
  if (w.unsafe && w.keys.get('unsafe') !== true) {
    problems.push(
      `${label}: \`unsafe\` on a preview Worker. Take it out, or write it empty (\`unsafe = {}\`).`,
    );
  }
  // An env block can get a top-level key that it does not write. Which keys
  // Wrangler carries over is not a list this check keeps: the block writes
  // each one empty, and then the file says it.
  // `secrets` is the one key left out: Wrangler does not copy it into an env block
  // (XFO-1984), so a block without it has none.
  const carried = [...(w.topKeys ?? [])].filter(
    ([key, hasValue]) =>
      hasValue && key !== 'secrets' && !PREVIEW_KEYS.has(key) && !w.keys.has(key),
  );
  for (const [key] of carried.sort()) {
    // One plain value has no empty form, and any value for it in this block
    // fails the allow-list. The way out is a config of its own.
    const wayOut = w.topScalars.has(key)
      ? 'This key has no empty form, so put the preview Worker in a config file of its own ' +
        '(`wrangler.preview.toml` or `wrangler.preview.jsonc`). `worker:check` reads that file too.'
      : 'Write it empty in this block (`[]`, `{}`, or for triggers `{ crons = [] }`).';
    problems.push(
      `${label}: the top level has \`${key}\` and this block does not write it. Wrangler ` +
        `carries some keys into an env block. ${wayOut}`,
    );
  }
  return problems;
}

/** The type of a value, as `OBSERVABILITY_KEYS` names it. */
function valueKind(value) {
  if (Array.isArray(value)) return 'array';
  return value === null ? 'null' : typeof value;
}

const KIND_WORDS = {
  boolean: 'true or false',
  number: 'a number',
  string: 'a string',
  array: 'a list',
  object: 'a table',
  null: 'null',
};
const ASK_KAI =
  'Do not add it to the list in worker-config.mjs yourself: ask Kai - Security on a task (XFO-2061).';

/**
 * The keys of one block that are not on the list, or hold the wrong type of
 * value (XFO-2061; `unknownKeys` in xfour-id, XFO-1993).
 */
function unknownObservabilityKeys(block, known, path) {
  if (valueKind(block) !== 'object') {
    const kind = KIND_WORDS[valueKind(block)] ?? valueKind(block);
    return [`\`${path}\` must be a table, not ${kind}. ${ASK_KAI}`];
  }
  const out = [];
  for (const [key, value] of Object.entries(block)) {
    if (!Object.hasOwn(known, key)) {
      out.push(`\`${path}.${key}\` is not a key this check knows. ${ASK_KAI}`);
    } else if (valueKind(value) !== known[key]) {
      out.push(
        `\`${path}.${key}\` must be ${KIND_WORDS[known[key]]}, not ` +
          `${KIND_WORDS[valueKind(value)] ?? valueKind(value)}. ${ASK_KAI}`,
      );
    }
  }
  return out;
}

/**
 * Why one `observability` block can keep or send out a record of a request
 * (XFO-2061; `problems` in xfour-id, XFO-1993). Empty when it passes.
 */
export function observabilityProblems(block, path = 'observability') {
  // The list first, and stop there: the rules below know only its keys.
  const unknown = unknownObservabilityKeys(block, OBSERVABILITY_KEYS.top, path);
  if (valueKind(block) === 'object') {
    for (const part of ['logs', 'traces']) {
      if (valueKind(block[part]) === 'object') {
        unknown.push(
          ...unknownObservabilityKeys(block[part], OBSERVABILITY_KEYS[part], `${path}.${part}`),
        );
      }
    }
  }
  if (unknown.length > 0) return unknown;

  const out = [];
  // `false` in the file, not "not true": with `enabled` on and logs and traces
  // off, our own console lines and errors are still kept at Cloudflare, and
  // the docs do not say which request details such a line carries.
  if (block.enabled !== false) {
    out.push(
      `\`${path}.enabled\` is not false. Write \`enabled = false\`: Workers Logs keep the IP ` +
        'address, place and user agent of every request, outside the EU.',
    );
  }
  // A part that is on counts as on, whatever `enabled` says: the docs use
  // `logs.enabled` and `traces.enabled` on their own and do not say which
  // key wins. A destination sends the data out even when none is kept.
  for (const part of ['logs', 'traces']) {
    if (block[part]?.enabled === true) {
      out.push(`\`${path}.${part}.enabled\` is true. Set it to false or take the line out.`);
    }
    if ((block[part]?.destinations?.length ?? 0) > 0) {
      out.push(
        `\`${path}.${part}.destinations\` sends ${part} out of the Worker. Write it empty ` +
          '(`[]`) or take the line out.',
      );
    }
  }
  return out;
}

/**
 * Every way a production or dev Worker can keep or send out a record of its
 * requests (XFO-2061). `label` starts each message.
 */
function requestLogProblems(w, label) {
  const problems = [];
  const path = w.observabilityPath;
  if (w.observability === undefined) {
    problems.push(
      `${label}: no \`${path}\` block of its own. ` +
        (w.env === null
          ? 'Write `[observability]` with `enabled = false`.'
          : `An env block does not count the top-level one here. Write \`[${path}]\` with ` +
            '`enabled = false`.') +
        ' Workers Logs keep the IP address, place and user agent of every request, outside the EU.',
    );
  } else {
    for (const problem of observabilityProblems(w.observability, path)) {
      problems.push(`${label}: ${problem}`);
    }
  }
  const from = w.logpushInherited ? ' This block gets it from the top level.' : '';
  if (w.logpushWritten && typeof w.logpush !== 'boolean') {
    problems.push(`${label}: \`logpush\` must be true or false.${from}`);
  } else if (w.logpush === true) {
    problems.push(
      `${label}: \`logpush = true\` sends a record of every request out of the Worker. Set it ` +
        `to false or take the line out.${from}`,
    );
  }
  for (const key of TAIL_KEYS) {
    if (!w.tails.has(key)) continue;
    problems.push(
      `${label}: \`${key}\` sends every request to another Worker. Write it empty ` +
        `(\`${key} = []\`) or take it out.`,
    );
  }
  // Rule 6 (XFO-2106). `unsafe.metadata` can set any upload setting, the
  // ones above too, and `unsafe.bindings` adds bindings this check does not
  // read. No key under `unsafe` is allowed.
  const unsafeAt = [
    ...(w.unsafe ? [w.env === null ? '`unsafe`' : `\`env.${w.env}.unsafe\``] : []),
    ...(w.topUnsafe ? ['the top-level `unsafe`'] : []),
  ];
  for (const where of unsafeAt) {
    problems.push(
      `${label}: ${where} has a value. A production or dev Worker may not write \`unsafe\`: ` +
        'take it out or write it empty (`unsafe = {}`). If the app needs it, ask Kai - Security ' +
        'on a task (XFO-2106).',
    );
  }
  return problems;
}

/**
 * Why `name` is not a Worker name (XFO-1821). The name is printed as JSON, so
 * the reader sees a space, a quote or a new line in it.
 */
function nameProblem(where, name, written) {
  return (
    `${where}: ${JSON.stringify(name)} is not a Worker name. A name has only lowercase ` +
    'letters, digits, `-` and `_`, and does not start with `-`. ' +
    (written
      ? 'Change the `name` line.'
      : 'This block has no `name` line, so its name is the top-level name, `-` and the ' +
        'name of the block. Give the block a `name` line.')
  );
}

/**
 * An `account_id` that is not an account id, in any block (XFO-1832). The
 * value is printed as JSON, as a name is. `undefined`: the key is written in
 * a form this check does not read as one string (a table, a quoted key).
 */
function accountIdProblems({ top, envs }) {
  const problems = [];
  const scopes = [['top level', top], ...Object.entries(envs).map(([e, s]) => [`[env.${e}]`, s])];
  for (const [where, scope] of scopes) {
    if (!scope.keys.has('account_id')) continue;
    const value = scope.account_id;
    if (typeof value === 'string' && ACCOUNT_ID.test(value)) continue;
    problems.push(
      `${where}: \`account_id\` is ` +
        (value === undefined ? 'not written as one plain string' : JSON.stringify(value)) +
        '. An account id is 32 characters, each a digit or a letter from a to f (lowercase). ' +
        '`worker:verify` puts it in the address it reads back, so no other value is allowed. ' +
        'Change the `account_id` line.',
    );
  }
  return problems;
}

/**
 * A Pages config is skipped, so it must not be able to hold what the Worker
 * rules protect: code (`main`), a data store, or any other key with no rule.
 * Checked in every block.
 */
function pagesProblems({ top, envs }) {
  const problems = [];
  const scopes = [['top level', top], ...Object.entries(envs).map(([e, s]) => [`[env.${e}]`, s])];
  for (const [where, scope] of scopes) {
    if (scope.name !== undefined && !WORKER_NAME.test(scope.name)) {
      problems.push(nameProblem(where, scope.name, true));
    }
    // The two guards below have their own message. A key they name is not
    // named a second time by the allow-list.
    const said = new Set();
    if (scope.main) {
      problems.push(
        `${where}: \`main\` in a config with \`pages_build_output_dir\`. A config is a Worker ` +
          'or a Pages project, not both. Take one of the two lines out.',
      );
      said.add('main');
    }
    const stores = new Set([...scope.stores, ...scope.ids.map((id) => id.store)]);
    if (stores.size > 0) {
      const names = [...stores].sort();
      problems.push(
        `${where}: a Pages project with a data store (${names.join(', ')}). ` +
          'There is no rule for that yet, so it is not skipped. Ask Kai - Security on a task.',
      );
      for (const name of names) said.add(name);
    }
    // The allow-list (XFO-1821). An empty value (`[]`, `{}`) is fine.
    const others = [...scope.keys]
      .filter(([key, hasValue]) => hasValue && !PAGES_KEYS.has(key) && !said.has(key))
      .map(([key]) => key);
    for (const key of others.sort()) {
      problems.push(
        `${where}: \`${key}\` in a Pages project has no rule yet, so the file is not ` +
          'skipped. Ask Kai - Security on a task. See "Cloudflare Pages" in docs/WORKERS.md.',
      );
    }
  }
  return problems;
}

// ── The `previews` block (XFO-2844) ──────────────────────────────────────────

/**
 * The rules for the `previews` block of a config, and for `secrets.preview`
 * (design XFO-2844, section 3). A Preview is the one Worker running with
 * settings of its own: nothing is copied from production, so what the block
 * writes is all it has. It must not reach production: no production data id,
 * no service binding (it calls the production deployment), no secret in the
 * file, no route and no cron trigger. `productionIds` is the map built from
 * the production Workers of the same file.
 */
function previewsBlockProblems({ top, previews }, workers, productionIds) {
  const problems = [];
  const names = top.previewSecrets;
  if (previews === null) {
    if (names !== null && names.length > 0) {
      problems.push(
        'top level: `secrets.preview` lists secrets and the config has no `[previews]` block. ' +
          'Add the block, or write `preview = []`.',
      );
    }
    return problems;
  }
  const label = 'previews block';
  const topWorker = workers[0];
  if (topWorker.name === undefined) {
    problems.push(`${label}: the top level has no \`name\`, so the Worker cannot be told apart`);
  }

  // Request logs: the same rule as a production Worker (XFO-2061).
  for (const problem of requestLogProblems(
    {
      env: 'previews',
      observability: previews.observability,
      observabilityPath: 'previews.observability',
      logpush: previews.logpush,
      logpushWritten: previews.keys.has('logpush'),
      logpushInherited: false,
      tails: previews.tails,
      unsafe: previews.unsafe,
      topUnsafe: false,
    },
    label,
  )) {
    problems.push(problem);
  }

  for (const [key, why] of PREVIEWS_FORBIDDEN_KEYS) {
    if (previews.keys.get(key) !== true) continue;
    problems.push(
      `${label}: \`${key}\` has a value. ${why[0].toUpperCase()}${why.slice(1)}: a Preview ` +
        'must not reach production. Take it out, or write it empty. A named exception needs ' +
        'Kai - Security on the PR.',
    );
  }
  if (previews.keys.get('secrets') === true || previews.secrets !== null) {
    problems.push(
      `${label}: \`secrets\` in the block. A secret is never written in the config. Set it with ` +
        '`npx wrangler preview base-config secret put NAME` and list its name in `secrets.preview` ' +
        'at the top level.',
    );
  }

  // Required vars: APP_ENV = "preview" and the Access settings. The check
  // reads the value of APP_ENV only; the Access values are not secret.
  for (const name of PREVIEWS_REQUIRED_VARS) {
    if (!previews.vars.has(name)) {
      problems.push(
        `${label}: no \`${name}\` in \`[previews.vars]\`. ` +
          (name === 'APP_ENV'
            ? 'Write `APP_ENV = "preview"`: the Worker then refuses a request that has no valid ' +
              'Cloudflare Access token (`requirePreviewAccess`).'
            : 'The Worker checks the Access token against the team domain and the AUD of the ' +
              'Preview policy (`requirePreviewAccess`).'),
      );
    }
  }
  if (previews.vars.has('APP_ENV') && previews.appEnv !== 'preview') {
    problems.push(`${label}: \`APP_ENV\` must be exactly "preview" (a plain string on one line).`);
  }

  // Data stores: each binding writes an id of its own, and it is not a
  // production id of the same file.
  if (previews.d1.some((binding) => !binding.id)) {
    problems.push(
      `${label}: a D1 binding writes no \`database_id\`. A Preview binds its own database ` +
        '(`<app>-preview`, test data only). Write the id of that database.',
    );
  }
  for (const store of ['kv_namespaces', 'r2_buckets', 'hyperdrive', ...Object.keys(NAMED_STORES)]) {
    if (previews.stores.has(store) && !previews.ids.some((id) => id.store === store)) {
      problems.push(
        `${label}: a \`${store}\` binding writes no id of its own. Write the id of a store ` +
          'that holds test data only.',
      );
    }
  }
  const said = new Set();
  for (const id of previews.ids) {
    const owner = productionIds.get(sameId(id));
    if (owner === undefined || said.has(`${id.key}:${sameId(id)}`)) continue;
    said.add(`${id.key}:${sameId(id)}`);
    problems.push(
      `${label}: shares ${id.key === 'id' ? id.store : id.key} ${id.text} with the production ` +
        `Worker ${owner}. A Preview has a store of its own, with test data only.`,
    );
  }

  // `secrets.preview`: names only (the secrets a Preview may have).
  if (top.secretsProblem !== null) {
    // Said once by `requiredIn`.
  } else if (names === null) {
    problems.push(
      `${label}: no \`secrets.preview\` at the top level. List the name of each secret a Preview ` +
        'may have, or write `preview = []` for none (`[secrets]`, `required = [...]`, ' +
        '`preview = [...]`).',
    );
  } else {
    names.forEach((name, index) => {
      if (name === null || !SETTING_NAME.test(name)) {
        problems.push(
          `top level: entry ${index + 1} of \`secrets.preview\` is not a name. List the name of ` +
            'the secret, never its value.',
        );
      } else if (previews.vars.has(name)) {
        problems.push(
          `${label}: \`${name}\` is in \`secrets.preview\` and is also a key in \`[previews.vars]\`. ` +
            'A var is plain config. Take it out of the vars.',
        );
      }
    });
  }
  return problems;
}

/**
 * What `worker:verify --previews` expects of the Previews Base config of the
 * Worker, from a config that passed `check`. Names only.
 */
function previewsExpected(parsed, productionIds) {
  const { top, previews } = parsed;
  return {
    vars: [...previews.vars].sort(),
    secrets: (top.previewSecrets ?? []).filter((name) => typeof name === 'string').sort(),
    productionIds,
  };
}

/** The data store of a binding in the Previews Base config, as `sameId` writes it. */
const BASE_STORE_ID = {
  d1: ['d1_databases', 'id'],
  kv_namespace: ['kv_namespaces', 'namespace_id'],
  r2_bucket: ['r2_buckets', 'bucket_name'],
  hyperdrive: ['hyperdrive', 'id'],
};
/** Binding types that reach production or a shared secret. */
const BASE_FORBIDDEN_TYPES = new Set(['service', 'secrets_store_secret', 'workflow']);

/**
 * Compares the Previews Base config as Cloudflare returns it (`env`: an object
 * of binding name to `{ type, ... }`) with what the file says (XFO-2844).
 * Gives counts and names only, never a value: `names` holds the secret and var
 * names that differ, `types` counts the bindings by type, and `shared` counts
 * the data bindings that have a production id of the file.
 */
export function comparePreviewsBase(expected, env) {
  const bindings = Object.entries(env ?? {}).filter(
    ([, binding]) => binding !== null && typeof binding === 'object',
  );
  const types = new Map();
  const secrets = new Set();
  const vars = new Set();
  let shared = 0;
  let forbidden = 0;
  for (const [name, binding] of bindings) {
    const type = typeof binding.type === 'string' ? binding.type : 'no type';
    types.set(type, (types.get(type) ?? 0) + 1);
    if (type === 'secret_text') secrets.add(name);
    if (type === 'plain_text' || type === 'json') vars.add(name);
    if (BASE_FORBIDDEN_TYPES.has(type)) forbidden++;
    const store = BASE_STORE_ID[type];
    if (store && typeof binding[store[1]] === 'string') {
      const key = `${store[0]}:${binding[store[1]].trim().toLowerCase()}`;
      if (expected.productionIds.has(key)) shared++;
    }
  }
  const only = (a, b) => [...a].filter((name) => !b.has(name)).sort();
  const wantSecrets = new Set(expected.secrets);
  const wantVars = new Set(expected.vars);
  return {
    count: bindings.length,
    types: [...types].sort(([a], [b]) => a.localeCompare(b)),
    extraSecrets: only(secrets, wantSecrets),
    missingSecrets: only(wantSecrets, secrets),
    extraVars: only(vars, wantVars),
    missingVars: only(wantVars, vars),
    shared,
    forbidden,
  };
}

/**
 * One config, read and judged.
 *   `pages`    true for a Cloudflare Pages config (no Worker rules apply)
 *   `workers`  the Workers it deploys; empty for a Pages config
 *   `problems` plain sentences; empty when it is fine
 */
export function inspectConfig(text, fileName) {
  const result = inspectText(text, fileName);
  const name = basename(String(fileName));
  if (!FILE_NAME.test(name)) {
    result.problems.unshift(
      `the file name ${JSON.stringify(name)} has a character that is not a letter, a digit, ` +
        '`.`, `_` or `-`. Rename the file.',
    );
  }
  return result;
}

function inspectText(text, fileName) {
  let parsed;
  try {
    parsed = parseConfig(text, fileName);
  } catch (error) {
    return {
      pages: false,
      workers: [],
      problems: [`cannot read the config, so it cannot be checked: ${error.message}`],
    };
  }
  const problems = accountIdProblems(parsed);
  if (parsed.pages) {
    problems.push(...pagesProblems(parsed));
    return { pages: true, workers: [], problems };
  }

  const workers = workersOf(parsed);
  const productionIds = new Map();
  // Route pattern -> the first production Worker that writes it.
  const productionPatterns = new Map();
  for (const w of workers) {
    if (w.kind !== 'production') continue;
    // A preview id of a production Worker is not a production store.
    for (const id of w.ids) {
      if (!PREVIEW_ID_KEYS.has(id.key)) productionIds.set(sameId(id), w.name);
    }
    for (const pattern of w.routePatterns) {
      if (!productionPatterns.has(pattern)) productionPatterns.set(pattern, w.name);
    }
  }

  for (const w of workers) {
    const where = w.env === null ? 'top level' : `[env.${w.env}]`;
    if (w.name === undefined) {
      problems.push(`${where}: no \`name\`, so the Worker cannot be told production from dev`);
      continue;
    }
    if (!WORKER_NAME.test(w.name)) {
      // The kind comes from the name, so there is nothing more to judge.
      problems.push(nameProblem(where, w.name, w.ownName));
      continue;
    }
    const label = `${where} (${w.name}, ${w.kind})`;

    // One Worker per app (XFO-2844). The old rules below still apply to a
    // Worker on the legacy list, until it is moved.
    if (w.kind !== 'production' && !isLegacy(w.name)) {
      const suffix = /-(dev|staging|test|preview)$/.exec(w.name)[1];
      problems.push(
        `${label}: ${w.env === null ? 'the name' : `the \`[env.${w.env}]\` block (deployed as ${w.name})`} ` +
          `ends in -${suffix}. One Worker per app: use a \`previews\` block (docs/WORKERS.md) and ` +
          '`npx wrangler preview --name <branch>` for development. A new -dev, -staging, -test or ' +
          '-preview Worker is not allowed (XFO-2844).',
      );
    }

    if (w.workers_dev === undefined) {
      problems.push(
        `${label}: no \`workers_dev\` line. Cloudflare's default is on. ` +
          (w.kind === 'preview'
            ? 'Write the value you want; `true` is allowed on a preview Worker.'
            : `Write \`workers_dev = ${w.kind === 'dev'}\`.`),
      );
    } else if (w.kind === 'production' && w.workers_dev) {
      problems.push(
        `${label}: \`workers_dev = true\` on a production Worker. Set it to false and use a ` +
          'custom domain. A dev Worker has a name that ends in -dev, -staging or -test; ' +
          'a preview Worker (no secret, no data store) ends in -preview.',
      );
    }

    if (w.preview_urls === undefined) {
      problems.push(
        `${label}: no \`preview_urls\` line. Cloudflare's default is on, and a preview URL ` +
          'serves old versions with the live bindings. ' +
          (w.kind === 'preview'
            ? 'Write the value you want; `true` is allowed on a preview Worker.'
            : 'Write `preview_urls = false`.'),
      );
    } else if (w.preview_urls && w.kind !== 'preview') {
      problems.push(
        `${label}: \`preview_urls = true\`. It must be false on every Worker, with no ` +
          'exception (XFO-2844): with it on, every old version of the Worker is served with ' +
          'the secrets it was uploaded with. A Preview uses a preview-only custom domain ' +
          '(`enabled = false`, `previews_enabled = true` on a route), never a preview URL ' +
          'on workers.dev. Only an old preview Worker on `LEGACY_NON_PROD` may still have it.',
      );
    }

    // A preview-only host (`enabled = false`) is not the Worker's address
    // (XFO-2844): the Worker needs another custom domain, and a domain that
    // serves Previews must not also serve production.
    for (const entry of w.routeEntries) {
      if (entry.previews_enabled === true && entry.enabled !== false) {
        problems.push(
          `${label}: ${entry.pattern === undefined ? 'a route' : `the route \`${entry.pattern}\``} ` +
            'has `previews_enabled = true` and no `enabled = false`. A domain that serves ' +
            'Previews is a preview-only host (`enabled = false`, `previews_enabled = true`), so ' +
            'that it never serves production (XFO-2844).',
        );
      }
    }
    const liveDomain =
      w.customDomain &&
      !(
        w.routeEntries.length > 0 &&
        !w.routeEntries.some((entry) => entry.custom_domain === true && entry.enabled !== false)
      );
    if (w.kind === 'production' && !liveDomain) {
      problems.push(
        `${label}: no custom domain. Add a route with \`custom_domain = true\`; with ` +
          '`workers_dev = false` it is the only address the Worker has.',
      );
    }

    if (w.kind !== 'production' && w.inheritsRoutes) {
      problems.push(
        `${label}: no \`routes\` line, so Wrangler gives it the top-level routes and the ` +
          `next ${w.kind} deploy takes the production address. Write \`routes = []\`.`,
      );
    }
    // A copied route line does what an inherited one does (XFO-1826). The
    // text must be the same; this is not a wildcard or overlap check.
    if (w.kind !== 'production') {
      for (const pattern of w.routePatterns) {
        if (!productionPatterns.has(pattern)) continue;
        problems.push(
          `${label}: writes the route \`${pattern}\`, and the production Worker ` +
            `${productionPatterns.get(pattern)} writes it too. The next ${w.kind} deploy takes ` +
            'that address from production. Give this Worker an address of its own, or write ' +
            '`routes = []`.',
        );
      }
    }
    if (w.kind === 'preview') problems.push(...previewProblems(w, label));
    else problems.push(...requestLogProblems(w, label));

    // The id of a dev Worker, and a preview id of any Worker (XFO-1839), must
    // not be the id of a production store of the same kind. The message
    // prints the id as it is written in this block.
    const said = new Set();
    for (const id of w.ids) {
      const isPreviewId = PREVIEW_ID_KEYS.has(id.key);
      if (!isPreviewId && w.kind !== 'dev') continue;
      const owner = productionIds.get(sameId(id));
      // An id that two bindings of the block write is named once.
      if (owner === undefined || said.has(`${id.key}:${sameId(id)}`)) continue;
      said.add(`${id.key}:${sameId(id)}`);
      problems.push(
        `${label}: shares ${id.key === 'id' ? id.store : id.key} ${id.text} with the ` +
          `production Worker ${owner}. ` +
          (isPreviewId
            ? `Wrangler uses \`${id.key}\` in place of the id when it runs the Worker for ` +
              'development (`wrangler dev` with a remote binding, `--preview`), so it must ' +
              'not be a production store. Give it a store of its own, or take the line out.'
            : 'A dev Worker has its own D1, KV and bucket.'),
      );
    }

    // D1 by name (XFO-1839). With `database_name` and no `database_id`,
    // Wrangler looks the name up and binds the database that has it
    // (`D1Handler.isConnectedToExistingResource`, in
    // `packages/deploy-helpers/src/deploy/helpers/provision-bindings.ts`,
    // workers-sdk 41bacf7; automatic provisioning, Wrangler 4.45.0 and
    // later). In a dev block that can be the production database, and there
    // is no id here to compare. Held on a production Worker too: with no id
    // there, a dev id has nothing to be compared with. A binding with no
    // name and no id gets a new database named after the Worker, and passes.
    if (w.d1.some((binding) => binding.name && !binding.id)) {
      problems.push(
        `${label}: a D1 binding writes \`database_name\` and no \`database_id\`. Wrangler ` +
          'then binds the database that has this name, and that can be the production one. ' +
          'Write the `database_id` line, or take `database_name` out to get a new database ' +
          'for this Worker.',
      );
    }
  }
  problems.push(...previewsBlockProblems(parsed, workers, productionIds));
  return {
    pages: false,
    workers,
    problems,
    previews: parsed.previews === null ? null : previewsExpected(parsed, productionIds),
  };
}

/** Problems in one config, as plain sentences. Empty when it is fine. */
export function checkConfig(text, fileName) {
  return inspectConfig(text, fileName).problems;
}

// ── Required settings (XFO-1984) ─────────────────────────────────────────────

/**
 * The list file that goes with a config, in the same directory: `wrangler.toml`
 * has `worker-required.json`, and a config used with `wrangler deploy
 * --config` has its own, `wrangler.production.toml` has
 * `worker-required.production.json`. One file for two configs would name
 * environments that one of them does not have.
 */
export function requiredFileName(configFile) {
  const middle = /^wrangler(?:\.(.+))?\.(?:toml|json|jsonc)$/i.exec(
    basename(String(configFile)),
  )?.[1];
  return middle ? `worker-required.${middle}.json` : 'worker-required.json';
}

/** A key of the list file that is safe to print, or a plain description. */
const shownKey = (key) =>
  /^[A-Za-z0-9_.-]{1,40}$/.test(key)
    ? `\`${key}\``
    : 'an entry whose key has a character outside letters, digits, `.`, `_` and `-`';

/**
 * What each Worker of one config must have set, and what is wrong with the
 * way the config and the list file say it (XFO-1984). Names only, here and in
 * every message: a value is never read, and a list entry that is not a name
 * is named by its place in the list, never by its text, because it can be a
 * value pasted by mistake.
 *
 *   - the secret names are `secrets.required` in the Wrangler config. Wrangler
 *     itself refuses a deploy when one is not set on the Worker. It does not
 *     inherit the key into an env block, so each block writes its own;
 *   - the var names are `vars` in the list file (`worker-required.json`),
 *     because Wrangler has no key for a required var.
 *
 * A production Worker (and the top level, always) must have both. A dev Worker
 * must have `secrets.required` and a list entry only when it writes them.
 * A preview Worker has neither: it has no secret and no data store.
 *
 * `listText` is the text of the list file, `undefined` when there is none.
 * Gives `needs`: for each Worker (key `null` for the top level) the names that
 * pass every rule, and the totals for the `ok` line.
 */
export function requiredIn(workers, listText, listName) {
  const problems = [];
  const needs = new Map();
  const subject = workers.filter(
    (w) => w.kind !== 'preview' && w.name !== undefined && WORKER_NAME.test(w.name),
  );
  const mustList = subject.filter((w) => w.env === null || w.kind === 'production');
  // The list key of the top level is `production`. When an env block has that
  // name, the block keeps it (a live Worker is not renamed for the list) and the
  // top level is `top-level`.
  const topKey = workers.some((w) => w.env === 'production') ? 'top-level' : 'production';
  const keyOf = (w) => w.env ?? topKey;
  const labelOf = (w) =>
    `${w.env === null ? 'top level' : `[env.${w.env}]`} (${w.name}, ${w.kind})`;

  for (const w of subject) {
    const label = labelOf(w);
    const secrets = new Set();
    if (w.secretsProblem !== null) {
      problems.push(
        `${label}: ${w.secretsProblem}. Write \`required = ["NAME", ...]\` in \`[secrets]\`.`,
      );
    } else if (w.secrets === null) {
      if (mustList.includes(w)) {
        problems.push(
          `${label}: no \`secrets.required\`. List the name of each secret this Worker needs, ` +
            'or write `required = []` for none. Wrangler then refuses a deploy that lacks ' +
            'one, and `worker:verify` reads them back. `secrets` is not inherited: each env ' +
            'block writes its own list.',
        );
      }
    } else {
      w.secrets.forEach((name, index) => {
        if (name === null || !SETTING_NAME.test(name)) {
          problems.push(
            `${label}: entry ${index + 1} of \`secrets.required\` is not a name. A name has ` +
              'letters, digits and `_`, and does not start with a digit. List the name of the ' +
              'secret, never its value.',
          );
        } else if (w.vars.has(name)) {
          problems.push(
            `${label}: \`${name}\` is in \`secrets.required\` and is also a key in \`vars\`. ` +
              'A `vars` line is plain config, readable in the repo and the dashboard. Take it ' +
              'out of `vars` and set it with `wrangler secret put`.',
          );
        } else {
          secrets.add(name);
        }
      });
    }
    needs.set(w.env, { vars: [], secrets: [...secrets] });
  }

  if (listText === undefined) {
    if (mustList.length > 0) {
      problems.push(
        `no \`${listName}\` next to the config. Write it: \`{ "production": { "vars": [] } }\`, ` +
          'with the name of each plain var the Worker needs in the list (an empty list says ' +
          'it needs none). It is a list of names, never values. Add one entry for each ' +
          'production env block too. See "Required settings" in docs/WORKERS.md.',
      );
    }
    return { problems, needs, vars: 0, secrets: totalOf(needs, 'secrets') };
  }

  let data;
  try {
    data = JSON.parse(listText.replace(/^﻿/, ''));
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    refuseProtoKey(data);
  } catch {
    problems.push(
      `${listName} is not a JSON object that can be read (comments are not allowed in it, and ` +
        'a key named `__proto__` is refused). Write `{ "production": { "vars": [] } }`.',
    );
    return { problems, needs, vars: 0, secrets: totalOf(needs, 'secrets') };
  }

  const byKey = new Map(subject.map((w) => [keyOf(w), w]));
  const others = new Set(workers.map(keyOf));
  for (const [key, entry] of Object.entries(data)) {
    const w = byKey.get(key);
    if (w === undefined) {
      problems.push(
        `${listName}: ${shownKey(key)} ` +
          (others.has(key)
            ? 'is a preview Worker (or has no Worker name). It has no secret and needs no list. ' +
              'Take the entry out.'
            : 'is not an environment of the config. The top level is `production` (`top-level` when an env block is named `production`); an env ' +
              'block has the name of the block. Take the entry out, or fix the key.'),
      );
      continue;
    }
    const label = labelOf(w);
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`${listName}: ${label}: the entry is not an object like \`{ "vars": [] }\`.`);
      continue;
    }
    if (Object.hasOwn(entry, 'secrets')) {
      problems.push(
        `${listName}: ${label}: a \`secrets\` key. Secret names are not listed here: write ` +
          'them as `secrets.required` in the Wrangler config, so that Wrangler refuses a deploy ' +
          'that lacks one.',
      );
    }
    if (Object.keys(entry).some((name) => name !== 'vars' && name !== 'secrets')) {
      problems.push(`${listName}: ${label}: the entry has a key other than \`vars\`. Take it out.`);
    }
    if (!Array.isArray(entry.vars)) {
      problems.push(`${listName}: ${label}: no \`vars\` list. Write \`"vars": []\` for none.`);
      continue;
    }
    const vars = new Set();
    entry.vars.forEach((name, index) => {
      if (typeof name !== 'string' || !SETTING_NAME.test(name)) {
        problems.push(
          `${listName}: ${label}: entry ${index + 1} of \`vars\` is not a name. A name has ` +
            'letters, digits and `_`, and does not start with a digit. List the name of the ' +
            'var, never its value.',
        );
      } else if (needs.get(w.env).secrets.includes(name)) {
        problems.push(
          `${listName}: ${label}: \`${name}\` is a var here and a secret in ` +
            '`secrets.required`. A name is one or the other.',
        );
      } else if (!w.vars.has(name)) {
        problems.push(
          `${listName}: ${label}: \`${name}\` is not a key in \`vars\` of this Worker. Wrangler ` +
            'does not copy `vars` into an env block: write the var in this block, or take ' +
            'the name off the list.',
        );
      } else {
        vars.add(name);
      }
    });
    needs.get(w.env).vars = [...vars];
  }
  for (const w of mustList) {
    const key = keyOf(w);
    if (!Object.hasOwn(data, key)) {
      problems.push(
        `${listName}: no ${shownKey(key)} entry for ${labelOf(w)}. Write ` +
          `\`{ "vars": [] }\` for it, or the names of its plain vars.`,
      );
    }
  }
  return { problems, needs, vars: totalOf(needs, 'vars'), secrets: totalOf(needs, 'secrets') };
}

function totalOf(needs, kind) {
  return [...needs.values()].reduce((sum, need) => sum + need[kind].length, 0);
}

/**
 * The list file next to `file`, under `root` (`file` may be absolute, as
 * `--config` allows: the same `resolve` as the config read). `text` is
 * `undefined` when there is none. `error` is set when it is there and cannot be read.
 */
function readRequiredFile(root, file) {
  const name = requiredFileName(file);
  try {
    return { name, text: readFileSync(resolve(root, dirname(file), name), 'utf8') };
  } catch (error) {
    if (error.code === 'ENOENT') return { name, text: undefined };
    return { name, text: undefined, error: `cannot read ${name} (${error.code ?? 'error'})` };
  }
}

/** Every Wrangler config under `root`, as paths relative to it. */
export function findConfigs(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else if (CONFIG_NAME.test(entry.name)) {
        found.push(relative(root, join(dir, entry.name)));
      }
    }
  };
  walk(root);
  return found.sort();
}

// ── Never promote a Preview (XFO-2844, owner XFO-396) ────────────────────────

/**
 * Commands that put a Preview, or an uploaded version, on production. The
 * release is one thing: `wrangler deploy`, a new upload built from `main`
 * with the production settings. A Preview and a version run with the settings
 * they were uploaded with, so promoting one makes them production.
 * A rollback is a human step, never CI.
 */
const WRANGLER = String.raw`\bwrangler(?:@[A-Za-z0-9._^~-]+)?`;
const PROMOTE_RULES = [
  [
    new RegExp(`${WRANGLER}\\s+versions\\s+deploy\\b`),
    '`wrangler versions deploy` puts an uploaded version on production',
  ],
  [
    new RegExp(`${WRANGLER}\\s+versions\\s+upload\\b`),
    '`wrangler versions upload` makes a version with a URL of its own and the production bindings',
  ],
  [
    /--preview-alias\b/,
    '`--preview-alias` makes a version URL that runs with the production bindings and secrets (XFO-1789)',
  ],
  [new RegExp(`${WRANGLER}\\s+rollback\\b`), '`wrangler rollback` is a human step, never CI'],
  [
    new RegExp(`${WRANGLER}\\s+preview\\s+(?:promote|deploy|publish|release)\\b`),
    'a Preview is never promoted or deployed to production',
  ],
  [
    new RegExp(`${WRANGLER}\\s+deploy\\b[^\\n]*--(?:preview|name\\s+pr-|name=pr-)`),
    '`wrangler deploy` of a Preview',
  ],
];
const DEPLOY = new RegExp(`${WRANGLER}\\s+deploy\\b`);

/** The text of a file with its full-line `#` comments blanked, line numbers kept. */
const withoutCommentLines = (text) =>
  text
    .split('\n')
    .map((line) => (/^\s*#/.test(line) ? '' : line))
    .join('\n');

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** The event names of the `on:` block of a workflow, or `null` when it cannot be read. */
function workflowEvents(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^(?:on|"on"|'on')\s*:/.test(line));
  if (start === -1) return null;
  const head = lines[start].replace(/^(?:on|"on"|'on')\s*:/, '').trim();
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line) && !/^\s*#/.test(line)) break;
    body.push(line);
  }
  if (head !== '') {
    // `on: push`, `on: [push, pull_request]`, `on: { push: ... }`
    const inline = head.replace(/#.*$/, '').replace(/[[\]{}"']/g, ' ');
    return {
      events: inline
        .split(/[\s,]+/)
        .map((w) => w.replace(/:.*$/, ''))
        .filter(Boolean),
      body: head,
    };
  }
  const indent = body.find((line) => /\S/.test(line) && !/^\s*#/.test(line))?.match(/^\s*/)[0];
  if (indent === undefined) return null;
  const events = body
    .filter((line) => line.startsWith(indent) && !line.startsWith(`${indent} `) && /\S/.test(line))
    .map((line) => line.trim().replace(/^["']|["']?\s*:.*$/g, ''))
    .filter((word) => word !== '' && !word.startsWith('#'));
  return { events, body: body.join('\n') };
}

/**
 * What is wrong with a workflow, or a `package.json`, about releasing a Worker
 * (XFO-2844). `kind` is 'workflow' or 'package'. Gives `{ line, message }`
 * items; a message never prints the line itself (it can hold a token).
 */
export function promotionProblems(text, kind) {
  const problems = [];
  const code = withoutCommentLines(text);
  for (const [pattern, why] of PROMOTE_RULES) {
    for (const m of code.matchAll(new RegExp(pattern.source, 'g'))) {
      problems.push({
        line: lineOf(code, m.index),
        message: `${why}. Never promote a Preview: a release is a new \`wrangler deploy\` from \`main\`.`,
      });
    }
  }
  if (kind !== 'workflow') return problems;
  const deploy = DEPLOY.exec(code);
  if (deploy) {
    const on = workflowEvents(text);
    const onlyPushToMain =
      on !== null &&
      on.events.length === 1 &&
      on.events[0] === 'push' &&
      (/branches\s*:\s*\[\s*["']?main["']?\s*\]/.test(on.body) ||
        /branches\s*:\s*\n\s*-\s*["']?main["']?\s*(?:\n|$)/.test(on.body)) &&
      !/branches-ignore|tags|paths/.test(on.body);
    if (!onlyPushToMain) {
      problems.push({
        line: lineOf(code, deploy.index),
        message:
          '`wrangler deploy` in a workflow that does not run only on `push` to `main`. The only ' +
          'production path is `wrangler deploy` in a workflow whose one trigger is ' +
          '`on: push: branches: [main]`; put it in a file of its own.',
      });
    }
  }
  return problems;
}

/** Every workflow and `package.json` under `root`, judged. `[{ file, problems }]`, failing ones only. */
function promotionFindings(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else if (entry.name === 'package.json') {
        found.push([relative(root, join(dir, entry.name)), 'package']);
      }
    }
  };
  walk(root);
  const flows = join(root, '.github', 'workflows');
  try {
    for (const entry of readdirSync(flows, { withFileTypes: true })) {
      if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
        found.push([relative(root, join(flows, entry.name)), 'workflow']);
      }
    }
  } catch {
    // No workflows directory.
  }
  const out = [];
  for (const [file, kind] of found) {
    let text = readFileSync(join(root, file), 'utf8');
    if (kind === 'package') {
      try {
        // Only what a script runs: `scripts` values, one per line.
        text = Object.values(JSON.parse(text).scripts ?? {})
          .filter((v) => typeof v === 'string')
          .join('\n');
      } catch {
        // Not JSON that can be read: scan the whole text.
      }
    }
    const problems = promotionProblems(text, kind);
    if (problems.length > 0) out.push({ file, problems });
  }
  return out;
}

// ── Commands ─────────────────────────────────────────────────────────────────

/**
 * Text from a config, safe to print: a control character (a new line, an
 * escape code) or a character that reorders text is printed as `\uXXXX`. A
 * JSON key or value can hold any of them, and one new line in the output can
 * fake an `ok` line (XFO-1821).
 */
const oneLine = (text) =>
  String(text).replace(
    /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

const USAGE =
  'Usage: worker-config.mjs check | verify [--config <path>] [--env <name>] [--previews] [--print] | preview-secrets [--config <path>]';
// `true`: the option takes a value.
const OPTIONS = new Map([
  ['root', true],
  ['config', true],
  ['env', true],
  ['print', false],
  ['previews', false],
]);

/**
 * Throws on anything it cannot place. An option that is dropped silently
 * makes `verify` read back the top-level (production) Worker with exit 0:
 * `--env` with no value, `--evn dev`, `--env=dev` all did (XFO-1804).
 */
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      out._.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    const key = token.slice(2, eq === -1 ? undefined : eq);
    if (!OPTIONS.has(key)) throw new Error(`unknown option --${key}`);
    if (!OPTIONS.get(key)) {
      if (eq !== -1) throw new Error(`--${key} takes no value`);
      out[key] = true;
      continue;
    }
    const value = eq === -1 ? argv[++i] : token.slice(eq + 1);
    if (value === undefined || value === '' || value.startsWith('--')) {
      throw new Error(`--${key} needs a value`);
    }
    out[key] = value;
  }
  if (out._.length !== 1) {
    throw new Error(out._.length === 0 ? 'no command' : `cannot place \`${out._[1]}\``);
  }
  return out;
}

function runCheck(root) {
  const configs = findConfigs(root);
  // Never promote a Preview (XFO-2844): the workflows and `package.json` scripts.
  let failed = 0;
  for (const { file, problems } of promotionFindings(root)) {
    failed++;
    console.error(`FAIL  ${oneLine(file)}`);
    for (const { line, message } of problems) {
      console.error(`      - line ${line}: ${oneLine(message)}`);
    }
  }
  if (configs.length === 0) {
    if (failed > 0) return 1;
    console.log('No Wrangler config in this repo. Nothing to check.');
    return 0;
  }
  for (const file of configs) {
    const { pages, workers, problems, previews } = inspectConfig(
      readFileSync(join(root, file), 'utf8'),
      file,
    );
    // The names each Worker needs (XFO-1984). A Pages config has no Worker.
    // A config that cannot be read has no Workers to list: its own message is enough.
    const list = readRequiredFile(root, file);
    const required =
      workers.length === 0
        ? { problems: [], vars: 0, secrets: 0 }
        : requiredIn(workers, list.text, list.name);
    if (list.error !== undefined) {
      if (workers.length > 0) problems.push(list.error);
    } else {
      problems.push(...required.problems);
    }
    // The whole path is on the `ok` line, so each directory in it has the
    // rule of the file name (XFO-1832). `verify --config <path>` does not.
    const oddDirs = dirname(file)
      .split(sep)
      .filter((dir) => !FILE_NAME.test(dir));
    for (const dir of oddDirs.reverse()) {
      problems.unshift(
        `the directory name ${JSON.stringify(dir)} has a character that is not a letter, a ` +
          'digit, `.`, `_` or `-`. Rename the directory or move the file.',
      );
    }
    if (problems.length === 0) {
      // The kind comes from the name only. Print both so a reviewer sees them.
      console.log(
        pages
          ? `skip  ${oneLine(file)} (Pages project)`
          : `ok    ${oneLine(file)}  (${workers.map((w) => `${w.name}: ${w.kind}`).join(', ')}; ` +
              `required: ${required.vars} vars, ${required.secrets} secrets` +
              (previews
                ? `; previews block: ${previews.vars.length} vars, ${previews.secrets.length} secrets`
                : '') +
              ')',
      );
      continue;
    }
    failed++;
    console.error(`FAIL  ${oneLine(file)}`);
    for (const problem of problems) console.error(`      - ${oneLine(problem)}`);
  }
  if (failed > 0) {
    console.error(
      '\nSee docs/WORKERS.md. A missing line means "public" on Cloudflare (XFO-1800), and a ' +
        'name missing from the required list means a Worker can go live without it (XFO-1984).',
    );
    return 1;
  }
  return 0;
}

async function cloudflareRead(token, apiPath) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${apiPath}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = await response.json();
  if (!response.ok || json.success !== true) {
    const detail = (json.errors ?? []).map((e) => `${e.code} ${e.message}`).join('; ');
    throw new Error(`HTTP ${response.status} ${detail}`);
  }
  return json;
}

/**
 * `verify --previews` (XFO-2844): reads the Previews Base config of the
 * top-level Worker and compares it with the file. Counts and names only.
 * The read is `GET /accounts/{account}/workers/workers/{name}`, field
 * `previews_base_config.env` (the call Wrangler's `preview base-config` makes).
 */
async function runVerifyPreviews(file, workers, previews, args) {
  if (!previews) {
    console.error(`${oneLine(file)} has no [previews] block. Nothing was read back.`);
    return 2;
  }
  if (args.env !== undefined) {
    console.error('--previews reads the Previews of the top-level Worker: do not pass --env.');
    return 2;
  }
  const worker = workers[0];
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? worker.accountId;
  if (accountId !== undefined && !ACCOUNT_ID.test(accountId)) {
    console.error(
      'CLOUDFLARE_ACCOUNT_ID is not an account id (32 characters, each a digit or a letter ' +
        'from a to f, lowercase). Nothing was read back.',
    );
    return 2;
  }
  const path = `/accounts/${accountId ?? '{account}'}/workers/workers/${worker.name}`;
  const subPath = `/accounts/${accountId ?? '{account}'}/workers/scripts/${worker.name}/subdomain`;
  const requests =
    `GET ${subPath}\nexpected result: {"enabled":false,"previews_enabled":false} ` +
    '(no workers.dev address, no preview URLs: Previews use a preview-only custom domain)\n' +
    `GET ${path}\nexpected result: \`previews_base_config.env\` has ` +
    `${previews.secrets.length} secret_text bindings (names: the \`secrets.preview\` list) and ` +
    `${previews.vars.length} plain_text or json vars (names: \`[previews.vars]\`), ` +
    'no service, secrets_store_secret or workflow binding, and no data binding with a production id of the file';
  if (args.print) {
    console.log(requests);
    return 0;
  }
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token || !accountId) {
    console.error(
      `Cannot read the Previews of ${worker.name} back: ` +
        (token
          ? 'no account id (CLOUDFLARE_ACCOUNT_ID or `account_id` in the config).'
          : tokenNotSet('npm run worker:verify -- --previews')) +
        `\nThe release stops here. With no token, read it through the Cloudflare connector:\n  ${requests}`,
    );
    return 2;
  }
  let env;
  let subdomain;
  try {
    subdomain = (await cloudflareRead(token, subPath)).result;
    const result = (await cloudflareRead(token, path)).result;
    env = result?.previews_base_config?.env ?? {};
    if (env === null || typeof env !== 'object' || Array.isArray(env)) {
      throw new Error('`previews_base_config.env` is not an object');
    }
  } catch (error) {
    console.error(`Cannot read the Previews of ${worker.name} back: ${error.message}`);
    return 2;
  }
  const diff = comparePreviewsBase(previews, env);
  const types = diff.types.map(([type, n]) => `${type} ${n}`).join(', ');
  console.log(
    `${worker.name}: Previews Base has ${diff.count} binding${diff.count === 1 ? '' : 's'}` +
      (types ? ` (${types})` : '') +
      `; the file lists ${previews.vars.length} vars, ${previews.secrets.length} secrets`,
  );
  const lines = [];
  if (subdomain?.enabled !== false || subdomain?.previews_enabled !== false) {
    lines.push(
      `MISMATCH on workers.dev. Expected {"enabled":false,"previews_enabled":false}, ` +
        `Cloudflare has ${JSON.stringify({ enabled: subdomain?.enabled, previews_enabled: subdomain?.previews_enabled })}. ` +
        'Previews use a preview-only custom domain, never a workers.dev address (XFO-2844).',
    );
  }
  if (diff.extraSecrets.length > 0) {
    lines.push(
      `MISMATCH on secrets. ${diff.extraSecrets.length} secret${diff.extraSecrets.length === 1 ? '' : 's'} ` +
        `on the Previews that \`secrets.preview\` does not list: ${diff.extraSecrets.join(', ')}. ` +
        'Delete each with `npx wrangler preview base-config secret delete NAME`, or list it.',
    );
  }
  if (diff.missingSecrets.length > 0) {
    lines.push(
      `MISMATCH on secrets. ${diff.missingSecrets.length} of the ${previews.secrets.length} in ` +
        `\`secrets.preview\` are not set on the Previews: ${diff.missingSecrets.join(', ')}. ` +
        'Set each with `npx wrangler preview base-config secret put NAME` (test or sandbox key only).',
    );
  }
  if (diff.extraVars.length > 0 || diff.missingVars.length > 0) {
    lines.push(
      `MISMATCH on vars. The Previews Base has ${diff.extraVars.length} var(s) the file does not ` +
        `write (${diff.extraVars.join(', ') || 'none'}) and lacks ${diff.missingVars.length} that ` +
        `\`[previews.vars]\` writes (${diff.missingVars.join(', ') || 'none'}).`,
    );
  }
  if (diff.shared > 0) {
    lines.push(
      `MISMATCH on data stores. ${diff.shared} Previews Base binding${diff.shared === 1 ? '' : 's'} ` +
        'use a production store id of the file. A Preview has test data only.',
    );
  }
  if (diff.forbidden > 0) {
    lines.push(
      `MISMATCH on bindings. ${diff.forbidden} Previews Base binding${diff.forbidden === 1 ? '' : 's'} ` +
        'of type service, secrets_store_secret or workflow: they reach production.',
    );
  }
  if (lines.length > 0) {
    for (const line of lines) console.error(line);
    console.error('The release stops here. See "Previews" in docs/WORKERS.md.');
    return 1;
  }
  console.log('Previews Base read-back matches the config.');
  return 0;
}

async function runVerify(root, args) {
  let file = args.config;
  if (file === undefined) {
    const configs = findConfigs(root);
    if (configs.length !== 1) {
      console.error(
        configs.length === 0
          ? 'No Wrangler config found.'
          : `More than one Wrangler config (${configs.map(oneLine).join(', ')}). ` +
              'Pass --config <path>.',
      );
      return 2;
    }
    file = configs[0];
  }
  const text = readFileSync(resolve(root, file), 'utf8');
  const { pages, workers, problems, previews } = inspectConfig(text, file);
  if (problems.length > 0) {
    console.error(`${oneLine(file)} does not pass \`npm run worker:check\`. Fix that first:`);
    for (const problem of problems) console.error(`  - ${oneLine(problem)}`);
    return 1;
  }
  if (pages) {
    console.error(
      `${oneLine(file)} is a Cloudflare Pages project (\`pages_build_output_dir\`), not a Worker. ` +
        'There is no Worker setting to read back. Nothing was read back.\n' +
        'For a Worker in the same repo, pass --config <path>.',
    );
    return 2;
  }

  if (args.previews) return runVerifyPreviews(file, workers, previews, args);

  const env = args.env ?? null;
  const worker = workers.find((w) => w.env === env);
  if (!worker) {
    console.error(`${oneLine(file)} has no [env.${env}] block.`);
    return 2;
  }
  const isPreview = worker.kind === 'preview';
  // The names this Worker must have set (XFO-1984). A preview Worker has none.
  let needs = { vars: [], secrets: [] };
  if (!isPreview) {
    const list = readRequiredFile(root, file);
    if (list.error !== undefined || list.text === undefined) {
      console.error(
        `${list.error ?? `No ${list.name} next to ${oneLine(file)}`}, so the names this Worker ` +
          'needs cannot be read back. Nothing was read back.\n' +
          'Write the list: see "Required settings" in docs/WORKERS.md.',
      );
      return 2;
    }
    const required = requiredIn(workers, list.text, list.name);
    if (required.problems.length > 0) {
      console.error(`${oneLine(file)} does not pass \`npm run worker:check\`. Fix that first:`);
      for (const problem of required.problems) console.error(`  - ${oneLine(problem)}`);
      return 1;
    }
    needs = required.needs.get(worker.env);
  }
  const expected = { enabled: worker.workers_dev, previews_enabled: worker.preview_urls };
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? worker.accountId;
  // The config value passed `check` above. The variable has the same rule: it
  // goes into the path of every read (XFO-1832). The value is not printed; a
  // wrong one can be a token pasted into the wrong variable.
  if (accountId !== undefined && !ACCOUNT_ID.test(accountId)) {
    console.error(
      'CLOUDFLARE_ACCOUNT_ID is not an account id (32 characters, each a digit or a letter ' +
        'from a to f, lowercase). Nothing was read back.',
    );
    return 2;
  }
  const script = `/accounts/${accountId ?? '{account}'}/workers/scripts/${worker.name}`;
  const path = `${script}/subdomain`;
  // A preview Worker is public, so it must hold no secret. The config cannot
  // show a secret; only Cloudflare can (XFO-1815).
  const secretsPath = isPreview || needs.secrets.length > 0 ? `${script}/secrets` : null;
  // The config check sees the file. A binding added in the dashboard is not
  // in the file; only Cloudflare can show it (XFO-1826).
  const settingsPath = isPreview || needs.vars.length > 0 ? `${script}/settings` : null;
  const allowedTypes = [...PREVIEW_BINDING_TYPES].join(', ');
  const requests =
    `GET ${path}\nexpected result: ${JSON.stringify(expected)}` +
    (secretsPath
      ? `\nGET ${secretsPath}\nexpected result: ` +
        (isPreview
          ? '[] (a preview Worker has no secret)'
          : `a list with an item named each of: ${needs.secrets.join(', ')}`)
      : '') +
    (settingsPath
      ? `\nGET ${settingsPath}\nexpected result: \`bindings\` is a list, and ` +
        (isPreview
          ? `each item has the type ${allowedTypes} (a preview Worker has no other binding)`
          : `an item named each of ${needs.vars.join(', ')} has the type plain_text or json`)
      : '');

  if (args.print) {
    console.log(requests);
    return 0;
  }

  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token || !accountId) {
    console.error(
      `Cannot read ${worker.name} back: ` +
        (token
          ? 'no account id (CLOUDFLARE_ACCOUNT_ID or `account_id` in the config).'
          : tokenNotSet('npm run worker:verify')) +
        '\nThe release stops here. With no token, read it through the Cloudflare connector:' +
        `\n  ${requests.replaceAll('\n', '\n  ')}`,
    );
    return 2;
  }

  const read = (apiPath) => cloudflareRead(token, apiPath);

  let body;
  let secretCount = 0;
  let bindingCount = 0;
  const secretNames = new Set();
  const varNames = new Set();
  const badTypes = new Map(); // binding type -> how many
  try {
    body = await read(path);
    if (secretsPath) {
      const secrets = (await read(secretsPath)).result;
      if (!Array.isArray(secrets)) throw new Error('the secrets read returned no list');
      // Names only come back, never values. Print the count, not the names.
      secretCount = secrets.length;
      // Kept to look the required names up. Never printed.
      for (const secret of secrets) {
        if (typeof secret?.name === 'string') secretNames.add(secret.name);
      }
    }
    if (settingsPath) {
      const bindings = (await read(settingsPath)).result?.bindings;
      if (!Array.isArray(bindings)) throw new Error('the settings read returned no bindings list');
      bindingCount = bindings.length;
      // Types only. A binding name can say what it is for; do not print it.
      for (const binding of bindings) {
        const type = typeof binding?.type === 'string' ? binding.type : 'no type';
        if (isPreview && !PREVIEW_BINDING_TYPES.has(type)) {
          badTypes.set(type, (badTypes.get(type) ?? 0) + 1);
        }
        // A var is a `plain_text` binding, or `json` for a value that is not a string.
        if ((type === 'plain_text' || type === 'json') && typeof binding.name === 'string') {
          varNames.add(binding.name);
        }
      }
    }
  } catch (error) {
    console.error(`Cannot read ${worker.name} back: ${error.message}`);
    return 2;
  }

  const actual = {
    enabled: body.result?.enabled,
    previews_enabled: body.result?.previews_enabled,
  };
  const wrong = Object.keys(expected).filter((key) => actual[key] !== expected[key]);
  console.log(
    `${worker.name}: workers.dev ${actual.enabled}, preview URLs ${actual.previews_enabled}` +
      (isPreview && secretsPath ? `, secrets ${secretCount}` : '') +
      (isPreview && settingsPath ? `, bindings ${bindingCount}` : '') +
      (isPreview ? '' : `, required ${needs.vars.length} vars, ${needs.secrets.length} secrets`),
  );
  const badCount = [...badTypes.values()].reduce((sum, n) => sum + n, 0);
  if (badCount > 0) {
    const types = [...badTypes]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([type, n]) => `${type} (${n})`)
      .join(', ');
    console.error(
      `MISMATCH on bindings. ${worker.name} is a preview Worker and has ${badCount} ` +
        `binding${badCount === 1 ? '' : 's'} of a type it must not have: ${types}. ` +
        `Expected only ${allowedTypes}: its address is public.\n` +
        'The release stops here. See "Preview Workers" in docs/WORKERS.md.',
    );
  }
  // The names only, and only the ones that are missing (XFO-1984): never a
  // value, and never the names that are there.
  const missingSecrets = needs.secrets.filter((name) => !secretNames.has(name));
  const missingVars = needs.vars.filter((name) => !varNames.has(name));
  if (missingSecrets.length > 0) {
    console.error(
      `MISMATCH on required secrets. ${worker.name} lacks ${missingSecrets.length} of the ` +
        `${needs.secrets.length} the config requires: ${missingSecrets.join(', ')}.\n` +
        'The release stops here. Put each one on this Worker with `wrangler secret put NAME` ' +
        '(`--env <name>` for an env block), then read it back again. See "Required settings" ' +
        'in docs/WORKERS.md.',
    );
  }
  if (missingVars.length > 0) {
    console.error(
      `MISMATCH on required vars. ${worker.name} lacks ${missingVars.length} of the ` +
        `${needs.vars.length} that ${requiredFileName(file)} requires, as a plain var: ` +
        `${missingVars.join(', ')}.\n` +
        'The release stops here. A var comes from the `vars` lines of the config when the ' +
        'Worker is deployed: deploy again, or take the name off the list. See "Required ' +
        'settings" in docs/WORKERS.md.',
    );
  }
  if (isPreview && secretCount > 0) {
    console.error(
      `MISMATCH on secrets. ${worker.name} is a preview Worker and has ${secretCount} ` +
        `secret${secretCount === 1 ? '' : 's'}. Expected none: its address is public.\n` +
        'The release stops here. See "Preview Workers" in docs/WORKERS.md.',
    );
  }
  if (wrong.length > 0) {
    console.error(
      `MISMATCH on ${wrong.join(' and ')}. Expected ${JSON.stringify(expected)}, ` +
        `Cloudflare has ${JSON.stringify(actual)}.\n` +
        'The release stops here. Do not send traffic to this Worker until the two agree: ' +
        'see "When the read-back differs" in docs/WORKERS.md.',
    );
  }
  if (
    wrong.length > 0 ||
    (isPreview && secretCount > 0) ||
    badCount > 0 ||
    missingSecrets.length > 0 ||
    missingVars.length > 0
  ) {
    return 1;
  }
  console.log('Read-back matches the config.');
  return 0;
}

/**
 * `preview-secrets`: the names in `secrets.preview`, one on each line, for CI
 * to set the Previews Base secrets from the GitHub `preview` environment
 * (XFO-2844). Names only. Exit 1 when the config fails the check, so CI never
 * sets a secret for a config that is not allowed.
 */
function runPreviewSecrets(root, args) {
  const configs = args.config === undefined ? findConfigs(root) : [args.config];
  if (configs.length !== 1) {
    console.error(
      configs.length === 0
        ? 'No Wrangler config found.'
        : `More than one Wrangler config (${configs.map(oneLine).join(', ')}). Pass --config <path>.`,
    );
    return 2;
  }
  const { problems, previews } = inspectConfig(
    readFileSync(resolve(root, configs[0]), 'utf8'),
    configs[0],
  );
  if (problems.length > 0) {
    console.error(`${oneLine(configs[0])} does not pass \`npm run worker:check\`. Fix that first.`);
    return 1;
  }
  for (const name of previews?.secrets ?? []) console.log(name);
  return 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (invokedDirectly) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}. Nothing was checked or read back.\n${USAGE}`);
    process.exit(2);
  }
  const root = resolve(args.root ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  const command = args._[0];
  if (command === 'check') {
    process.exit(runCheck(root));
  } else if (command === 'verify') {
    process.exit(await runVerify(root, args));
  } else if (command === 'preview-secrets') {
    process.exit(runPreviewSecrets(root, args));
  } else {
    console.error(USAGE);
    process.exit(2);
  }
}
