// Covers the shipped demo walkthrough end to end. It exists because the demo used
// to create a newcomer pairing on the SAME browser helper and then revoke that new
// session, so its final "IDE access is unauthorized" assertion never held.

import { test } from 'node:test';
import { runDemo } from '../demo.mjs';
import { withMock } from './helpers.mjs';

test('demo walkthrough finishes and its final revocation assertion holds', async () => {
    await withMock(async (mock) => {
        await runDemo(mock);
    });
});
