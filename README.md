# XFour Website
[![forthebadge](https://forthebadge.com/images/badges/built-with-love.svg)](https://forthebadge.com) [![forthebadge](https://forthebadge.com/images/badges/contains-cat-gifs.svg)](https://forthebadge.com)

The XFour corporate website.

Built with [Astro](https://astro.build/). The look is Bootstrap 5, originally
from [BootStrap Studio](https://bootstrapstudio.io/).
View at [www.xfour.co.uk](https://www.xfour.co.uk).

## How the site is put together

Everything lives in the `x4-website` directory.

| Path | What is in it |
| --- | --- |
| `src/pages` | One file per page. The file name is the URL: `src/pages/about-us.astro` is served at `/about-us`. |
| `src/layouts` | `BaseLayout.astro` holds the head tags, navigation and footer for the public pages. `ErrorLayout.astro` is the 404 and 503 shell. |
| `src/components` | The navigation, the footer and the live chat tag. |
| `public` | Images, CSS, JavaScript, `robots.txt`, `sitemap.xml`, `_headers`. Copied into the build as they are, so every asset URL stays where it is. |
| `dist` | The built site. Not in git — it is made on every deploy. |

**Change the navigation, the footer or a head tag in one place only.** Before
Astro, each of the eleven pages carried its own copy of all three, and they
drifted apart. That is what this structure exists to prevent.

Two things worth knowing:

* A new page needs no routing. Add the file to `src/pages` and the URL exists.
  It only needs a navigation edit if it belongs in the menu.
* The `title`, `description` and Open Graph tags come from the two props a page
  passes to `BaseLayout`. The canonical URL is worked out from the page's own
  address, so it cannot be copied from another page by mistake.

## Deploying

**The site deploys itself. Do not run `wrangler deploy` on your laptop.**

One Cloudflare Worker, `x4-website`, is connected to this repository with
[Cloudflare Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/).
Cloudflare watches the repository and builds it:

| Push to | Worker | Build command | Deploy command | Result |
| --- | --- | --- | --- | --- |
| `main` | `x4-website` | `npm ci` | `npx wrangler deploy` | Live on [www.xfour.co.uk](https://www.xfour.co.uk) |

It runs in the `x4-website` directory. Wrangler runs the Astro build itself
before it uploads anything — `wrangler.jsonc` sets `build.command` to
`npm run build` — so the commands above are the whole pipeline.

A pull request is not deployed to production. Workers Builds builds every push
to a branch other than `main` as a **Preview** of `x4-website` (`npm ci && npm run
build`, then `npx wrangler preview`; XFO-4528), and the Cloudflare GitHub app
comments the Preview URL on the pull request. The **Test** GitHub Actions
workflow (`.github/workflows/test.yml`) runs `npm test`. So: open a pull request,
wait for the **Test** check and the Cloudflare comment, follow the URL, look at
the site in a browser, then merge. What is on `main` is what is live.

### Previews

One Worker per app (XFO-2850, XFO-2844, 9 Dec 2026). There is no
`x4-website-preview` Worker and no `env` block in `wrangler.jsonc`. A pull
request runs as a **Worker Preview** of `x4-website`: `wrangler preview` (name = the branch), with the `previews` block of `wrangler.jsonc` and nothing else.
Production vars, bindings and secrets are never copied to a Preview. Three
rules sit behind that, all tested in `test/preview-config.test.mjs`,
`test/access.test.mjs` and `test/enquiry.test.mjs`:

1. **Only www.xfour.co.uk runs code that has the CRM key.** The production
   Worker has `workers_dev: false` and `preview_urls: false`, so it has no
   `workers.dev` address at all — not for the live version, not for an old one,
   not for a branch — and it answers 404 to a `*.workers.dev` host anyway
   (`APP_ENV` is `production`). A Preview has no `ENTRA_CLIENT_SECRET`, no
   `TURNSTILE_SECRET_KEY`, no Dataverse vars, no `ENQUIRY_RETRY_KV`, no cron
   and no route. A form sent on a Preview answers `503 not_configured` and
   shows "call us instead". It cannot create a Lead.
2. **A Preview is behind Cloudflare Access.** Its address is
   `https://<branch>.x4-website-previews.xfour.co.uk`, a preview-only custom
   domain (`enabled: false`, `previews_enabled: true`). XFour staff sign in
   with their `@xfour.co.uk` email; CI uses a service token. The Worker checks
   the Access token on `/api/*` as a second layer (`src/access.js`, 403 without
   one). The static pages are protected by the Access application alone,
   because pages are served by the asset server before the Worker.
3. **A Preview cannot be indexed.** Behind Access a crawler only ever gets a
   sign-in redirect, and the Worker sets `X-Robots-Tag: noindex, nofollow` on
   every response it makes.

The preview-only domain is attached to `x4-website` in Cloudflare (Workers →
`x4-website` → Domains) **and** listed in `routes` in `wrangler.jsonc`, next to
`www.xfour.co.uk`. Both are needed: Wrangler replaces the Worker's custom-domain
list with `routes` on every deploy, so a domain that is only in the dashboard
is removed by the next deploy from `main` (this happened on 9 Dec 2026 after
PR #61). `test/preview-config.test.mjs` fails if either domain is missing.
The dashboard flags (`enabled: false`, `previews_enabled: true`) are not in the
file; read them back after the first deploy that carries the route.

Where to find a Preview: the comment Cloudflare leaves on the pull request. The
address is `https://<branch>.x4-website-previews.xfour.co.uk`. It is deleted when
the branch is deleted.

Never do these, each one breaks rule 1 or 2:

- `wrangler preview base-config secret put …` or a Preview secret. A Preview
  has no secret;
- a KV namespace, a Dataverse var, a cron or a service binding in the
  `previews` block of `wrangler.jsonc`;
- `workers_dev` or `preview_urls` deleted from, or set to `true` at, the top of
  `wrangler.jsonc`. Wrangler turns both **on** when they are missing, and the
  next deploy of `main` would then put every stored version of the production
  Worker back on the internet;
- removing `x4-website-previews.xfour.co.uk` from `routes` (see above);
- a new `x4-website-preview`, `-dev`, `-staging` or `-test` Worker;
- a "Deploy non-production branches" trigger on the `x4-website` Worker;
- `wrangler versions upload`, `--preview-alias` or promoting a Preview to
  production. Production is only a new `wrangler deploy` from `main`.

To check the production Worker's setting, read it back from the Cloudflare API.
Both values must be `false`:

```sh
# GET /accounts/{account_id}/workers/scripts/x4-website/subdomain
# → { "enabled": false, "previews_enabled": false }
curl -s -o /dev/null -w '%{http_code}\n' https://x4-website.xfour.workers.dev/   # 404
curl -s -o /dev/null -w '%{http_code}\n' https://www.xfour.co.uk/                # 200
```

Last read back: 27 Nov 2026 01:16 UTC, both `false` (XFO-1798). On 9 Dec 2026
the domains of `x4-website` were `www.xfour.co.uk` (`enabled: true`,
`previews_enabled: false`) and `x4-website-previews.xfour.co.uk` (`enabled:
false`, `previews_enabled: true`).

### The Worker check and the read-back (XFO-1813)

`scripts/worker-config.mjs` is the starter's Worker check, copied unchanged from
`XFour-IT/app-starter` `develop` at `2f79024` (rules in
[`docs/WORKERS.md`](docs/WORKERS.md)). Do not edit it here; change it in the
starter and copy it again.

| Command (in `x4-website/`) | What it does | When it runs |
| --- | --- | --- |
| `npm run worker:check` | Reads `wrangler.jsonc` and `worker-required.json`. Fails when `workers_dev` or `preview_urls` is missing or wrong, the custom domain is missing, or a secret or var name is not listed. Needs no token. | Every pull request and every push to `main` (`.github/workflows/worker-check.yml`) |
| `npm run worker:verify` | Reads the live Worker back from Cloudflare: `workers.dev` and preview URLs, and the required names. Exit 0 means Cloudflare has what the config says. Needs `CLOUDFLARE_API_TOKEN` (Workers Scripts Read); the account id is `account_id` in `wrangler.jsonc`. In an agent run, run this command through the `with-secret.sh` helper (secret-hygiene skill). | After a deploy |

`secrets.required` in `wrangler.jsonc` lists the secrets (names only) and
`worker-required.json` lists the plain vars. When the Worker reads a new
`env.NAME`, add the name to one of them.

**Where the read-back runs.** The site is deployed by Workers Builds with
`npx wrangler deploy`, not by the `deploy` npm script, so the build does not
run `worker:verify` (the build has no API token for it). The read-back is done
by whoever merges to `main`, straight after the deploy finishes:

1. `cd x4-website && npm run worker:verify -- --print` prints the requests and
   the values to expect.
2. Make each `GET` (with the Cloudflare connector or a read-only token) and
   compare `enabled` and `previews_enabled` with the config: both `false`.
3. Put the result and the time in the task comment. See "When the read-back
   differs" in `docs/WORKERS.md` if it does not match.

The `deploy` npm script (`wrangler deploy && npm run worker:verify`) is for a
deploy that an approved task allows from a machine with a token.

### Why not by hand

`wrangler deploy` builds whatever is in your local working copy and uploads
that. It does not read git, does not check which branch you are on, and does
not care whether your files are committed. A hand deploy can put
uncommitted work live with no record of what went out, and the next merge to
`main` silently undoes it.

### Reading the deployment history

In the Cloudflare dashboard, a Workers Builds deploy is recorded as
`source: wrangler`, the same as a hand deploy would be — because the build
container runs `npx wrangler deploy` itself. **That field cannot tell you
whether a deploy came from CI or from somebody's laptop.** To find out, look at
Workers Builds instead: Worker → Deployments → Builds lists each build with the
branch and commit it came from.

### Checking that live matches git

Do not compare `view-source` on www.xfour.co.uk against the files in this
repository. They will not match, and that is normal: the zone has Cloudflare
Fonts and Rocket Loader turned on, so the edge rewrites the HTML on the way out.
It replaces the Google Fonts stylesheet link with an inlined `@font-face` block
and adds a loader script. The files themselves are untouched.

Compare against the build instead: `cd x4-website && npm ci && npm run build`
writes the files as they are before the edge touches them. (The old
`x4-website-preview.xfour.workers.dev` address, which skipped the zone, is gone
with that Worker. A Preview is on a host in the `xfour.co.uk` zone, so the same
rewriting may apply there.) To see which commit is live, look at Worker →
Deployments → Builds.

### Working on it locally

```sh
cd x4-website
npm ci
npm run dev        # Astro dev server, reloads as you edit
npm run build      # writes dist/
npm run preview    # builds, then serves dist/ through the real Worker runtime
```

`npm run dev` is the one to use while writing a page. Use `npm run preview`
before opening a pull request, because it is the only one that applies the
Worker's own rules: the extensionless URLs, the `_headers` file and the custom
404.

### Where the build settings live

Not in this repository: Cloudflare dashboard → Workers & Pages → `x4-website` →
Settings → Build. That page holds the repository connection, the two triggers
above and the build token. Changes made there are not visible in git, so note
them in a pull request or an issue.
