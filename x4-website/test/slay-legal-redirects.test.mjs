/*
 * The Slay app, version 1.4 and older, links to two addresses on this site that
 * were never built. Both must answer with a permanent redirect to the labs
 * site, where the real policies are. See public/_redirects.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const redirects = readFileSync(join(here, '..', 'public', '_redirects'), 'utf8');

const OLD_TO_NEW = [
    ['/slay/privacy', 'https://labs.xfour.co.uk/legal/slay/privacy/'],
    ['/slay/terms.html', 'https://labs.xfour.co.uk/legal/slay/terms/'],
];

for (const [from, to] of OLD_TO_NEW) {
    test(`${from} redirects permanently to ${to}`, () => {
        const rule = redirects
            .split('\n')
            .map((line) => line.trim().split(/\s+/))
            .find((parts) => parts[0] === from);
        assert.ok(rule, `no redirect rule for ${from}`);
        assert.deepEqual(rule, [from, to, '301']);
    });
}
