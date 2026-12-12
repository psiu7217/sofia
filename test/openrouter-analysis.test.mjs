import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreAssessment, sampleSubmission } from '../lib/assessment.mjs';
import { generateMockAnalysis } from '../lib/mock-analysis.mjs';
import { createOpenRouterAnalyzer } from '../lib/openrouter-analysis.mjs';

const profile = scoreAssessment({
  ...sampleSubmission,
  timings: {
    patterns: { firstAnswerAfterMs: 24_000, elapsedIntervalMs: 22_000, activeIntervalMs: 21_000 },
    illustrate: { firstAnswerAfterMs: 95_000, elapsedIntervalMs: 71_000, activeIntervalMs: 2500 },
    experiment: { firstAnswerAfterMs: 110_000, elapsedIntervalMs: 5000, activeIntervalMs: 5000 },
  },
});

test('sends the scored interests and normalized timing to MiniMax and validates its report', async () => {
  const mock = generateMockAnalysis(profile);
  const personalTopics = [
    { id: 'professions', title: 'Аналитика или дизайн?', description: 'Сравните типичные задачи, чтобы выбрать первую пробу.' },
    { id: 'practice', title: 'Как испытать обе роли за неделю?', description: 'Подберите две практики по вашим интересам.' },
    { id: 'roadmap', title: 'Как собрать план перехода?', description: 'Разложите шаги смены сферы на ближайшие месяцы.' },
  ];
  const response = {
    ...mock,
    directions: mock.directions.map((direction, index) => ({ ...direction, code: profile.leaders[index].code })),
    timingFocusId: 'patterns',
    chartNotes: { interests: 'Два интереса получили близкие оценки.', ratings: 'Высокие оценки достались нескольким занятиям.' },
    personalTopics: [
      { ...personalTopics[0], id: 'unknown' },
      personalTopics[0],
      { ...personalTopics[0], title: 'Повтор раздела' },
      { ...personalTopics[1], title: personalTopics[0].title.toUpperCase() },
      personalTopics[1], personalTopics[2],
      { id: 'motivation', title: 'Четвёртая тема', description: 'Дополнительная тема отчёта.' },
    ],
  };
  const analyze = createOpenRouterAnalyzer({
    model: 'minimax/minimax-m4',
    readKey: async () => 'test-only-key',
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
      assert.equal(options.headers.Authorization, 'Bearer test-only-key');
      const request = JSON.parse(options.body);
      assert.equal(request.model, 'minimax/minimax-m4');
      assert.equal(request.response_format.type, 'json_object');
      assert.match(request.messages[0].content, /Холланда/);
      const input = JSON.parse(request.messages[1].content);
      assert.deepEqual(input.interests, profile.interests);
      assert.deepEqual(input.ratingCounts, profile.ratingCounts);
      assert.equal(input.timingFocusId, 'patterns');
      assert.equal(input.reportTopics.length, 10);
      assert.ok(input.reportTopics.some(({ id }) => id === 'professions'));
      assert.deepEqual(input.responses.find(({ id }) => id === 'patterns').timing, profile.timings.patterns);
      assert.equal(input.responses.find(({ id }) => id === 'illustrate').timing, undefined);
      assert.equal(input.responses[0].timing, undefined);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(response) } }] });
    },
  });
  const result = await analyze(profile);
  assert.equal(result.source, 'openrouter');
  assert.equal(result.timingFocusId, 'patterns');
  assert.deepEqual(result.chartNotes, response.chartNotes);
  assert.deepEqual(result.directions, mock.directions);
  assert.deepEqual(result.personalTopics, personalTopics);
});

test('discards an unsupported timing question while keeping the rest of the AI report', async () => {
  const mock = generateMockAnalysis(profile);
  const response = {
    ...mock,
    title: 'Два варианта для сравнения',
    directions: mock.directions.map((direction, index) => ({ ...direction, code: profile.leaders[index].code })),
    timingFocusId: 'experiment',
    step: { ...mock.step, next: 'Уточнение по неверному заданию' },
    chartNotes: { interests: 'Два ведущих интереса.', ratings: 'Разные оценки.' },
  };
  const analyze = createOpenRouterAnalyzer({
    readKey: async () => 'test-only-key',
    fetchImpl: async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(response) } }] }),
  });
  const result = await analyze(profile);
  assert.equal(result.source, 'openrouter');
  assert.equal(result.title, response.title);
  assert.equal(result.timingFocusId, null);
  assert.equal(result.step.next, mock.step.next);
});

test('keeps the result available when the key is missing or the model output is malformed', async () => {
  const withoutKey = createOpenRouterAnalyzer({ readKey: async () => '' });
  assert.equal((await withoutKey(profile)).modelIssue, 'missing_key');

  const withInvalidOutput = createOpenRouterAnalyzer({
    readKey: async () => 'test-only-key',
    fetchImpl: async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }),
  });
  const result = await withInvalidOutput(profile);
  assert.equal(result.source, 'mock');
  assert.equal(result.modelIssue, 'invalid_output');
  assert.deepEqual(result.directions, generateMockAnalysis(profile).directions);
});
