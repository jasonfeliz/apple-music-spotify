import { createLimiter, sleep } from './limiter.js';

export const spotifyLimiter = createLimiter(125);
export const appleLimiter = createLimiter(200);

export function safeMessage(service, status, text) {
  let detail = '';
  try {
    const body = JSON.parse(text);
    const raw = body.error_description
      || body.error?.message
      || body.errors?.[0]?.detail
      || (typeof body.error === 'string' ? body.error : '');
    detail = typeof raw === 'string' ? raw : '';
  } catch {
    detail = '';
  }
  detail = detail.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/\s+/g, ' ').trim().slice(0, 240);
  return `${service} request failed (${status})${detail ? `: ${detail}` : ''}`;
}

export async function fetchJson(limiter, url, options, { service }) {
  return limiter.schedule(async () => {
    let attempt = 0;
    for (;;) {
      const res = await fetch(url, options);
      if ((res.status === 429 || res.status >= 500) && attempt < 5) {
        attempt += 1;
        const retryAfter = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 30_000)
          : Math.min(500 * 2 ** (attempt - 1), 30_000);
        await sleep(waitMs);
        continue;
      }
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(safeMessage(service, res.status, text));
        err.status = res.status;
        throw err;
      }
      if (!text) return null;
      try {
        return JSON.parse(text);
      } catch {
        const err = new Error(`${service} returned a response that was not JSON (${res.status}).`);
        err.status = res.status;
        throw err;
      }
    }
  });
}
