/** web-push with its own encryption and signing, delivered with fetch() instead of Node's https client. */
// @ts-expect-error plain JavaScript file; the relative path avoids the alias in wrangler.jsonc
import webpush from '../node_modules/web-push/src/index.js';

export default {
  generateVAPIDKeys: () => webpush.generateVAPIDKeys(),
  async sendNotification(sub: unknown, payload: string, options: unknown): Promise<void> {
    const d = webpush.generateRequestDetails(sub, payload, options);
    const headers = new Headers();
    for (const [k, v] of Object.entries(d.headers)) if (k.toLowerCase() !== 'content-length') headers.set(k, String(v));
    const res = await fetch(d.endpoint, { method: d.method, headers, body: d.body });
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(`Push service answered ${res.status}: ${text.slice(0, 200)}`), { statusCode: res.status });
  },
};
