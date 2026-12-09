#!/usr/bin/env node
// Reads the --json output of Wrangler for x4-website/scripts/worker-preview.sh (XFO-2850).
// Wrangler can print a notice (for example "There is a newer version") before
// the JSON, so every read starts at the first line that is only `{` or `[`.
// (A custom build prints lines that start with `[custom build]`, so a line
// that merely begins with `[` is not the start. XFO-2850.)
//
//   wrangler-json.mjs preview <file> <preview-name>
//       line 1: the URL of this Preview (empty if none), line 2: every host name
//       Wrangler returned (host names only, never a header or a token)
//   wrangler-json.mjs deployments <file>
//       prints the number of production deployments; exit 1 if it cannot read it
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function parseJson(text) {
	const start = text.search(/^[{[]\s*$/m);
	if (start < 0) throw new Error('wrangler printed no JSON');
	return JSON.parse(text.slice(start));
}

export function previewUrls(text, name) {
	const data = parseJson(text);
	const urls = [...(data.preview?.urls ?? []), ...(data.deployment?.urls ?? [])];
	const own = urls.find((u) => new URL(u).hostname.startsWith(`${name}.`));
	return { url: own ?? '', hosts: urls.map((u) => new URL(u).hostname) };
}

/** `deployments list --json` is a list, or an object with a `deployments` list. */
export function countDeployments(text) {
	const data = parseJson(text);
	const list = Array.isArray(data) ? data : data?.deployments;
	if (!Array.isArray(list)) throw new Error('no deployments list in the JSON');
	return list.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [mode, file, name] = process.argv.slice(2);
	try {
		const text = readFileSync(file, 'utf8');
		if (mode === 'preview') {
			const { url, hosts } = previewUrls(text, name);
			console.log(url);
			console.log(hosts.join(' '));
		} else if (mode === 'deployments') {
			console.log(countDeployments(text));
		} else {
			throw new Error('usage: wrangler-json.mjs preview <file> <name> | deployments <file>');
		}
	} catch (e) {
		console.error(e.message);
		process.exit(1);
	}
}
