// Cloudflare forbids `new Function` at run time, which Fastify's router (find-my-way) uses as a speed-up.
// This makes a copy of the router with plain functions instead; wrangler.jsonc points 'find-my-way' at it.
// If an update changes the router, the build stops here with an error rather than breaking the live app.
import fs from 'node:fs';
const from = 'node_modules/find-my-way';
const to = 'dist/find-my-way';
fs.rmSync(to, { recursive: true, force: true });
fs.mkdirSync(to, { recursive: true });
fs.cpSync(`${from}/index.js`, `${to}/index.js`);
fs.cpSync(`${from}/package.json`, `${to}/package.json`);
fs.cpSync(`${from}/lib`, `${to}/lib`, { recursive: true });

function patch(file, start, end, replacement) {
  const text = fs.readFileSync(`${to}/${file}`, 'utf8');
  const a = text.indexOf(start);
  const b = text.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`find-my-way changed: update cloudflare/prepare-router.mjs (${file})`);
  fs.writeFileSync(`${to}/${file}`, text.slice(0, a) + replacement + text.slice(b + end.length));
}
patch('lib/node.js', '  const lines = []\n  for (let i = 1', '// eslint-disable-line',
  '  return (path, i) => path.startsWith(prefix, i)');
patch('lib/handler-storage.js', "    const fnBody = [\"'use strict'\"]", '// eslint-disable-line',
  `    return function (param0, param1, param2, param3, extraParams) {
      const values = [param0, param1, param2, param3]
      const out = new NullObject()
      for (let i = 0; i < params.length; i++) out[params[i]] = i < 4 ? values[i] : extraParams[i - 4]
      return out
    }`);
// Only used by routes limited to a host or version; the app has none.
patch('lib/handler-storage.js', "this._getHandlerMatchingConstraints = new Function(", '// eslint-disable-line',
  'this._getHandlerMatchingConstraints = () => this.unconstrainedHandler');
// The optional compiled mode: stay with the normal tree search.
patch('index.js', 'Router.prototype.compile = function compile () {', '\n', 'Router.prototype.compile = function compile () {\n  return\n');
