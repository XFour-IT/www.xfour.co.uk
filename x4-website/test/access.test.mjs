/**
 * The Access check of a Worker Preview (XFO-2850). A Preview refuses a request
 * that has no valid Cloudflare Access token; production lets everything
 * through and answers 404 on a workers.dev host. Real RS256 keys are made
 * here; the Access certs endpoint is a stub.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requirePreviewAccess, rejectWorkersDevHost, clearAccessCache } from '../src/access.js';
import worker from '../src/index.js';
import { TEAM, AUD, makeKey, sign, good, certsFetch } from './access-helper.mjs';

const NOW = 1_800_000_000_000;
const previewEnv = { APP_ENV: 'preview', ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
const withToken = (token) =>
	new Request('https://pr-1.x4-website-previews.xfour.co.uk/api/form-config', {
		headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {},
	});
const status = (response) => response && response.status;

test('production passes through with no token (APP_ENV is not "preview")', async () => {
	clearAccessCache();
	assert.equal(await requirePreviewAccess(withToken(), { APP_ENV: 'production' }), null);
	assert.equal(await requirePreviewAccess(withToken(), {}), null);
});

test('a valid token passes', async () => {
	clearAccessCache();
	const key = await makeKey('k1');
	const token = await sign(key, 'k1', good(NOW));
	const result = await requirePreviewAccess(withToken(token), previewEnv, { fetch: certsFetch(key.jwk), now: NOW });
	assert.equal(result, null);
});

test('403 when there is no token', async () => {
	clearAccessCache();
	const key = await makeKey('k1');
	const res = await requirePreviewAccess(withToken(), previewEnv, { fetch: certsFetch(key.jwk), now: NOW });
	assert.equal(status(res), 403);
});

test('403 for a wrong AUD, a wrong issuer, an expired token and a not-yet-valid token', async () => {
	clearAccessCache();
	const key = await makeKey('k1');
	const opts = { fetch: certsFetch(key.jwk), now: NOW };
	for (const over of [
		{ aud: ['other'] },
		{ iss: 'https://evil.cloudflareaccess.com' },
		{ exp: NOW / 1000 - 1 },
		{ nbf: NOW / 1000 + 600 },
		{ exp: undefined },
	]) {
		const token = await sign(key, 'k1', good(NOW, over));
		assert.equal(status(await requirePreviewAccess(withToken(token), previewEnv, opts)), 403);
	}
});

test('403 for a token signed with another key, for HS256 and for alg none', async () => {
	clearAccessCache();
	const real = await makeKey('k1');
	const other = await makeKey('k1');
	const opts = { fetch: certsFetch(real.jwk), now: NOW };
	assert.equal(status(await requirePreviewAccess(withToken(await sign(other, 'k1', good(NOW))), previewEnv, opts)), 403);
	assert.equal(status(await requirePreviewAccess(withToken(await sign(real, 'k1', good(NOW), 'HS256')), previewEnv, opts)), 403);
	const none = `${Buffer.from('{"alg":"none","kid":"k1"}').toString('base64url')}.${Buffer.from(JSON.stringify(good(NOW))).toString('base64url')}.`;
	assert.equal(status(await requirePreviewAccess(withToken(none), previewEnv, opts)), 403);
});

test('403 when the token is not a JWT, or the certs cannot be read', async () => {
	clearAccessCache();
	const key = await makeKey('k1');
	assert.equal(status(await requirePreviewAccess(withToken('abc'), previewEnv, { fetch: certsFetch(key.jwk), now: NOW })), 403);
	clearAccessCache();
	const token = await sign(key, 'k1', good(NOW));
	const down = async () => new Response('no', { status: 500 });
	assert.equal(status(await requirePreviewAccess(withToken(token), previewEnv, { fetch: down, now: NOW })), 403);
});

test('fails closed when the Access vars are missing or the team domain is not a plain host', async () => {
	clearAccessCache();
	const key = await makeKey('k1');
	const token = await sign(key, 'k1', good(NOW));
	const stub = certsFetch(key.jwk);
	const opts = { fetch: stub, now: NOW };
	assert.equal(status(await requirePreviewAccess(withToken(token), { APP_ENV: 'preview' }, opts)), 403);
	assert.equal(status(await requirePreviewAccess(withToken(token), { ...previewEnv, ACCESS_AUD: '' }, opts)), 403);
	for (const bad of ['evil.example.com', `${TEAM}/x`, `${TEAM}@evil.com`, `https://${TEAM}`]) {
		const res = await requirePreviewAccess(withToken(token), { ...previewEnv, ACCESS_TEAM_DOMAIN: bad }, opts);
		assert.equal(status(res), 403, bad);
	}
	assert.equal(stub.calls, 0);
});

test('caches the keys, and fetches again when a token names a new key', async () => {
	clearAccessCache();
	const k1 = await makeKey('k1');
	const k2 = await makeKey('k2');
	const t1 = await sign(k1, 'k1', good(NOW));
	const first = certsFetch(k1.jwk);
	assert.equal(await requirePreviewAccess(withToken(t1), previewEnv, { fetch: first, now: NOW }), null);
	assert.equal(await requirePreviewAccess(withToken(t1), previewEnv, { fetch: first, now: NOW }), null);
	assert.equal(first.calls, 1);
	const t2 = await sign(k2, 'k2', good(NOW));
	const second = certsFetch(k1.jwk, k2.jwk);
	assert.equal(await requirePreviewAccess(withToken(t2), previewEnv, { fetch: second, now: NOW }), null);
	assert.equal(second.calls, 1);
});

test('rejectWorkersDevHost: 404 for a workers.dev host in production, however it is written', () => {
	for (const url of [
		'https://x4-website.xfour.workers.dev/api/form-config',
		'https://9b7e6869-x4-website.xfour.workers.dev/api/form-config',
		'https://X4-WEBSITE.XFOUR.WORKERS.DEV/api/form-config',
		'https://x4-website.xfour.workers.dev./api/form-config',
	]) {
		assert.equal(status(rejectWorkersDevHost(new Request(url), { APP_ENV: 'production' })), 404, url);
	}
});

test('rejectWorkersDevHost: lets the real host through, and does nothing outside production', () => {
	const at = (url) => new Request(url);
	assert.equal(rejectWorkersDevHost(at('https://www.xfour.co.uk/api/form-config'), { APP_ENV: 'production' }), null);
	assert.equal(rejectWorkersDevHost(at('https://notworkers.dev.evil.co/'), { APP_ENV: 'production' }), null);
	assert.equal(rejectWorkersDevHost(at('https://x.xfour.workers.dev/'), { APP_ENV: 'preview' }), null);
	assert.equal(rejectWorkersDevHost(at('https://x.xfour.workers.dev/'), {}), null);
});

test('the Worker: a Preview request with no Access token gets 403, and the enquiry is not read', async () => {
	const realFetch = globalThis.fetch;
	globalThis.fetch = async () => {
		throw new Error('no outbound call expected');
	};
	try {
		const url = 'https://pr-1.x4-website-previews.xfour.co.uk';
		const get = await worker.fetch(new Request(`${url}/api/form-config`), previewEnv, {});
		assert.equal(get.status, 403);
		const post = await worker.fetch(new Request(`${url}/api/enquiry`, { method: 'POST', body: 'name=x' }), previewEnv, {});
		assert.equal(post.status, 403);
	} finally {
		globalThis.fetch = realFetch;
	}
});

test('the Worker: production answers 404 on a workers.dev host and serves the real host', async () => {
	const env = { APP_ENV: 'production', TURNSTILE_SITE_KEY: '0xSITEKEY' };
	const dead = await worker.fetch(new Request('https://x4-website.xfour.workers.dev/api/form-config'), env, {});
	assert.equal(dead.status, 404);
	const live = await worker.fetch(new Request('https://www.xfour.co.uk/api/form-config'), env, {});
	assert.equal(live.status, 200);
});
