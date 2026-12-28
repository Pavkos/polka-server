// Web pages for «Статья по ссылке» are fetched by this server, and this server stands in somebody's
// home: a page must not be able to send it to the router or the neighbours in the network. Every
// address is checked after the name is resolved, on the very connection that is made.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';

const inside = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) inside.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) inside.addSubnet(a, n, 'ipv6');

export function isInside(address) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return inside.check(mapped[1], 'ipv4');
  if (/^::ffff:/i.test(address)) return true;
  const family = net.isIP(address);
  return !family || inside.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

function lookup(host, options, done) {
  dns.lookup(host, { ...options, all: true }, (error, list) => {
    if (error) return done(error);
    if (!list.length || list.some((a) => isInside(a.address))) return done(new Error('an address inside the network'));
    return options.all ? done(null, list) : done(null, list[0].address, list[0].family);
  });
}

// fetch() as far as src/worker.js uses it: GET, no redirects followed, a body to read or cancel.
export function publicFetch(address, { headers = {}, signal } = {}) {
  const u = new URL(address);
  return new Promise((resolve, reject) => {
    if (net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && isInside(u.hostname.replace(/^\[|\]$/g, ''))) {
      reject(new Error('an address inside the network'));
      return;
    }
    const request = (u.protocol === 'https:' ? https : http).request(u, {
      lookup, agent: false, headers: { ...headers, 'Accept-Encoding': 'gzip, br, deflate' }, signal: signal || AbortSignal.timeout(20000),
    }, (r) => {
      const head = new Headers();
      for (let i = 0; i < r.rawHeaders.length; i += 2) {
        try {
          head.append(r.rawHeaders[i], r.rawHeaders[i + 1]);
        } catch {
          /* a header no browser would take either */
        }
      }
      const unpack = { gzip: zlib.createGunzip, br: zlib.createBrotliDecompress, deflate: zlib.createInflate }[String(r.headers['content-encoding'] || '').toLowerCase()];
      let body = r;
      if (unpack) {
        body = unpack();
        r.on('error', (e) => body.destroy(e)).pipe(body);
        head.delete('Content-Encoding');
        head.delete('Content-Length');
      }
      const none = [204, 205, 304].includes(r.statusCode);
      if (none) r.resume();
      resolve(new Response(none ? null : Readable.toWeb(body), { status: r.statusCode, headers: head }));
    });
    request.on('error', reject);
    request.end();
  });
}
