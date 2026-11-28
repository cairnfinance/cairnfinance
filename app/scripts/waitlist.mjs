// Waitlist administration for the weekly funnel review.
//
//   node scripts/waitlist.mjs report          Sign-ups by source, page and consent
//   node scripts/waitlist.mjs export          CSV of every current record
//   node scripts/waitlist.mjs delete <email>  Remove one email on request
//
// Reads KV_REST_API_URL and KV_REST_API_TOKEN from the environment.
import { normalizeEmail, storeFromEnv } from '../waitlist/store.mjs';

const store = storeFromEnv();
if (!store) {
  console.error('Set KV_REST_API_URL and KV_REST_API_TOKEN first.');
  process.exit(1);
}

const [command, argument] = process.argv.slice(2);
if (command === 'delete') {
  const email = normalizeEmail(argument);
  if (!email) throw new Error('Give the email address to delete.');
  console.log((await store.remove(email)) ? 'Deleted ' + email : 'No record for ' + email);
} else if (command === 'export') {
  const fields = ['email', 'sprintConsent', 'betaConsent', 'source', 'medium', 'campaign', 'page', 'joinedAt'];
  console.log(fields.join(','));
  for (const record of await store.list()) console.log(fields.map(field => JSON.stringify(record[field] ?? '')).join(','));
} else if (command === 'report') {
  const records = await store.list();
  const count = key => records.reduce((totals, record) => {
    const value = record[key] || '(untagged)';
    totals[value] = (totals[value] ?? 0) + 1;
    return totals;
  }, {});
  const tagged = records.filter(record => record.source).length;
  console.log('Sign-ups: ' + records.length);
  console.log('Attributed to tracked links: ' + tagged + (records.length ? ' (' + Math.round(100 * tagged / records.length) + '%)' : ''));
  console.log('Future-beta consent: ' + records.filter(record => record.betaConsent).length);
  console.log('From shared basket links: ' + records.filter(record => record.source === 'basket-share').length);
  console.table(count('source'));
  console.table(count('page'));
} else {
  console.error('Usage: node scripts/waitlist.mjs report | export | delete <email>');
  process.exit(1);
}
