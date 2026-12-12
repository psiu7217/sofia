import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import {
  AssessmentInputError, OFFER, questionnaire, sampleSubmission, scoreAssessment,
} from './lib/assessment.mjs';
import { generateMockAnalysis } from './lib/mock-analysis.mjs';
import { createOpenRouterAnalyzer } from './lib/openrouter-analysis.mjs';
import { serveSofiaLanding } from './lib/sofia-landing.mjs';

const APP_ROOT = new URL('./public/', import.meta.url);
const HOST = process.env.SOFIA_DEMO_HOST || '127.0.0.1';
const MAX_BODY_BYTES = 4096;
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/test', ['test.html', 'text/html; charset=utf-8']],
  ['/welcome/privacy.php', ['privacy.html', 'text/html; charset=utf-8']],
  ['/sofia-flow.css', ['sofia-flow.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/report-topics.js', ['report-topics.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/assets/hero.webp', ['assets/hero.webp', 'image/webp']],
  ['/assets/onest.ttf', ['assets/onest.ttf', 'font/ttf']],
  ['/assets/playfair-italic.ttf', ['assets/playfair-italic.ttf', 'font/ttf']],
]);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, type, body) {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  });
  response.end(body);
}

function sendJson(response, status, data) {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(data));
}

async function readJson(request) {
  const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new RequestError(415, 'Ожидается запрос в формате JSON.');
  }

  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      request.resume();
      throw new RequestError(413, 'Запрос слишком большой.');
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'Не удалось прочитать ответы.');
  }
}

export function createAppServer({ analyze = generateMockAnalysis } = {}) {
  async function report(input, example, signal) {
    const profile = scoreAssessment(input);
    const analyzer = example ? generateMockAnalysis : analyze;
    const { source = 'mock', modelIssue, providerStatus, ...guidance } = await analyzer(profile, signal);
    const { mode, goalLabel, interests, evidence, ratingCounts } = profile;
    const analysis = { ...guidance, mode, goalLabel, interests, evidence, ratingCounts };
    return { analysis, example, offer: OFFER, source, modelIssue, providerStatus };
  }

  return createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, async (request, response) => {
    try {
      const { pathname } = new URL(request.url, `http://${HOST}`);
      if (await serveSofiaLanding(request, response, pathname)) return;

      if ((request.method === 'GET' || request.method === 'HEAD') && staticFiles.has(pathname)) {
        const [file, type] = staticFiles.get(pathname);
        send(response, 200, type, await readFile(new URL(file, APP_ROOT)));
        return;
      }

      if (request.method === 'GET' && pathname === '/api/assessment') {
        sendJson(response, 200, questionnaire);
        return;
      }

      if (request.method === 'GET' && pathname === '/api/example') {
        sendJson(response, 200, await report(sampleSubmission, true));
        return;
      }

      if (request.method === 'POST' && pathname === '/api/analysis') {
        const abort = new AbortController();
        response.once('close', () => abort.abort());
        const result = await report(await readJson(request), false, abort.signal);
        if (!response.destroyed) sendJson(response, 200, result);
        return;
      }

      if (request.method === 'POST' && pathname === '/api/demo-checkout') {
        const payload = await readJson(request);
        if (payload?.plan !== OFFER.id) {
          throw new RequestError(400, 'Такого тарифа нет в демо.');
        }
        sendJson(response, 200, { status: 'simulated', reference: randomUUID(), charged: 0 });
        return;
      }

      sendJson(response, 404, { error: 'Страница не найдена.' });
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      if (error instanceof AssessmentInputError) {
        sendJson(response, 400, { error: error.message });
      } else if (error instanceof RequestError) {
        sendJson(response, error.status, { error: error.message });
      } else {
        console.error('Career preview request failed:', error.message);
        sendJson(response, 500, { error: 'Не удалось подготовить результат. Попробуйте ещё раз.' });
      }
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.SOFIA_DEMO_PORT ?? 4173);
  createAppServer({ analyze: createOpenRouterAnalyzer() }).listen(port, HOST, function () {
    console.log(`Демо SOFIA AI — http://${HOST}:${this.address().port}/`);
  });
}
