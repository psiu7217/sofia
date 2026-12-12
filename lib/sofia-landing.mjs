import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

const root = new URL('../sofia-landing/', import.meta.url);
const html = 'text/html; charset=utf-8';
const script = 'text/javascript; charset=utf-8';
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const pagePolicy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const assets = new Map([
  ['/', ['index.html', html]],
  // The original privacy URL currently serves the same landing page.
  ['/welcome/privacy.php', ['index.html', html]],
  ['/_sofia/theme.js', ['_sofia/theme.js', script]],
  ['/_sofia/landing.js', ['_sofia/landing.js', script]],
  ['/_sofia/landing.css', ['_sofia/landing.css', 'text/css; charset=utf-8']],
  ['/favicon.ico', ['favicon.ico', 'image/x-icon']],
  ['/icon-180.png', ['icon-180.png', 'image/png']],
  ['/og.jpg', ['og.jpg', 'image/jpeg']],
  ['/chto-takoe-sofia-ai.html', ['chto-takoe-sofia-ai.html', html]],
  ['/o-kompanii.html', ['o-kompanii.html', html]],
  ['/nikita-kurakin.html', ['nikita-kurakin.html', html]],
]);

function parseVideoRange(value, size) {
  if (!value) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return null;

  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end && Number.isSafeInteger(start) && Number.isSafeInteger(end) ? { start, end } : null;
}

async function serveVideo(request, response) {
  const file = new URL('sofia-teaser.mp4', root);
  const { size } = await stat(file);
  const range = parseVideoRange(request.headers.range, size);
  const videoHeaders = { ...headers, 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' };

  if (!range) {
    response.writeHead(416, { ...videoHeaders, 'Content-Range': `bytes */${size}` });
    response.end();
    return;
  }

  const { start, end } = range;
  videoHeaders['Content-Length'] = end - start + 1;
  const partial = Boolean(request.headers.range);
  if (partial) videoHeaders['Content-Range'] = `bytes ${start}-${end}/${size}`;
  response.writeHead(partial ? 206 : 200, videoHeaders);

  if (request.method === 'HEAD') response.end();
  else await pipeline(createReadStream(file, { start, end }), response);
}

export async function serveSofiaLanding(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;

  try {
    if (pathname === '/sofia-teaser.mp4') {
      await serveVideo(request, response);
      return true;
    }

    const report = /^\/reports\/(?:opt\/)?(?:pro\/pro-0[1-7]|junior\/junior-(?:0[1-9]|1[01]))\.jpg$/.test(pathname);
    const asset = report ? [pathname.slice(1), 'image/jpeg'] : assets.get(pathname);
    if (!asset) return false;

    const [relativePath, type] = asset;
    const body = await readFile(new URL(relativePath, root));
    const assetHeaders = { ...headers, 'Content-Type': type, 'Content-Length': body.length };
    if (type === html) assetHeaders['Content-Security-Policy'] = pagePolicy;
    response.writeHead(200, assetHeaders);
    response.end(request.method === 'HEAD' ? undefined : body);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT' && !response.headersSent) return false;
    throw error;
  }
}
