/**
 * Test helper for the Preview Access check (XFO-2850): real RS256 keys and
 * tokens, and a `fetch` stub that serves the Access certs endpoint.
 */
import { webcrypto } from 'node:crypto';

export const TEAM = 'xfour-test.cloudflareaccess.com';
export const AUD = 'aud-tag-1';

export const b64url = (data) =>
	Buffer.from(typeof data === 'string' ? data : new Uint8Array(data))
		.toString('base64')
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');

export async function makeKey(kid) {
	const pair = await webcrypto.subtle.generateKey(
		{
			name: 'RSASSA-PKCS1-v1_5',
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: 'SHA-256',
		},
		true,
		['sign', 'verify'],
	);
	const jwk = { ...(await webcrypto.subtle.exportKey('jwk', pair.publicKey)), kid, alg: 'RS256' };
	return { privateKey: pair.privateKey, jwk };
}

export async function sign(key, kid, claims, alg = 'RS256') {
	const head = b64url(JSON.stringify({ alg, kid }));
	const body = b64url(JSON.stringify(claims));
	const sig = await webcrypto.subtle.sign(
		'RSASSA-PKCS1-v1_5',
		key.privateKey,
		Buffer.from(`${head}.${body}`),
	);
	return `${head}.${body}.${b64url(sig)}`;
}

/** Valid claims for `now` (ms). */
export const good = (now, over = {}) => ({
	aud: [AUD],
	iss: `https://${TEAM}`,
	exp: now / 1000 + 600,
	nbf: now / 1000 - 60,
	...over,
});

/** A fetch stub that answers the Access certs URL with `keys` and counts the calls. */
export function certsFetch(...keys) {
	const stub = async (url) => {
		stub.calls += 1;
		if (!String(url).endsWith('/cdn-cgi/access/certs')) throw new Error('no outbound call expected');
		return new Response(JSON.stringify({ keys }), { status: 200 });
	};
	stub.calls = 0;
	return stub;
}
