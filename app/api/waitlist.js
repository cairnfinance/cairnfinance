import { storeFromEnv, waitlistHandler } from '../waitlist/store.mjs';

// Vercel function. Set KV_REST_API_URL and KV_REST_API_TOKEN (Upstash Redis) and, optionally,
// WAITLIST_SPRINT_REVIEW to the sprint review date (ISO 8601), after which unconsented emails expire.
const handle = waitlistHandler({ store: storeFromEnv(), sprintReview: process.env.WAITLIST_SPRINT_REVIEW });

export const POST = handle;
export const DELETE = handle;
