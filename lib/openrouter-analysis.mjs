import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { reportTopics } from '../public/report-topics.js';
import { generateMockAnalysis } from './mock-analysis.mjs';

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_MODEL = 'minimax/minimax-m4';
const REQUEST_TIMEOUT_MS = 35_000;
const reportTopicIds = new Set(reportTopics.map(({ id }) => id));
const PROMPT_FILE = new URL('../prompts/career-analysis.ru.txt', import.meta.url);
const DEFAULT_KEY_FILE = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, 'SofiaAI', 'openrouter-api-key.txt')
  : join(homedir(), '.config', 'sofia-ai', 'openrouter-api-key.txt');

export async function readOpenRouterKey() {
  const file = process.env.OPENROUTER_API_KEY_FILE?.trim() || DEFAULT_KEY_FILE;
  try {
    const key = (await readFile(file, 'utf8')).trim();
    if (/\s/u.test(key)) throw new Error('В файле ключа должна быть одна строка.');
    return key;
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

function validatedText(value, maxLength) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (!result || result.length > maxLength) throw new Error('Некорректное поле отчёта.');
  return result;
}

function parsePersonalTopics(input) {
  if (!Array.isArray(input)) return [];
  const topics = [];
  const usedIds = new Set();
  const usedTitles = new Set();
  for (const candidate of input) {
    const id = candidate?.id;
    const title = typeof candidate?.title === 'string' ? candidate.title.trim() : '';
    const description = typeof candidate?.description === 'string' ? candidate.description.trim() : '';
    const titleKey = title.toLowerCase();
    if (!reportTopicIds.has(id) || usedIds.has(id) || usedTitles.has(titleKey) ||
        !title || title.length > 78 || !description || description.length > 145) continue;

    topics.push({ id, title, description });
    usedIds.add(id);
    usedTitles.add(titleKey);
    if (topics.length === 3) break;
  }
  return topics;
}

function parseGuidance(content, profile) {
  const value = JSON.parse(content);
  const leaderCodes = profile.leaders.map(({ code }) => code);
  const expectedCodes = profile.mode === 'focused' ? [leaderCodes[0], leaderCodes.at(-1)] : [];
  if (!Array.isArray(value?.directions) || value.directions.length !== expectedCodes.length) {
    throw new Error('Некорректное число направлений в отчёте.');
  }

  const twoLeaders = profile.mode === 'focused' && leaderCodes.length === 2;
  const directions = value.directions.map((direction, index) => {
    if (direction?.code !== expectedCodes[index]) throw new Error('Неверная шкала направления.');
    const entry = {
      name: validatedText(direction.name, 90),
      description: validatedText(direction.description, 230),
    };
    if (twoLeaders) {
      entry.trial = {
        title: validatedText(direction.trial?.title, 100),
        text: validatedText(direction.trial?.text, 360),
      };
    }
    return entry;
  });

  const timingFocusId = profile.timingFocusId;
  const validFocus = (value.timingFocusId ?? null) === timingFocusId;
  const next = validFocus
    ? validatedText(value.step?.next, 220)
    : generateMockAnalysis(profile).step.next;

  return {
    title: validatedText(value.title, 80),
    summary: validatedText(value.summary, 700),
    directions,
    personalTopics: parsePersonalTopics(value.personalTopics),
    timingFocusId: validFocus ? timingFocusId : null,
    step: {
      title: validatedText(value.step?.title, 100),
      text: validatedText(value.step?.text, 360),
      next,
    },
    chartNotes: {
      interests: validatedText(value.chartNotes?.interests, 190),
      ratings: validatedText(value.chartNotes?.ratings, 190),
    },
  };
}

function promptInput(profile) {
  const { version, goalLabel, mode, interests, leaders, ratingCounts, responses, timings } = profile;
  return {
    version, goalLabel, mode, interests, leaders, ratingCounts, timingFocusId: profile.timingFocusId,
    reportTopics,
    responses: responses.map((response) => ({ ...response, timing: timings[response.id] })),
  };
}

function mockResult(profile, modelIssue, providerStatus) {
  return { ...generateMockAnalysis(profile), source: 'mock', modelIssue, providerStatus };
}

export function createOpenRouterAnalyzer({
  model = process.env.OPENROUTER_MODEL?.trim() || DEFAULT_MODEL,
  fetchImpl = fetch,
  readKey = readOpenRouterKey,
} = {}) {
  return async (profile, signal) => {
    let issue = 'unavailable';
    try {
      const key = await readKey();
      if (!key) return mockResult(profile, 'missing_key');

      const prompt = await readFile(PROMPT_FILE, 'utf8');
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const response = await fetchImpl(ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: prompt },
            { role: 'user', content: JSON.stringify(promptInput(profile)) },
          ],
          response_format: { type: 'json_object' },
          provider: { require_parameters: true },
          reasoning: { effort: 'low', exclude: true },
          temperature: 0.1,
          max_tokens: 2900,
        }),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        console.warn(`OpenRouter ответил HTTP ${response.status}. Показан резервный отчёт.`);
        return mockResult(profile, 'provider_error', response.status);
      }

      issue = 'invalid_output';
      const payload = await response.json();
      const choice = payload.choices?.[0];
      const content = choice?.message?.content;
      if (choice?.finish_reason !== 'stop' || choice.message.refusal || typeof content !== 'string') {
        throw new Error('OpenRouter не вернул завершённый отчёт.');
      }
      return { ...parseGuidance(content, profile), source: 'openrouter' };
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn(issue === 'invalid_output' ? 'Ответ OpenRouter не прошёл проверку отчёта.' : 'Сбой при обращении к OpenRouter.');
      return mockResult(profile, issue);
    }
  };
}
