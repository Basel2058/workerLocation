// After `vite build`: what the Node server does when serving the web app, as static files for Cloudflare.
import fs from 'node:fs';
const name = (process.env.APP_NAME ?? 'OnSite').replace(/[<>&"]/g, '');
const file = 'dist/web/index.html';
fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('%APP_NAME%', name));
// Keep in step with the headers in server/src/app.ts.
const csp = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tile.openstreetmap.org", "font-src 'self' data:", "connect-src 'self'",
  "media-src 'self' blob:", "worker-src 'self'", "manifest-src 'self'", "object-src 'none'", "base-uri 'self'",
  "form-action 'self'", "frame-ancestors 'none'",
].join('; ');
// No long Cache-Control for /assets/*: Cloudflare answers a missing file with the page (single-page-application), and a
// browser would then keep that page in place of a script for a year. The service worker keeps the files instead.
fs.writeFileSync('dist/web/_headers', `/*
  Content-Security-Policy: ${csp}
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: same-origin
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: geolocation=(self), camera=(self), microphone=(), payment=(), usb=()
  Strict-Transport-Security: max-age=31536000
`);
