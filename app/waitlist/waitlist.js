// Cairn waitlist: email only, with required sprint-contact consent and optional future-beta consent.
// Tagged links (utm_source, utm_medium, utm_campaign) are kept for this visit so sign-ups can be attributed.
const TAG_KEY = 'cairn-tags';
const TAGS = ['utm_source', 'utm_medium', 'utm_campaign'];

function currentTags() {
  const params = new URLSearchParams(location.search);
  const fresh = Object.fromEntries(TAGS.map(key => [key, params.get(key) ?? '']).filter(([, value]) => value));
  try {
    if (Object.keys(fresh).length) sessionStorage.setItem(TAG_KEY, JSON.stringify(fresh));
    return JSON.parse(sessionStorage.getItem(TAG_KEY)) ?? {};
  } catch {
    return fresh;
  }
}

const tags = currentTags();

function say(form, message, problem = false) {
  const target = form.querySelector('.wl-msg');
  target.textContent = message;
  target.hidden = !message;
  target.classList.toggle('is-error', problem);
}

function setMode(form, removing) {
  form.dataset.mode = removing ? 'remove' : 'join';
  for (const box of form.querySelectorAll('.check')) box.hidden = removing;
  const submit = form.querySelector('[type="submit"]');
  submit.dataset.label ??= submit.textContent;
  submit.textContent = removing ? 'Remove my email' : submit.dataset.label;
  const toggle = form.querySelector('[data-waitlist-remove]');
  if (toggle) toggle.textContent = removing ? 'Join instead' : 'Remove my email';
  say(form, '');
}

async function submit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const removing = form.dataset.mode === 'remove';
  const fields = form.elements;
  const email = fields.email.value.trim();
  const button = form.querySelector('[type="submit"]');
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email) || email.length > 254) {
    return say(form, 'Enter a valid email address.', true);
  }
  if (!removing && !fields.sprint.checked) {
    return say(form, 'Tick the first box so Cairn may contact you about the pilot.', true);
  }
  button.disabled = true;
  say(form, removing ? 'Removing…' : 'Joining…');
  try {
    const response = await fetch('/api/waitlist', {
      method: removing ? 'DELETE' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(removing ? { email } : {
        email,
        sprintConsent: true,
        betaConsent: fields.beta.checked,
        website: fields.website?.value ?? '',
        page: form.dataset.page || 'landing',
        source: tags.utm_source ?? '',
        medium: tags.utm_medium ?? '',
        campaign: tags.utm_campaign ?? '',
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'The waitlist is unavailable right now. Try again soon.');
    form.reset();
    if (removing) setMode(form, false);
    say(form, removing ? 'Your email has been removed from the Cairn waitlist.'
      : 'You’re on the list. We’ll email you about the Testnet pilot.');
  } catch (error) {
    say(form, error.message, true);
  } finally {
    button.disabled = false;
  }
}

for (const form of document.querySelectorAll('form[data-waitlist]')) {
  form.addEventListener('submit', submit);
  form.querySelector('[data-waitlist-remove]')?.addEventListener('click', () => setMode(form, form.dataset.mode !== 'remove'));
}
