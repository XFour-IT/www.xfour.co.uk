# Enquiry forms → Dynamics 365 Leads

Runbook for the two enquiry forms on `/contact-us` (XFO-46, from Phase 0 / XFO-3).

The code is finished and merged behind configuration. **The endpoint answers
`503 not_configured` until the steps in "Tenant configuration" are done**, which
is deliberate: a form that silently drops a lead is worse than no form.

### Decided 11 October 2026

| Question | Answer |
|---|---|
| Customer Insights – Journeys licence? | No. Keep the Worker. |
| Lead owner | Ben owns both journeys for now |
| Dataverse environment | `https://xfour.crm11.dynamics.com` |
| Turnstile widget | Made — see step 5, nothing left to do |
| Review before go-live | On a preview address first — see "Previewing it" |
| Both forms, seen on the preview address | Approved by Ben, 11 Oct 2026 |
| Who does the four tenant jobs | Ben, then sends the values back |
| The five values | Received 12 Oct 2026 and set in `wrangler.jsonc` |

| Both runtime secrets, Assign on Lead | Done by Ben, 12 Oct 2026 |
| Acknowledgement + task flow | A solution file Ben imports — see below |

| Read and Write on Lead, flow imported and on | Done by Ben, 12 Oct 2026 |

| Create and Assign on Lead at Business Unit | Done by Ben, 12 Oct 2026 |

State on 13 Oct 2026:

