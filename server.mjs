// «Полка» on your own machine: the same server as polka.ikorkod.workers.dev, with SQLite and a folder
// instead of Cloudflare. Needs Node 22.16 or newer and nothing else.
//
//   POLKA_URL=https://books.example.com node server.mjs
//
// POLKA_URL    the address readers and phones will use (https: the iPhone app opens nothing else)
// POLKA_DATA   where everything is kept (default ./data): polka.sqlite, files/, backup/, secret.key
// PORT, HOST   where to listen (default 8080 on every address)
// POLKA_PROXY  who stands in front and names the visitor's address: «xff» (Caddy, nginx, Tailscale),
//              «cloudflare» (Tunnel); empty: nobody
// SIGNUPS      first (default): the first card is yours and no others are made; open; closed
// Also taken as they are: NOTION_CLIENT_ID, NOTION_CLIENT_SECRET, TELEGRAM_BOT_NAME,
// TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, PLUGIN_REPO, XTEINK_REPO.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './d1.mjs';
import { openFiles } from './files.mjs';
import { publicFetch } from './public-fetch.mjs';

const HERE = new URL('.', import.meta.url);
const say = (...x) => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...x);

function secret(dir) {
  const path = join(dir, 'secret.key');
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600 });
  return readFileSync(path, 'utf8').trim();
}

// The database as the code expects it: made on the first start, brought up on the next ones, with a
// copy beside it before anything is changed.
function prepare(DB, dir, sql) {
  const has = DB.sqlite.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = 'meta'").get();
  const version = has ? Number(DB.sqlite.prepare("SELECT v FROM meta WHERE k = 'schema'").get()?.v || 0) : 0;
  const steps = readdirSync(sql).filter((f) => /^\d{4}-.*\.sql$/.test(f) && Number(f.slice(0, 4)) > version).sort();
  if (!steps.length) return;
  if (has) copy(DB, dir, `before-${steps[0].slice(0, 4)}`);
  for (const f of steps) {
    DB.sqlite.exec('BEGIN IMMEDIATE');
    try {
      DB.sqlite.exec(readFileSync(new URL(f, sql), 'utf8'));
      DB.sqlite.exec('COMMIT');
    } catch (e) {
      DB.sqlite.exec('ROLLBACK');
      throw new Error(`migrations/${f}: ${e.message}. Nothing was changed.`);
    }
    if (has) say('database:', f);
  }
}

function copy(DB, dir, name) {
  const to = join(dir, 'backup', `${name}.sqlite`);
  mkdirSync(join(dir, 'backup'), { recursive: true });
  rmSync(to, { force: true });
  DB.sqlite.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
}

