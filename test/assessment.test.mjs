import assert from 'node:assert/strict';
import test from 'node:test';
import { AssessmentInputError, questionnaire, sampleSubmission, scoreAssessment } from '../lib/assessment.mjs';
import { generateMockAnalysis } from '../lib/mock-analysis.mjs';

function allAnswers(value) {
  return Object.fromEntries(questionnaire.questions.map(({ id }) => [id, value]));
}

test('scores two activities per interest and suggests one trial for each close leader', () => {
  const profile = scoreAssessment(sampleSubmission);
  assert.equal(profile.interests.length, 6);
  assert.deepEqual(profile.leaders.map(({ code, score }) => [code, score]), [['I', 5], ['A', 4]]);
  assert.deepEqual(profile.evidence.map(({ id, value }) => [id, value]), [
    ['patterns', 5], ['illustrate', 4], ['experiment', 5], ['story', 4],
  ]);
  assert.deepEqual(generateMockAnalysis(profile).directions.map(({ name, trial }) => [name, trial?.title]), [
    ['Аналитика данных', 'Проверьте одну гипотезу на данных'],
    ['Коммуникационный дизайн', 'Объясните идею одной карточкой'],
  ]);
});

test('different answers change the profile and proposed task', () => {
  const profile = scoreAssessment({
    ...sampleSubmission, goal: 'grow', answers: { ...allAnswers(2), explain: 5, support: 5 },
  });
  assert.equal(profile.leaders[0].code, 'S');
  assert.equal(generateMockAnalysis(profile).step.title, 'Проведите маленькое занятие');
  assert.match(generateMockAnalysis(profile).step.next, /на текущей работе/);
});

test('close or low ratings produce an exploration prompt without a forced career', () => {
  const high = scoreAssessment({ ...sampleSubmission, answers: allAnswers(5) });
  assert.equal(high.mode, 'broad');
  assert.deepEqual(generateMockAnalysis(high).directions, []);
  const low = scoreAssessment({ ...sampleSubmission, answers: allAnswers(3) });
  assert.equal(low.mode, 'low');
  assert.deepEqual(low.evidence, []);
  assert.deepEqual(generateMockAnalysis(low).directions, []);
});

test('one positive answer among neutral ratings does not suggest multiple strong interests', () => {
  const profile = scoreAssessment({ ...sampleSubmission, answers: { ...allAnswers(3), patterns: 4 } });
  assert.equal(profile.mode, 'low');
  assert.deepEqual(profile.leaders, []);
  assert.deepEqual(generateMockAnalysis(profile).directions, []);
});

test('only equal, high, unrevised answers can guide the follow-up after the reading adjustment', () => {
  const timing = (activeIntervalMs, revisions = 0) => ({ firstAnswerAfterMs: 65_000, activeIntervalMs, revisions });
  const focus = (timings) => scoreAssessment({ ...sampleSubmission, timings }).timingFocusId;
  const pair = { patterns: timing(15_000), experiment: timing(5000) };
  assert.equal(focus(pair), 'patterns');
  assert.equal(focus({ ...pair, patterns: timing(14_999) }), null);
  assert.equal(focus({ ...pair, experiment: timing(5000, 1) }), null);
  assert.equal(focus({ ...pair, patterns: timing(60_001) }), null);
  assert.equal(focus({ patterns: timing(25_000), story: timing(5000) }), null);
  assert.equal(focus({ ...pair, illustrate: timing(5000), story: timing(33_000) }), 'story');
  const broad = scoreAssessment({ ...sampleSubmission, answers: allAnswers(5), timings: pair });
  assert.equal(broad.timingFocusId, null);
});

test('uses the top two close interests when the second rank is distinct', () => {
  const answers = {
    ...allAnswers(2), patterns: 5, experiment: 5, illustrate: 5, story: 4, explain: 4, support: 4,
  };
  const ranked = scoreAssessment({ ...sampleSubmission, answers });
  assert.equal(ranked.mode, 'focused');
  assert.deepEqual(ranked.leaders.map(({ code }) => code), ['I', 'A']);

  const tied = scoreAssessment({ ...sampleSubmission, answers: { ...answers, support: 5 } });
  assert.equal(tied.mode, 'broad');
  assert.deepEqual(generateMockAnalysis(tied).directions, []);
});

test('subtracts the reading estimate from the active interval and ignores invalid timings', () => {
  const profile = scoreAssessment({
    ...sampleSubmission,
    timings: {
      make: { firstAnswerAfterMs: 5000, activeIntervalMs: 5000, revisions: 1, estimatedDecisionMs: 99_999 },
      explain: { firstAnswerAfterMs: 7000, activeIntervalMs: 900 },
      patterns: { firstAnswerAfterMs: 15_000, activeIntervalMs: 16_000 },
      unknown: { firstAnswerAfterMs: 7000, activeIntervalMs: 2000 },
    },
  });
  assert.deepEqual(profile.timings, {
    make: { firstAnswerAfterMs: 5000, elapsedIntervalMs: 5000, activeIntervalMs: 5000, revisions: 1, estimatedReadingMs: 1800, estimatedDecisionMs: 3200 },
    explain: { firstAnswerAfterMs: 7000, elapsedIntervalMs: 900, activeIntervalMs: 900, revisions: 0, estimatedReadingMs: 1500, estimatedDecisionMs: 0 },
  });
  assert.deepEqual(profile.interests, scoreAssessment(sampleSubmission).interests);
});

test('drops intervals over a minute before subtracting reading or excluding hidden time', () => {
  const profile = scoreAssessment({
    ...sampleSubmission,
    timings: {
      make: { firstAnswerAfterMs: 60_000, elapsedIntervalMs: 60_000, activeIntervalMs: 60_000 },
      explain: { firstAnswerAfterMs: 120_001, elapsedIntervalMs: 60_001, activeIntervalMs: 60_001 },
      patterns: { firstAnswerAfterMs: 192_001, elapsedIntervalMs: 72_000, activeIntervalMs: 4000 },
      illustrate: { firstAnswerAfterMs: 197_001, elapsedIntervalMs: 5000, activeIntervalMs: 4700 },
      organize: { firstAnswerAfterMs: 258_001, activeIntervalMs: 61_000 },
    },
  });
  assert.deepEqual(Object.keys(profile.timings), ['make', 'illustrate']);
  assert.equal(profile.timings.make.estimatedDecisionMs, 58_200);
  assert.equal(profile.timings.illustrate.estimatedDecisionMs, 3500);
  assert.deepEqual(profile.interests, scoreAssessment(sampleSubmission).interests);
});

test('rejects stale format, unknown goals, missing and out-of-range answers', () => {
  const { make, ...partial } = sampleSubmission.answers;
  for (const payload of [
    { ...sampleSubmission, version: 'career-interests-1' },
    { ...sampleSubmission, goal: 'unknown' },
    { ...sampleSubmission, answers: partial },
    { ...sampleSubmission, answers: { ...partial, unfamiliar: make } },
    { ...sampleSubmission, answers: { ...partial, make: 0 } },
    { ...sampleSubmission, answers: { ...partial, make: '4' } },
  ]) {
    assert.throws(() => scoreAssessment(payload), AssessmentInputError);
  }
});
