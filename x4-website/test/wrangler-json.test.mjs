/**
 * scripts/wrangler-json.mjs reads the --json output of `wrangler preview`
 * for scripts/worker-preview.sh (XFO-2850). Wrangler prints the build output
 * before the JSON, and the Preview URL must be on the preview-only host.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJson, previewUrls } from '../scripts/wrangler-json.mjs';

const OUTPUT = `[custom build] Running: npm run build
[custom build] 00:30:16 [build] Complete!
{
  "preview": { "urls": ["https://pr-12.x4-website-previews.xfour.co.uk"] },
  "deployment": { "urls": ["https://01e74209.x4-website-previews.xfour.co.uk"] }
}
`;

test('reads the JSON after the build output', () => {
	assert.equal(parseJson(OUTPUT).preview.urls.length, 1);
	assert.throws(() => parseJson('[custom build] no json here'));
});

test('picks the URL of the Preview itself, and lists host names only', () => {
	const { url, hosts } = previewUrls(OUTPUT, 'pr-12');
	assert.equal(url, 'https://pr-12.x4-website-previews.xfour.co.uk');
	assert.deepEqual(hosts, ['pr-12.x4-website-previews.xfour.co.uk', '01e74209.x4-website-previews.xfour.co.uk']);
});

test('no URL for this Preview gives an empty string, never another Preview', () => {
	assert.equal(previewUrls(OUTPUT, 'pr-99').url, '');
});