export async function start(options = {}) {
  const e = { ...process.env, ...options };
  const dir = e.POLKA_DATA || './data';
  const sql = e.POLKA_SQL ? pathToFileURL(`${e.POLKA_SQL}/`) : new URL('migrations/', HERE);
  mkdirSync(join(dir, 'files'), { recursive: true });
  const DB = openDatabase(join(dir, 'polka.sqlite'));
  prepare(DB, dir, sql);
  const address = e.POLKA_URL ? new URL(e.POLKA_URL).origin : '';
  const pass = ['NOTION_CLIENT_ID', 'NOTION_CLIENT_SECRET', 'NOTION_API', 'TELEGRAM_BOT_NAME', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_API', 'PLUGIN_REPO', 'PLUGIN_RELEASES', 'XTEINK_REPO', 'XTEINK_RELEASES', 'IOS_LINKS', 'OBSIDIAN_ID', 'PAGE_ALLOW_LOCAL', 'PBKDF2_ITERATIONS', 'SIGNUPS_PER_IP_DAY'];
  const env = {
    // No daily allowances of a free plan here: the machine is yours.
    PBKDF2_ITERATIONS: '200000', COVERS_PER_USER_DAY: '100000', COVERS_PER_DAY: '1000000', TRASH_PER_RUN: '1000',
    SYNC_ROWS_PER_DEVICE_DAY: '2000000', SYNC_ROWS_PER_DAY: '20000000', IOS_LINKS: '1', OBSIDIAN_ID: 'polka',
    ...Object.fromEntries(pass.filter((k) => e[k]).map((k) => [k, String(e[k])])),
    SELF_HOSTED: '1', SIGNUPS: ['open', 'closed'].includes(e.SIGNUPS) ? e.SIGNUPS : 'first',
    YBX_KEY: /^[a-f0-9]{64}$/.test(e.YBX_KEY || '') ? e.YBX_KEY : secret(dir),
    DB, FILES: openFiles(join(dir, 'files')),
    ...(e.PAGE_ALLOW_LOCAL ? {} : { PAGE_FETCH: publicFetch }),
  };
  const worker = (await import(e.POLKA_WORKER ? pathToFileURL(e.POLKA_WORKER).href : new URL('worker.js', HERE).href)).default;
  const running = new Set();
  const ctx = {
    waitUntil(p) {
      const q = Promise.resolve(p).catch((err) => console.error('polka, afterwards:', err)).finally(() => running.delete(q));
      running.add(q);
    },
    passThroughOnException() {},
  };

  const proxy = e.POLKA_PROXY || '';
  const last = (v) => String(v || '').split(',').pop().trim();
  const server = createServer(async (req, res) => {
    const own = !address;
    const scheme = proxy && last(req.headers['x-forwarded-proto']) === 'https' ? 'https' : 'http';
    const base = own ? `${scheme}://${(proxy && last(req.headers['x-forwarded-host'])) || req.headers.host || 'localhost'}` : address;
    try {
      const headers = new Headers();
      for (let i = 0; i < req.rawHeaders.length; i += 2) if (!/^(cf-|x-forwarded-|host$|connection$|expect$)/i.test(req.rawHeaders[i])) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
      // The limits on tries count by this address, so a visitor must not be able to name it.
      headers.set('CF-Connecting-IP', (proxy === 'cloudflare' && req.headers['cf-connecting-ip']) || (proxy === 'xff' && last(req.headers['x-forwarded-for'])) || req.socket.remoteAddress || 'local');
      const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req);
      const gone = new AbortController();
      res.on('close', () => { if (!res.writableFinished) gone.abort(); });
      const answer = await worker.fetch(new Request(new URL(req.url, base), { method: req.method, headers, body, duplex: 'half', redirect: 'manual' }), env, ctx);
      res.statusCode = answer.status;
      answer.headers.forEach((v, k) => { if (k !== 'set-cookie') res.setHeader(k, v); });
      // Without https (a home network) a browser would throw a «Secure» cookie away.
      const cookies = answer.headers.getSetCookie().map((c) => (base.startsWith('https:') ? c : c.replace(/;\s*Secure/i, '')));
      if (cookies.length) res.setHeader('Set-Cookie', cookies);
      if (base.startsWith('https:')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      if (!answer.body || req.method === 'HEAD') {
        if (answer.body) await answer.body.cancel();
        res.end();
      } else await pipeline(Readable.fromWeb(answer.body), res, { signal: gone.signal }).catch(() => {});
    } catch (err) {
      console.error('polka:', err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"error":"server"}');
    }
  });
  server.requestTimeout = 15 * 60 * 1000; // a big book over a slow line

  // What Cloudflare's cron does every ten minutes, and a copy of the database every night.
  let slot = Math.floor(Date.now() / 600000);
  let night = new Date().getDate();
  const clock = setInterval(() => {
    const now = Math.floor(Date.now() / 600000);
    if (now !== slot) {
      slot = now;
      ctx.waitUntil(worker.scheduled({ scheduledTime: now * 600000, cron: '*/10 * * * *' }, env, ctx));
    }
    const day = new Date().getDate();
    if (day !== night && new Date().getHours() >= 4) {
      night = day;
      try {
        copy(DB, dir, `day-${new Date().getDay()}`); // the last seven
      } catch (err) {
        console.error('polka, the copy:', err);
      }
    }
  }, 20000);

  await new Promise((resolve) => server.listen(Number(e.PORT ?? 8080), e.HOST || undefined, resolve));
  const stop = async () => {
    clearInterval(clock);
    await new Promise((resolve) => { server.close(resolve); server.closeIdleConnections(); setTimeout(() => server.closeAllConnections(), 5000).unref(); });
    await Promise.allSettled([...running]);
    DB.sqlite.close();
  };
  return { port: server.address().port, address, env, stop };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const polka = await start();
  say(`«Полка» is on port ${polka.port}. ${polka.address ? `Open ${polka.address}` : 'Set POLKA_URL to the https address your phone will use.'}`);
  for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => { polka.stop().then(() => process.exit(0)); });
}
