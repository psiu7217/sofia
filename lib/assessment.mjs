export const ASSESSMENT_VERSION = 'career-interests-2';

const MIN_LEADING_SCORE = 3.5;
const MAX_LEADING_GAP = 1;
const READING_WORDS_PER_MINUTE = 200;
const MAX_SESSION_ELAPSED_MS = 24 * 60 * 60 * 1000;
const MAX_ANSWER_INTERVAL_MS = 60_000;
const MIN_DECISION_GAP_MS = 10_000;

export const INTERESTS = [
  ['R', 'Практика'],
  ['I', 'Исследование'],
  ['A', 'Творчество'],
  ['S', 'Работа с людьми'],
  ['E', 'Инициатива'],
  ['C', 'Порядок'],
];

export const GOALS = [
  ['explore', 'Пока просто присматриваюсь'],
  ['choose', 'Хочу выбрать профессию'],
  ['change', 'Хочу сменить сферу'],
  ['grow', 'Хочу развиваться на текущей работе'],
];

const SCALE = [
  [1, 'Совсем неинтересно'],
  [2, 'Скорее неинтересно'],
  [3, 'Нейтрально'],
  [4, 'Скорее интересно'],
  [5, 'Очень интересно'],
];

// Original activity prompts based on Holland's six RIASEC interest scales.
const questions = [
  ['make', 'R', 'Собрать изделие из деталей по схеме.'],
  ['explain', 'S', 'Объяснить новичку, как выполнить задачу.'],
  ['patterns', 'I', 'Найти закономерность в таблице с результатами наблюдений.'],
  ['illustrate', 'A', 'Нарисовать иллюстрацию для плаката.'],
  ['organize', 'C', 'Разложить документы по заданным категориям.'],
  ['lead', 'E', 'Руководить работой небольшой команды над проектом.'],
  ['plants', 'R', 'Ухаживать за растениями в питомнике.'],
  ['experiment', 'I', 'Поставить небольшой опыт, чтобы проверить своё предположение.'],
  ['support', 'S', 'Поговорить с человеком, которому нужна поддержка.'],
  ['story', 'A', 'Написать короткий рассказ на заданную тему.'],
  ['pitch', 'E', 'Убедить партнёра поддержать новое предложение.'],
  ['reconcile', 'C', 'Сверить список заказов с чеками.'],
];

export const OFFER = {
  id: 'full',
  amount: 4900,
  currency: 'RUB',
  interval: 'месяц',
};

export const questionnaire = {
  version: ASSESSMENT_VERSION,
  questions: questions.map(([id, , text]) => ({ id, text })),
  scale: SCALE.map(([value, label]) => ({ value, label })),
  goals: GOALS.map(([id, label]) => ({ id, label })),
  offer: OFFER,
};

export class AssessmentInputError extends Error {}

function normalizeTiming(text, timing) {
  if (!timing || typeof timing !== 'object' || Array.isArray(timing)) return undefined;
  const { firstAnswerAfterMs, activeIntervalMs, elapsedIntervalMs = activeIntervalMs, revisions = 0 } = timing;
  if (!Number.isSafeInteger(firstAnswerAfterMs) || firstAnswerAfterMs < 0 || firstAnswerAfterMs > MAX_SESSION_ELAPSED_MS ||
      !Number.isSafeInteger(elapsedIntervalMs) || elapsedIntervalMs < 0 || elapsedIntervalMs > Math.min(firstAnswerAfterMs, MAX_ANSWER_INTERVAL_MS) ||
      !Number.isSafeInteger(activeIntervalMs) || activeIntervalMs < 0 || activeIntervalMs > elapsedIntervalMs ||
      !Number.isSafeInteger(revisions) || revisions < 0) return undefined;

  const wordCount = text.split(/\s+/u).length;
  const estimatedReadingMs = Math.max(1000, Math.round(wordCount * 60_000 / READING_WORDS_PER_MINUTE));
  return {
    firstAnswerAfterMs, elapsedIntervalMs, activeIntervalMs, revisions, estimatedReadingMs,
    estimatedDecisionMs: Math.max(0, activeIntervalMs - estimatedReadingMs),
  };
}

// A timing hint can only break a tie between equally rated, unrevised activities.
function selectTimingFocus(evidence, timings) {
  const candidates = evidence.filter(({ id }) => timings[id]?.revisions === 0);
  let focusId = null;
  let largestGap = 0;
  for (const activity of candidates) {
    for (const other of candidates) {
      if (activity.value !== other.value) continue;
      const gap = timings[activity.id].estimatedDecisionMs - timings[other.id].estimatedDecisionMs;
      if (gap >= MIN_DECISION_GAP_MS && gap > largestGap) {
        focusId = activity.id;
        largestGap = gap;
      }
    }
  }
  return focusId;
}

export function scoreAssessment(input) {
  if (input?.version !== ASSESSMENT_VERSION) {
    throw new AssessmentInputError('Версия опроса изменилась. Обновите страницу.');
  }

  const { answers, goal = 'explore' } = input;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers) ||
      Object.keys(answers).length !== questions.length ||
      !questions.every(([id]) => Object.hasOwn(answers, id) &&
        Number.isInteger(answers[id]) && answers[id] >= 1 && answers[id] <= 5)) {
    throw new AssessmentInputError('Оцените все 12 задач числами от 1 до 5.');
  }
  if (!GOALS.some(([id]) => id === goal)) {
    throw new AssessmentInputError('Выберите один из вариантов цели.');
  }

  const responses = questions.map(([id, code, text]) => ({ id, code, text, value: answers[id] }));
  const timings = {};
  const ratingCounts = Array(5).fill(0);
  for (const { id, text, value } of responses) {
    ratingCounts[value - 1] += 1;
    const timing = normalizeTiming(text, input.timings?.[id]);
    if (timing) timings[id] = timing;
  }
  const interests = INTERESTS.map(([code, label]) => {
    const items = responses.filter((response) => response.code === code);
    const score = items.reduce((total, response) => total + response.value, 0) / items.length;
    return { code, label, score };
  }).sort((a, b) => b.score - a.score);

  const highest = interests[0].score;
  const lowest = interests.at(-1).score;
  const nearTop = interests.filter(({ score }) => score >= MIN_LEADING_SCORE && highest - score <= MAX_LEADING_GAP);
  const [, second, third] = nearTop;
  let mode = 'focused';
  let leaders = nearTop.slice(0, 2);
  if (highest < MIN_LEADING_SCORE || (highest - lowest < 1 && nearTop.length === 1)) {
    mode = 'low';
    leaders = [];
  } else if (highest - lowest < 1 || (third && second.score === third.score)) {
    mode = 'broad';
    leaders = nearTop;
  }
  const leadingCodes = new Set(leaders.map(({ code }) => code));
  const evidence = responses.filter(({ code, value }) => leadingCodes.has(code) && value >= 4).slice(0, 4);

  return {
    version: ASSESSMENT_VERSION,
    goal,
    goalLabel: GOALS.find(([id]) => id === goal)[1],
    responses,
    timings,
    timingFocusId: mode === 'focused' ? selectTimingFocus(evidence, timings) : null,
    interests,
    ratingCounts,
    leaders,
    evidence,
    mode,
  };
}

export const sampleSubmission = {
  version: ASSESSMENT_VERSION,
  goal: 'change',
  answers: {
    make: 2, explain: 3, patterns: 5, illustrate: 4, organize: 2, lead: 2,
    plants: 1, experiment: 5, support: 3, story: 4, pitch: 3, reconcile: 3,
  },
};
