// Cloudflare Access check for a Worker Preview (XFO-2850, from the XFO-2844 app-starter).
//
// A Preview address is behind a Cloudflare Access policy. This is the second
// layer: when `APP_ENV` is "preview" the Worker itself checks the
// `Cf-Access-Jwt-Assertion` header and answers 403 when it is not valid. If
// someone turns Access off, the Preview still refuses requests.
//
//   const denied = await requirePreviewAccess(request, env);
//   if (denied) return denied;
//
// Production (`APP_ENV` is anything but "preview") passes through untouched;
// `rejectWorkersDevHost` is its guard (404 on a `*.workers.dev` host).
// It needs two vars in the `[previews.vars]` block: `ACCESS_TEAM_DOMAIN`
// (`<team>.cloudflareaccess.com`) and `ACCESS_AUD` (the AUD tag of the Access
// application). Neither is secret. If either is missing the check refuses:
// it fails closed.

const CERTS_TTL_MS = 10 * 60 * 1000;
// The signing keys, per team domain. A Worker isolate lives for a while, so
// this saves one fetch per request. It is refreshed when it is old, or when a
// token names a key that is not in it (Access rotates its keys).
const certsCache = new Map();

const forbidden = () => Response.json({ error: 'forbidden' }, { status: 403 });

function b64urlToBytes(text) {
	const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
	const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function b64urlToJson(text) {
	return JSON.parse(new TextDecoder().decode(b64urlToBytes(text)));
}

async function signingKeys(teamDomain, fetchFn, forceRefresh) {
	const cached = certsCache.get(teamDomain);
	if (cached && !forceRefresh && Date.now() - cached.at < CERTS_TTL_MS) return cached.keys;
	const response = await fetchFn(`https://${teamDomain}/cdn-cgi/access/certs`);
	if (!response.ok) throw new Error('certs');
	const { keys } = await response.json();
	if (!Array.isArray(keys)) throw new Error('certs');
	certsCache.set(teamDomain, { at: Date.now(), keys });
	return keys;
}

/** True when `token` is a JWT signed by the team's key, for this AUD, and not expired. */
async function tokenIsValid(token, teamDomain, aud, fetchFn, now) {
	const parts = token.split('.');
	if (parts.length !== 3) return false;
	const header = b64urlToJson(parts[0]);
	const claims = b64urlToJson(parts[1]);
	// Only RS256, as Access signs. Never trust the `alg` the token asks for.
	if (header.alg !== 'RS256' || typeof header.kid !== 'string') return false;

	let keys = await signingKeys(teamDomain, fetchFn, false);
	let jwk = keys.find((key) => key.kid === header.kid);
	if (!jwk) {
		keys = await signingKeys(teamDomain, fetchFn, true);
		jwk = keys.find((key) => key.kid === header.kid);
	}
	if (!jwk) return false;

	const key = await crypto.subtle.importKey(
		'jwk',
		jwk,
		{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
		false,
		['verify'],
	);
	const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
	const valid = await crypto.subtle.verify(
		'RSASSA-PKCS1-v1_5',
		key,
		b64urlToBytes(parts[2]),
		signed,
	);
	if (!valid) return false;

	const seconds = Math.floor(now / 1000);
	const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
	return (
		audiences.includes(aud) &&
		claims.iss === `https://${teamDomain}` &&
		typeof claims.exp === 'number' &&
		claims.exp > seconds &&
		(claims.nbf === undefined || (typeof claims.nbf === 'number' && claims.nbf <= seconds))
	);
}

/**
 * Returns `null` when the request may go on (not a Preview, or a valid Access
 * token), else a 403 `Response`. `options.fetch` and `options.now` are for tests.
 */
export async function requirePreviewAccess(request, env, options = {}) {
	if (env?.APP_ENV !== 'preview') return null;
	const teamDomain = env.ACCESS_TEAM_DOMAIN;
	const aud = env.ACCESS_AUD;
	const token = request.headers.get('Cf-Access-Jwt-Assertion');
	if (!token || !teamDomain || !aud) return forbidden();
	// The team domain goes into a URL: only a plain host name is accepted.
	if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.cloudflareaccess\.com$/i.test(teamDomain)) return forbidden();
	try {
		const ok = await tokenIsValid(
			token,
			teamDomain.toLowerCase(),
			aud,
			options.fetch ?? fetch,
			options.now ?? Date.now(),
		);
		return ok ? null : forbidden();
	} catch {
		// Any parse, key or network failure is a refusal, never a pass.
		return forbidden();
	}
}

/**
 * Production host guard (XFO-2844, Kai). When `APP_ENV` is "production", a
 * request that arrives on a `*.workers.dev` host gets 404. If someone turns
 * `preview_urls` (or `workers_dev`) on later, production code still refuses
 * its version and preview URLs. Returns `null` to go on, else a 404 `Response`.
 * No Access check is needed on production.
 */
export function rejectWorkersDevHost(request, env) {
	if (env?.APP_ENV !== 'production') return null;
	const host = new URL(request.url).hostname.toLowerCase().replace(/\.$/, '');
	return host === 'workers.dev' || host.endsWith('.workers.dev')
		? Response.json({ error: 'not_found' }, { status: 404 })
		: null;
}

/** For tests: forget the cached signing keys. */
export function clearAccessCache() {
	certsCache.clear();
}
