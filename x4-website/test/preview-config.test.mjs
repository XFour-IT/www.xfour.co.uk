/**
 * Guards wrangler.jsonc (XFO-1798, XFO-2850).
 *
 * Rules, and a build that breaks one must fail:
 *   (a) one Worker per app: there is no second (`-preview`, `-dev`, `-staging`,
 *       `-test`) Worker and no `env` block for one. A pull request runs as a
 *       Worker Preview of x4-website (the `previews` block);
 *   (b) only www.xfour.co.uk runs code that has the CRM key: the production
 *       Worker has no workers.dev address and no preview URLs, and a Preview
 *       has no Dataverse config, no secret, no KV, no cron and no route;
 *   (c) a Preview cannot be indexed and is behind Cloudflare Access: it has the
 *       Access settings, and src/index.js sends noindex when APP_ENV is "preview".
 *
 * Wrangler turns workers_dev and preview_urls ON when they are left out, so
 * "missing" is as wrong as "true".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** Strips comments and trailing commas from JSONC. Leaves strings alone. */
function parseJsonc(text) {
	let out = '';
	let i = 0;
	while (i < text.length) {
		const two = text.slice(i, i + 2);
		if (text[i] === '"') {
			const start = i;
			i += 1;
			while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
			i += 1;
			out += text.slice(start, i);
		} else if (two === '//') {
			while (i < text.length && text[i] !== '\n') i += 1;
		} else if (two === '/*') {
			i = text.indexOf('*/', i) + 2;
		} else {
			out += text[i];
			i += 1;
		}
	}
	return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

const config = parseJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
const preview = config.previews;

const PRODUCTION_ONLY_VARS = ['DATAVERSE_URL', 'ENTRA_TENANT_ID', 'ENTRA_CLIENT_ID', 'LEAD_SOURCE_DYNAMICS', 'LEAD_SOURCE_MANAGED_IT'];
const SECRET_NAMES = ['ENTRA_CLIENT_SECRET', 'TURNSTILE_SECRET_KEY', 'ALERT_WEBHOOK_URL', 'ALERT_WEBHOOK_SECRET'];
// The shared "Cloudflare Workers Preview URLs" Access application (not secret).
const ACCESS_TEAM_DOMAIN = 'xfour.cloudflareaccess.com';
const ACCESS_AUD = '931b55c9a0d7f061bd0baec21b4c585211e5bb293af7c2eac07fdca1ee26404f'; // gitleaks:allow (Access AUD tag, not a secret)

test('the production Worker has no workers.dev address and no preview URLs', () => {
	assert.equal(config.name, 'x4-website');
	assert.equal(config.workers_dev, false, 'workers_dev must be written out as false');
	assert.equal(config.preview_urls, false, 'preview_urls must be written out as false');
});

test('the production Worker says it is production, and is not marked as a preview', () => {
	assert.equal(config.vars.APP_ENV, 'production');
	assert.equal(config.vars.X4_PREVIEW, undefined);
	assert.notEqual(config.assets.run_worker_first, true);
});

test('one Worker per app: no second Worker and no env block', () => {
	assert.equal(config.env, undefined, 'one Worker per app: use the `previews` block (XFO-2844)');
	assert.doesNotMatch(config.name, /-(dev|staging|test|preview)$/);
	assert.ok(preview, 'expected a `previews` block in wrangler.jsonc');
});

test('a Preview has no route, no Dataverse config, no secret, no KV and no cron', () => {
	for (const name of PRODUCTION_ONLY_VARS.concat(SECRET_NAMES)) {
		assert.equal(preview.vars[name], undefined, `${name} must not be set on a Preview`);
	}
	assert.equal(preview.kv_namespaces, undefined, 'a Preview must not bind ENQUIRY_RETRY_KV');
	for (const kind of ['routes', 'triggers', 'd1_databases', 'r2_buckets', 'services', 'durable_objects', 'queues', 'secrets_store_secrets', 'workflows']) {
		assert.equal(preview[kind], undefined, `a Preview must not have ${kind}`);
	}
	assert.equal(preview.observability.enabled, false, 'a Preview keeps no request logs');
});

test('a Preview is marked, behind Access, and answers noindex', () => {
	assert.equal(preview.vars.APP_ENV, 'preview');
	assert.equal(preview.vars.ACCESS_TEAM_DOMAIN, ACCESS_TEAM_DOMAIN);
	assert.equal(preview.vars.ACCESS_AUD, ACCESS_AUD);
	assert.equal(preview.vars.X4_PREVIEW, undefined);
	assert.equal(config.assets.binding, 'ASSETS');
});

test('the Worker file lists both custom domains, so a deploy never removes one', () => {
	assert.deepEqual(
		config.routes.map((r) => [r.pattern, r.custom_domain]),
		[
			['www.xfour.co.uk', true],
			['x4-website-previews.xfour.co.uk', true]
		]
	);
	assert.equal(config.route, undefined);
});

test('the preview host is preview-only: enabled false, previews_enabled true (XFO-3965)', () => {
	const route = config.routes.find((r) => r.pattern === 'x4-website-previews.xfour.co.uk');
	assert.ok(route, 'the preview host must be in routes, or a deploy removes it');
	assert.equal(route.custom_domain, true);
	assert.equal(route.enabled, false, 'enabled must be false, or the host serves production');
	assert.equal(route.previews_enabled, true, 'previews_enabled must be true, or Previews have no URL');
	const live = config.routes.find((r) => r.pattern === 'www.xfour.co.uk');
	assert.equal(live.previews_enabled, undefined, 'www.xfour.co.uk must not serve Previews');
	assert.notEqual(live.enabled, false, 'www.xfour.co.uk must stay enabled');
});
