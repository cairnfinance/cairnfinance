import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryStore, normalizeEmail, retentionSeconds, waitlistHandler } from './store.mjs';

const DAY = 86_400;
const post = (body, method = 'POST', origin = 'https://cairnfinance.xyz') => new Request('https://cairnfinance.xyz/api/waitlist', {
  method, headers: { 'Content-Type': 'application/json', origin }, body: JSON.stringify(body),
});

test('the waitlist stores only an email, consents and tagged-link source', async () => {
  const store = memoryStore();
  const handle = waitlistHandler({ store, now: () => Date.parse('2026-12-01T00:00:00Z') });
  const response = await handle(post({
    email: ' Person@Example.COM ', sprintConsent: true, betaConsent: false, wallet: 'GABC', name: 'Someone',
    source: 'Instagram', medium: 'social', campaign: 'one-stone', page: 'basket',
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await store.list(), [{
    email: 'person@example.com', sprintConsent: true, betaConsent: false, source: 'instagram', medium: 'social',
    campaign: 'one-stone', page: 'basket', joinedAt: '2026-12-01T00:00:00.000Z',
  }]);
  assert.equal((await handle(post({ email: 'person@example.com' }, 'DELETE'))).status, 200);
  assert.deepEqual(await store.list(), []);
});

test('the waitlist requires sprint consent, a valid email and the same origin', async () => {
  const store = memoryStore();
  const handle = waitlistHandler({ store });
  assert.equal((await handle(post({ email: 'a@b.co', sprintConsent: false }))).status, 400);
  assert.equal((await handle(post({ email: 'not-an-email', sprintConsent: true }))).status, 400);
  assert.equal((await handle(post({ email: 'a@b.co', sprintConsent: true }, 'POST', 'https://elsewhere.example'))).status, 403);
  assert.equal((await handle(post({ email: 'a@b.co', sprintConsent: true, website: 'spam' }))).status, 200);
  assert.deepEqual(await store.list(), []);
  assert.equal((await waitlistHandler({ store: null })(post({ email: 'a@b.co', sprintConsent: true }))).status, 503);
  assert.equal(normalizeEmail('x'.repeat(250) + '@b.co'), null);
});

test('emails expire after the sprint review, or within six months with beta consent', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  assert.equal(retentionSeconds(true, now), 180 * DAY);
  assert.equal(retentionSeconds(false, now, '2027-01-05T00:00:00Z'), 35 * DAY);
  assert.equal(retentionSeconds(false, now), 45 * DAY);
  assert.equal(retentionSeconds(false, now, '2020-01-01'), 45 * DAY);
});
