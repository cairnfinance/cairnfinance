// Waitlist storage and request handling, shared by the Vercel function and the local server.
//
// Each record holds only an email address, its consents, the tagged-link source of the visit and the
// sign-up time. Records expire automatically: after the sprint review without future-beta consent, and
// within six months with it. A DELETE request removes a record at once.

const DAY = 24 * 60 * 60;
const RETAINED_DAYS = 180;
const DEFAULT_SPRINT_DAYS = 45;
const PREFIX = 'waitlist:';
const TAG = /^[\w.-]{0,64}$/;
const PAGES = new Set(['landing', 'basket']);

export function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email) ? email : null;
}

function tag(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return TAG.test(text) ? text : '';
}

// Seconds until the record must be deleted.
export function retentionSeconds(betaConsent, now, sprintReview) {
  if (betaConsent) return RETAINED_DAYS * DAY;
  const review = Date.parse(sprintReview ?? '');
  const until = Number.isFinite(review) && review > now ? review : now + DEFAULT_SPRINT_DAYS * DAY * 1000;
  return Math.max(DAY, Math.ceil((until - now) / 1000));
}

export function memoryStore() {
  const records = new Map();
  return {
    async put(email, record, ttl) { records.set(email, { record, expires: Date.now() + ttl * 1000 }); },
    async remove(email) { return records.delete(email); },
    async list() {
      return [...records.values()].filter(({ expires }) => expires > Date.now()).map(({ record }) => record);
    },
  };
}

// Upstash Redis over its REST API, as provisioned by the Vercel KV / Upstash integration.
export function redisStore(url, token) {
  const call = async commands => {
    const response = await fetch(url.replace(/\/$/, '') + '/pipeline', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
    });
    if (!response.ok) throw new Error('Waitlist storage returned ' + response.status);
    const results = await response.json();
    for (const item of results) if (item.error) throw new Error(item.error);
    return results.map(item => item.result);
  };
  return {
    async put(email, record, ttl) { await call([['SET', PREFIX + email, JSON.stringify(record), 'EX', String(ttl)]]); },
    async remove(email) { return (await call([['DEL', PREFIX + email]]))[0] > 0; },
    async list() {
      const keys = [];
      let cursor = '0';
      do {
        const [[next, batch]] = await call([['SCAN', cursor, 'MATCH', PREFIX + '*', 'COUNT', '200']]);
        cursor = next;
        keys.push(...batch);
      } while (cursor !== '0');
      if (!keys.length) return [];
      const [values] = await call([['MGET', ...keys]]);
      return values.filter(Boolean).map(value => JSON.parse(value));
    },
  };
}

export function storeFromEnv(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? redisStore(url, token) : null;
}

function reply(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export function waitlistHandler({ store, sprintReview, now = () => Date.now() }) {
  return async request => {
    if (!['POST', 'DELETE'].includes(request.method)) return reply(405, { error: 'Use POST to join or DELETE to leave.' });
    const origin = request.headers.get('origin');
    if (origin && new URL(origin).host !== new URL(request.url).host) return reply(403, { error: 'Sign up from the Cairn site.' });
    if (!store) return reply(503, { error: 'The waitlist is not open yet. Try again soon.' });
    let body;
    try {
      const text = await request.text();
      if (text.length > 2048) throw new Error('too large');
      body = JSON.parse(text);
    } catch {
      return reply(400, { error: 'Send the form again.' });
    }
    const email = normalizeEmail(body?.email);
    if (!email) return reply(400, { error: 'Enter a valid email address.' });

    try {
      if (request.method === 'DELETE') {
        await store.remove(email);
        return reply(200, { ok: true });
      }
      // A filled hidden field means an automated submission; accept it silently without storing.
      if (body.website) return reply(200, { ok: true });
      if (body.sprintConsent !== true) return reply(400, { error: 'Consent to sprint contact is required to join.' });
      const betaConsent = body.betaConsent === true;
      const time = now();
      await store.put(email, {
        email,
        sprintConsent: true,
        betaConsent,
        source: tag(body.source),
        medium: tag(body.medium),
        campaign: tag(body.campaign),
        page: PAGES.has(body.page) ? body.page : 'landing',
        joinedAt: new Date(time).toISOString(),
      }, retentionSeconds(betaConsent, time, sprintReview));
      return reply(200, { ok: true });
    } catch {
      return reply(503, { error: 'The waitlist is unavailable right now. Try again soon.' });
    }
  };
}