- Both forms are **live on www.xfour.co.uk**, deployed from this branch by
  accident on 12 Oct (a dashboard Deploy picked up the branch's latest upload).
  Ben decided to keep them live. The next deploy of `main` removes them again
  until this branch is merged.
- The test submissions at 22:45 and 22:46 got past Create and were then
  **refused by Dataverse** with `does not have ReadAccess right(s) for record
  … of entity Lead. Consider assigning a role with the level BusinessUnitLevel`.
  A create that names another owner makes Dataverse assign the new Lead, and
  the assign checks Read on it at Ben's scope. Read at Business Unit would let
  a leaked secret read every Lead, so the design changed instead: the Worker no
  longer sets the owner, and the flow (version 1.0.0.1 on) hands each Lead to
  its owner. See step 2 and "Acknowledgement email and the follow-up task".
- 1.0.0.1 imported on 12 Oct but **would not turn on**: one step description
  was 260 characters and Power Automate allows 256. The import log still says
  "Processed", and the upgrade switched the flow **off**. 1.0.0.2 fixes the
  description, and `pack.mjs` now refuses any description over 256.
- 1.0.0.2 imported on 13 Oct and **would not turn on** either:
  `WorkflowOperationParametersExtraParameter … 'item/ownerid@odata.bind'`. On
  an activity table such as Task, the Dataverse connector calls the owner
  lookup `ownerid_task`, not `ownerid` (the Lead keeps `ownerid`). 1.0.0.3
  fixes it, and `pack.mjs` now refuses the plain name on an activity table.
- Ben approved merging this branch before the test (13 Oct), because the
  Worker change has to be live before a test can pass.
- To finish: Ben imports `XFourWebsiteEnquiries_1_0_0_3.zip` over the existing
  solution and checks the flow is **On**, then one test submission on each
  form.

---

## What to send back, and what never to send

Five values come back. **None of them is a secret**, so the task thread is a
fine place for them:

| # | Value | Where it comes from | Goes into |
|---|---|---|---|
| 1 | Directory (tenant) ID | Entra app registration, Overview | `ENTRA_TENANT_ID` |
| 2 | Application (client) ID | Entra app registration, Overview | `ENTRA_CLIENT_ID` |
| 3 | Integer value of `Web — Dynamics 365` | Lead Source choice, step 3 | `LEAD_SOURCE_DYNAMICS` |
| 4 | Integer value of `Web — Managed IT` | Lead Source choice, step 3 | `LEAD_SOURCE_MANAGED_IT` |
| 5 | Ben's systemuser GUID | Dynamics user record, step 4 | the flow's `Owner for this journey` step |

The **client secret is the one thing that must not come back.** Do not put it in
the task thread, in an email, or in the repo. Ben puts it straight into
Cloudflare himself, where the Worker reads it and nobody else can:

1. Cloudflare dashboard → Workers & Pages → **x4-website** → Settings.
2. The **Variables and Secrets** section near the top of the page → Add → type
   **Secret**.
3. Name `ENTRA_CLIENT_SECRET`, value the secret from the app registration.
   Click **Deploy**.

**Not** the "Variables and secrets" box inside the **Build** section further
down the same page. That one is only handed to `npm ci` / `wrangler` while a
push is being built; the running Worker never sees it, so the form keeps
answering 503. The two boxes have the same name, which is an easy trap.

To check it landed: after saving, the top Variables and Secrets list shows
`ENTRA_CLIENT_SECRET` with type Secret and a hidden value.

A Worker secret is encrypted, is never shown again in the dashboard, and
survives later deploys, because it is not in `wrangler.jsonc`. The CLI
equivalent is `npx wrangler secret put ENTRA_CLIENT_SECRET`; either is fine.

Order does not matter. `POST /api/enquiry` needs `DATAVERSE_URL`,
`ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID` and `ENTRA_CLIENT_SECRET` all present, and
answers `503 not_configured` while any one of them is blank — so a half-finished
configuration shows the "call us instead" message rather than losing a lead.
Values 3, 4 and 5 are not part of that check: without them the Lead is still
created, it just has no source and the default owner.

---

## What was built

| | Journey A — Dynamics 365 | Journey B — Managed IT |
|---|---|---|
| Anchor | `/contact-us#dynamics-365` | `/contact-us#managed-it` |
| Primary action | The live Microsoft Bookings link | The quote form itself |
| `journey` value posted | `dynamics` | `managed-it` |
| Lead subject | `Dynamics 365 enquiry — {company}` | `Managed IT quote — {company}` |
| Lead source | `LEAD_SOURCE_DYNAMICS` | `LEAD_SOURCE_MANAGED_IT` |
| Lead owner | Set by the flow, `Owner for this journey` | Set by the flow, `Owner for this journey` |

Files:

- `x4-website/src/index.js` — the Worker. `POST /api/enquiry` and `GET /api/form-config`.
- `x4-website/public/assets/js/enquiry-form.js` — client side.
- `x4-website/src/pages/contact-us.astro` — both forms.
- `x4-website/wrangler.jsonc` — the non-secret configuration.

Spam defence is a honeypot field plus Cloudflare Turnstile, with validation
repeated server side. Nothing the browser sends is trusted.

## Why a Worker and not a Dynamics form embed

The plan asked us to check the native Dynamics 365 Marketing / Customer Insights
– Journeys form embed first. The live chat widget proves the tenant has Sales /
Customer Service with Omnichannel; it does **not** prove Customer Insights –
Journeys, which is a separate licence. A Marketing embed would also drop
Microsoft's own markup into the page, which will not match the rest of the site.

So: a small Worker endpoint posting to the Dataverse Web API. No new vendor, no
new data processor in the privacy policy, and full control of the markup.

**If the tenant does already have a Customer Insights – Journeys licence, say so
and we will revisit** — the native route needs no code to maintain.

---

## Tenant configuration

Five jobs. All of them need somebody with tenant admin and a Dynamics system
administrator role, which is why they were not in PR #23.

### 1. Register the application in Entra ID

1. Entra admin centre → App registrations → New registration.
   - Name: `XFour website enquiry forms`
   - Single tenant. No redirect URI — this is a daemon, not a sign-in.
2. Note the **Application (client) ID** and the **Directory (tenant) ID**.
3. Certificates & secrets → New client secret. Copy the value once; it is never
   shown again. Put it straight into Cloudflare as described in "What to send
   back" — not into the task thread. Put a diary note in for the expiry date,
   because the forms stop working the day it expires.

No API permissions are needed here. Dataverse access comes from the application
user in step 2, not from a delegated or application permission grant.

### 2. Create the application user in Dynamics

1. Power Platform admin centre → Environments → the XFour production
   environment → Settings → Users + permissions → Application users → New.
2. Pick the app registration from step 1.
3. Give it a security role that can **create Lead only**. Do not give it System
   Administrator. Create a role named `Website enquiry form` with **Create**,
   **Read** and **Write** on the Lead entity, all at **User** scope (the
   smallest circle), and nothing else.

Why the Worker does not set the owner: a create that names another owner makes
Dataverse assign the new Lead to them, and that assignment checks the app
user's Read and Write on the Lead at the new owner's scope. On 12 Oct 2026 the
live forms were refused, one privilege at a time: first `missing prvReadLead`,
then `CreateAccess … BusinessUnitLevel`, then `ReadAccess … BusinessUnitLevel`.
Read at Business Unit would let a leaked secret read every Lead in the CRM. So
the Worker creates the Lead owned by its own app user, and the flow hands it to
the journey's owner straight after.

Why Read and Write at all, when the Worker never reads a Lead back: Dataverse
checks them on the record during a create. At User scope they cover only Leads
the app user owns, and it owns each Lead only for the seconds before the flow
hands it on.

Why that is still safe: if the client secret ever leaked, the worst an attacker
could do is create junk leads. They could not list or read any real Lead.

Create and Assign were set to **Business Unit** on 12 Oct 2026, before this
change. That is harmless: Create only makes new Leads, and Assign needs Read on
the Lead, which stays at User. They can be put back to User (and Assign
removed) at any time; nothing needs them now.

If a submission is refused, read the `enquiry_dataverse_failed` line in the
Worker log before widening anything.

### 3. Add the two Lead Source option set values

Lead Source (`leadsourcecode`) has no web values out of the box.

1. Power Apps → Tables → Lead → Columns → `Lead Source` → Edit → add:
   - `Web — Dynamics 365`
   - `Web — Managed IT`
2. Note the **integer value** of each new choice. They go in `wrangler.jsonc`.

These are optional to the code — if they are left blank the lead still arrives
and the journey is still in the subject line and the description. But without
them the two pipelines cannot be reported separately, which was the whole point
of building two forms.

### 4. Decide the two owners — done

**Ben owns both journeys for now** (11 Oct 2026). His systemuser GUID
(Dynamics → Settings → Users → his record → `id=` in the address bar) is in the
flow's **Owner for this journey** step, once per journey. To give a journey to
somebody else, change that GUID in the flow; the Worker does not change.

### 5. Create the Turnstile widget — done

Made on 11 Oct 2026 in the XFour IT Limited Cloudflare account.

- Name: `xfour.co.uk enquiry forms`
- Mode: Managed
- Hostnames: `xfour.co.uk`, `www.xfour.co.uk`, `x4-website.xfour.workers.dev`,
  `x4-website-preview.xfour.workers.dev` (the Worker behind the last two was
  deleted on 9 Dec 2026, XFO-2850; the hostnames can come off the widget
  whenever someone is in there)
- Site key: `0x4AAAAAAFT_mDl3N3uC7M63` — already in `wrangler.jsonc`, public by
  design

The **secret key** is only in the Cloudflare dashboard (Turnstile → the widget →
Settings). Set it on the production Worker the same way as
`ENTRA_CLIENT_SECRET` — the top **Variables and Secrets** box, type Secret, name
`TURNSTILE_SECRET_KEY` — or from the CLI:

```bash
cd x4-website
npx wrangler secret put TURNSTILE_SECRET_KEY
```

Without it both forms answer 503 and show "call us instead", even with every
Dynamics value in place.

It is **not** set on a Preview, and must never be: see "Previewing it".

---

## Setting the configuration

Non-secret values go in `x4-website/wrangler.jsonc` under `vars` and are
committed:

```jsonc
"vars": {
  "DATAVERSE_URL": "https://xfour.crm11.dynamics.com",   // done
  "ENTRA_TENANT_ID": "...",                              // step 1
  "ENTRA_CLIENT_ID": "...",                              // step 1
  "TURNSTILE_SITE_KEY": "0x4AAAAAAFT_mDl3N3uC7M63",      // done
  "LEAD_SOURCE_DYNAMICS": "...",                         // step 3
  "LEAD_SOURCE_MANAGED_IT": "..."                        // step 3
}
```

`DATAVERSE_URL` must have no trailing slash. It is the environment URL from the
Power Platform admin centre, not the `omnichannelengagementhub.com` URL used by
the chat widget.

The two secrets are set with Wrangler and **must never be written into the
repo**:

```bash
cd x4-website
npx wrangler secret put ENTRA_CLIENT_SECRET
npx wrangler secret put TURNSTILE_SECRET_KEY
```

For local development, put the same two in `x4-website/.dev.vars`, which is
git-ignored.

---

## Acknowledgement email and the follow-up task

These are deliberately **not** in the Worker. Both are done in one Power Automate
flow, **Web enquiry - acknowledge and create follow-up task**, which lives in
this repo as a Power Platform solution: `dynamics/website-enquiries/`.

Why not in the Worker: sending from a real mailbox through the Worker would need
`Mail.Send` application permission on the app registration, which by default lets
it send as anybody in the tenant. Power Automate avoids that and keeps the email
text editable by somebody who is not a developer.

### What the flow does

Trigger: a Lead is **created** with Lead Source `Web — Dynamics 365` or
`Web — Managed IT` (828640001 / 828640002). Any other Lead is ignored.

Then, side by side:

1. **Give the Lead to its owner.** The website creates each Lead owned by its
   own app user (see step 2 for why). The **Owner for this journey** step picks
   the owner by Lead Source, and the Lead is assigned to them. Ben owns both
   for now.
2. **Create the follow-up task.** A Task regarding the Lead, owned by the
   journey's owner, high priority, due **one working day** after the Lead was
   created: Friday +3 days, Saturday +2, any other day +1, on UK time. Bank
   holidays are not skipped. The description repeats the form answers.
3. **Send the acknowledgement** from the `hello@xfour.co.uk` shared mailbox to
   the Lead's email address. The text is fixed and **contains nothing the
   visitor typed** — not even their name. Otherwise anyone could put somebody
   else's address in the form and use it to send that person a message of
   their choosing from hello@.

If the email fails, the task subject is changed to start
`NO ACKNOWLEDGEMENT SENT - reply by hand`, and the run is marked failed. If
the task cannot be created, or the Lead cannot be given to its owner, the run
is marked failed. Power Automate emails the flow owner about failed runs, so no
failure is silent. A Lead that was not handed on is still in Dynamics, under
the app user `# XFour website enquiry forms`; assign it by hand.

If the flow is off, Leads still arrive, but they stay with the app user and
nobody gets a task. Ben sees them under **All Leads**, not **My Leads**.

The SLA in the task (one working day) is the promise made by the success
message in `contact-us.astro`. If one changes, change both.

### Building and importing it

```bash
node dynamics/website-enquiries/pack.mjs
```

That checks the parts agree — in particular that the trigger filter names the
same Lead Source values as `LEAD_SOURCE_*` in `wrangler.jsonc`, because a
mismatch imports cleanly and then never fires, and that no step description is
over 256 characters, because that also imports cleanly and then will not turn
on, and that an activity table's owner uses its own lookup name
(`ownerid_task`), for the same reason — and writes
`dynamics/website-enquiries/dist/XFourWebsiteEnquiries_1_0_0_3.zip`.

Before importing, the account that will own the flow needs **Send As** on the
`hello@xfour.co.uk` mailbox: Exchange admin centre → Recipients → Mailboxes →
hello@ → Delegation → Send as → add the account. It can take up to an hour to
work.

1. make.powerapps.com → pick the XFour environment (the one at
   `xfour.crm11.dynamics.com`) → **Solutions** → **Import solution**.
2. Browse to the zip → Next → Import.
3. It asks for two connections. For **XFour website enquiries - Dataverse**,
   pick or create a Microsoft Dataverse connection. For **XFour website
   enquiries - Outlook (sends as hello@)**, pick or create an Office 365
   Outlook connection, signed in as the account that has Send As on hello@.
4. When the import finishes, open the solution → the flow → **Turn on**. It is
   imported switched off on purpose.

To update it (for example 1.0.0.2 → 1.0.0.3), import the new zip the same way.
Power Apps sees the higher version and offers **Upgrade**; keep the default. It
reuses the existing connections. Check the flow is still **On** afterwards.
An upgrade switches the old version off before it turns the new one on, so if
the new one fails to turn on, no version is running. The import log
(Solutions → History → the import → Download log) shows why in the
"Workflow Activation" row, even when the import itself says "Processed".

It is an unmanaged solution, so the flow can be edited in the designer
afterwards. If you change it there, export the solution and unpack it over
`src/`, so the repo does not drift from what runs.

The new publisher is `XFour website` (prefix `xfw`). It is separate from the
publisher that owns the Lead Source values, and nothing else uses it.

---

## Analytics

XFO-44 has landed, so this is live now rather than waiting.

Two events per enquiry, which is deliberate:

| Event | Fired by | When |
|---|---|---|
| `form_submit` | `analytics.js` | Every submit **attempt** |
| `enquiry_submitted` | `enquiry-form.js` | Only a **successful** submit |

Attempts minus successes is the drop-off, which is the number worth watching.
Both carry the journey. Both forms carry a `data-form-name`
(`enquiry-dynamics`, `enquiry-managed-it`), which is what `analytics.js` reads,
so neither reports as `unnamed`.

`enquiry-form.js` also does a guarded `dataLayer.push`, which does nothing today
and means no code change if a tag manager is ever added.

Note that `analytics.js` only reports from `www.xfour.co.uk` and `xfour.co.uk`,
so preview submissions stay out of the numbers. Add `?x4analytics=test` to a
preview URL to force reporting on.

---

## Previewing it

> **Changed on 9 Dec 2026 (XFO-2850, XFO-2844).** The `x4-website-preview`
> Worker is gone (one Worker per app). A pull request runs as a Worker Preview
> of `x4-website`. The README ("Previews") has the rules and the addresses.

Every pull request is tested and then runs as a Preview of `x4-website`
(`.github/workflows/worker-preview.yml`, `wrangler preview --name pr-<n>`).
The **Preview** check leaves a comment on the pull request with the address,
`https://pr-<n>.x4-website-previews.xfour.co.uk`. Sign in with your XFour email,
then open `/contact-us`.

What is real on it:

- `src/index.js` from the branch. Same handler, same validation, same honeypot.
- Both forms and `enquiry-form.js` from the branch.

What is different:

- **A preview submission cannot create a Lead.** A Preview has only the
  `previews` block of `wrangler.jsonc`: no Dataverse vars, no
  `ENTRA_CLIENT_SECRET`, no `TURNSTILE_SECRET_KEY`, no retry KV and no cron.
  With `APP_ENV` set to `preview` the Worker answers `503 not_configured` before
  it calls anything. The form shows its "call us instead" message. Do not "fix"
  this by adding a secret to a Preview: only www.xfour.co.uk may run code that
  has the CRM key.
- The Preview address is not on the Turnstile widget, so the form may not draw
  its challenge. It does not matter for a review, because the answer is 503
  either way.
- It is behind Cloudflare Access. The Worker also answers 403 on `/api/*` to a
  request with no valid Access token.
- Every response the Worker makes carries `X-Robots-Tag: noindex`.
- The production Worker refuses a post whose `Origin` is a `workers.dev` address
  or the preview host. Only a Preview accepts an origin on
  `x4-website-previews.xfour.co.uk`.

To test the path into Dynamics end to end, use the unit tests (below) and the
checks in "Testing it" against www.xfour.co.uk after the merge. There is no
preview that can reach the CRM, on purpose.

## Testing it

Locally:

```bash
cd x4-website
npm install
npx wrangler dev
```

Then `http://localhost:8787/contact-us`. With no Turnstile site key set, both
forms show the "not available right now" fallback — that is the configured-off
behaviour working.

Once configured, the acceptance test from the plan is:

1. Submit the Dynamics form. A Lead appears with source `Web — Dynamics 365`,
   the right owner, and the answers in the description.
2. Submit the Managed IT form. Same, with source `Web — Managed IT`, the other
   owner, and the user count in `Number of Employees`.
3. The acknowledgement email arrives at the address used.
4. The follow-up task exists against each lead with the right due date.
5. The analytics event fires once per submit with the right `journey`.

Workers Logs are off (`observability.enabled = false`, XFO-1813, rule XFO-2061):
Cloudflare keeps the IP address, place and user agent of every request, and
the enquiry log lines sit next to form data, so the console lines
(`enquiry_lead_created`, `enquiry_dataverse_failed`, and the rest) are no longer
kept. To find a lost enquiry, look in the `ENQUIRY_RETRY_KV` namespace: a
submission whose Lead was not created stays there until a retry creates it.
A failed create also sends a signed alert to a Paperclip routine (see "Alerting on a stuck enquiry").

---

## If a Dataverse write fails: the retry (XFO-72)

The visitor still sees today's "call us instead" message — this is about not
losing the enquiry behind the scenes, not about changing what they are told.

Before the Dataverse call, the validated submission is written to the
`ENQUIRY_RETRY_KV` namespace (`x4-website-enquiry-retry`, already created in
the XFour IT Limited account and bound in `wrangler.jsonc`). If the inline
create fails, the record stays there; a Cron Trigger (`*/10 * * * *`, also in
`wrangler.jsonc`) retries everything still in it. An entry is deleted the
moment its Lead exists, in the inline attempt or in a retry, so a redelivered
or repeated retry run never creates the same Lead twice — see
`test/enquiry.test.mjs` ("the scheduled retry creates the Lead that the inline
attempt lost, and exactly one").

A still-failing retry keeps the record and counts the attempt; nothing is ever
dropped from `ENQUIRY_RETRY_KV` on a failure, only on success. If
`DATAVERSE_URL` (or the rest of the tenant config) is blank, the retry does
nothing that tick rather than spending calls against a tenant that is not set
up yet — same reasoning as the endpoint's own 503.

### Alerting on a stuck enquiry (XFO-3183)

Workers Logs are off, so the alert is how a person finds out. When an enquiry
does not become a Lead, the Worker sends one signed call to the Paperclip
routine **"x4-website enquiry failed"** (webhook trigger, no schedule). The
routine opens a task for Wren, who replays the enquiry from KV (or fixes the
Dataverse cause) and opens a task for Julia – Growth Lead with the enquiry ID.

The body is exactly this, and nothing else:

```json
{ "event": "enquiry_dataverse_failed", "enquiryId": "<uuid>", "at": "<ISO time>", "httpStatus": 500 }
```

| Event | When | `enquiryId` | `httpStatus` |
| --- | --- | --- | --- |
| `enquiry_dataverse_failed` | The Dataverse create failed, inline or in a 10-minute retry. | The KV key without `enquiry:` | Dataverse's status, `0` = no answer |
| `enquiry_not_configured` | A valid enquiry arrived while a Dataverse setting is blank. | A fresh UUID that names the alert only | `503` |

The alert never holds the visitor's name, email, phone, company, message or
journey, and never Dataverse's error text (that can quote form fields). The full
error is only in the Worker log. `reportEvent` in `src/index.js` builds the
body; keep form data out of it. The enquiry ID is a random UUID and identifies
nobody.

Worker secrets (set in Cloudflare, never in git; check by name with
`npx wrangler secret list --name x4-website`):

| Secret | What it is |
| --- | --- |
| `ALERT_WEBHOOK_URL` | The fire URL of the routine's webhook trigger. |
| `ALERT_WEBHOOK_SECRET` | The trigger's signing secret. |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | Optional. A Cloudflare Access service token, sent as `CF-Access-Client-*` headers only when both are set. |

Signing: hex HMAC-SHA256 of `<unix seconds>.<raw body>` with
`ALERT_WEBHOOK_SECRET`, sent as `X-Paperclip-Signature` and
`X-Paperclip-Timestamp`. Paperclip refuses a timestamp older than 300 seconds.
To rotate: `POST /api/routine-triggers/<id>/rotate-secret` and pipe the new URL
and secret straight into `wrangler secret put` (never print them).

With either `ALERT_WEBHOOK_URL` or `ALERT_WEBHOOK_SECRET` missing the Worker
only logs `enquiry_alert_not_configured`; the retry and the KV write-ahead work
either way. A failed alert call (unreachable, an error status, an Access
redirect, or no answer in 5 seconds) is only logged (`enquiry_alert_failed`)
and never turns a reported failure into a 500 for the visitor.

### Finding a lost enquiry without logs

1. **`enquiry_dataverse_failed`:** the enquiry is safe in `ENQUIRY_RETRY_KV`
   under `enquiry:<enquiryId>`, and the cron retries it every 10 minutes
   until a Lead exists. Read it with
   `npx wrangler kv key get --namespace-id <id> "enquiry:<enquiryId>"` (the id is
   in `wrangler.jsonc`); the record holds the journey, the Lead body and the
   retry count. Handle it as customer data: do not paste it into a task or chat.
   List what is waiting with
   `npx wrangler kv key list --namespace-id <id> --prefix enquiry:`. If the Lead
   appears on its own the routine task can be closed. A second alert for the
   same `enquiryId` means the retry still fails.
2. **`enquiry_not_configured`:** nothing is stored. The visitor saw an error
   and the enquiry is **not recoverable** from the Worker. Fix the blank setting
   (the Worker log line `enquiry_not_configured` names it); the alert time shows
   how long the form was down. Ask the Engineering Lead whether to contact
   visitors from that window.
3. **Routine runs:** the runs of "x4-website enquiry failed" (Paperclip,
   Routines) list every alert with its `triggerPayload`, so a missed alert can
   be found there.

---

## Known limits, worth a follow-up

- **No rate limit beyond Turnstile.** If junk ever gets through, add a Cloudflare
  rate limiting rule on `/api/enquiry` rather than writing counting code.
- **The Bookings link is shared** with `/app-development`, so a Dynamics scoping
  call and an app build review land in the same calendar.
- **A retry that keeps failing retries forever**, every 10 minutes, with no
  backoff and no cap. Fine at this volume; revisit if `ENQUIRY_RETRY_KV` is
  ever holding enough entries that this shows up on the Dataverse side.
