import { reportTopics } from './report-topics.js';

const app = document.querySelector('#app');
const landing = document.querySelector('#landing');
const navigation = document.querySelector('.top-links');
const headerStart = document.querySelector('.header-start');
const exitLink = document.querySelector('.exit-link');
const sofiaFlow = location.pathname === '/test';
const sessionKey = 'career-interests.demo.v1';
const questionsPerStep = 4;
const scoreFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const textEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const reportTopicsById = new Map(reportTopics.map((topic) => [topic.id, topic]));

let state = readSession();
let assessment;
let assessmentRequest;
let answerIntervalStartedAt = 0;
let answerVisibleSince = null;
let answerVisibleMs = 0;

function newSession(version = null) {
  return { version, step: 0, answers: {}, timings: {}, testStartedAt: null, goal: 'explore', result: null, receipt: null };
}

function readSession() {
  const empty = newSession();
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey));
    if (!saved?.answers || typeof saved.answers !== 'object' || Array.isArray(saved.answers)) return empty;
    const timings = saved.timings && typeof saved.timings === 'object' && !Array.isArray(saved.timings) ? saved.timings : {};
    return { ...empty, ...saved, timings };
  } catch {
    return empty;
  }
}

function saveSession() {
  try {
    sessionStorage.setItem(sessionKey, JSON.stringify(state));
  } catch {
    // The test also works in a tab without browser storage.
  }
}

function escapeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => textEntities[char]);
}

function formatPrice(offer) {
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency', currency: offer.currency, maximumFractionDigits: 0,
  }).format(offer.amount);
}

function route() {
  const hash = location.hash.slice(1);
  if (hash.startsWith('subscription/')) return 'subscription';
  if (!sofiaFlow || hash === 'result' || hash === 'subscription') return hash;
  return 'test';
}

function go(to) {
  if (sofiaFlow && to === 'home') {
    location.assign('/');
    return;
  }
  if (route() === to) renderRoute();
  else location.hash = to;
}

function showError(element, message = '') {
  element.textContent = message;
  element.hidden = !message;
}

function focusPage() {
  window.scrollTo({ top: 0, behavior: 'instant' });
  app.querySelector('h1')?.focus({ preventScroll: true });
}

async function api(path, body) {
  const options = { signal: AbortSignal.timeout(path === '/api/analysis' ? 42_000 : 8000) };
  if (body !== undefined) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('Сервер не ответил. Попробуйте ещё раз.');
  }
  if (response.status === 429) {
    throw new Error('Слишком много запросов к демо. Подождите минуту и попробуйте ещё раз.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(data?.error ?? 'Не удалось обработать запрос. Попробуйте ещё раз.');
  }
  return data;
}

async function withBusy(button, errorElement, busyLabel, action) {
  if (button.disabled) return;
  const originalLabel = button.textContent;
  showError(errorElement);
  button.disabled = true;
  button.textContent = busyLabel;
  try {
    await action();
  } catch (error) {
    showError(errorElement, error.message);
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
}

function renderRoute() {
  let current = route();
  if (['result', 'subscription'].includes(current) && !state.result) {
    history.replaceState(null, '', '#test');
    current = 'test';
  }
  const inApp = ['test', 'result', 'subscription'].includes(current);
  if (landing) {
    landing.hidden = inApp;
    navigation.hidden = inApp;
    headerStart.hidden = inApp;
    exitLink.hidden = !inApp;
  }
  app.hidden = !inApp;

  if (current === 'test') {
    renderTest();
  } else if (current === 'result') {
    renderResult();
  } else if (current === 'subscription') {
    renderSubscription();
  } else if (current === 'method' || current === 'example') {
    document.getElementById(current).scrollIntoView();
  } else {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

function showTestStart() {
  app.innerHTML = `
    <section class="view-narrow panel loading" aria-busy="true">
      <h1 class="page-title" tabindex="-1">Загружаем вопросы</h1>
    </section>`;
  focusPage();
  if (assessmentRequest) return;
  assessmentRequest = api('/api/assessment')
    .then((data) => {
      assessment = data;
      if (state.version !== data.version) {
        state = newSession(data.version);
        saveSession();
      }
      if (route() === 'test') renderTest();
    })
    .catch((error) => {
      if (route() !== 'test') return;
      app.innerHTML = `
        <section class="view-narrow panel">
          <h1 class="page-title" tabindex="-1">Опрос пока недоступен</h1>
          <p class="lead" role="alert">${escapeText(error.message)}</p>
          <div class="actions"><button class="button button-outline" type="button" data-action="retry-test">Загрузить ещё раз</button></div>
        </section>`;
      focusPage();
    })
    .finally(() => { assessmentRequest = null; });
}

function stepQuestions() {
  const start = state.step * questionsPerStep;
  return assessment.questions.slice(start, start + questionsPerStep);
}

function answeredCount() {
  return assessment.questions.filter(({ id }) => Number.isInteger(state.answers[id])).length;
}

function beginAnswerInterval(now = performance.now()) {
  answerIntervalStartedAt = now;
  answerVisibleMs = 0;
  answerVisibleSince = document.visibilityState === 'visible' ? now : null;
}

function recordAnswerTiming(form, id) {
  const now = performance.now();
  const firstAnswerAfterMs = Math.max(0, Math.round(performance.timeOrigin + now - state.testStartedAt));
  const elapsedIntervalMs = Math.min(firstAnswerAfterMs, Math.round(now - answerIntervalStartedAt));
  const visibleMs = answerVisibleMs + (answerVisibleSince === null ? 0 : now - answerVisibleSince);
  const activeIntervalMs = Math.min(elapsedIntervalMs, Math.max(0, Math.round(visibleMs)));
  const previous = state.timings[id];
  const revisions = (previous?.revisions ?? 0) + Number(Number.isInteger(state.answers[id]));
  state.timings[id] = previous
    ? { ...previous, revisions }
    : { firstAnswerAfterMs, elapsedIntervalMs, activeIntervalMs, revisions };
  form.elements.namedItem('timings').value = JSON.stringify(state.timings);
  beginAnswerInterval(now);
}

document.addEventListener('visibilitychange', () => {
  const now = performance.now();
  if (answerVisibleSince !== null) answerVisibleMs += now - answerVisibleSince;
  const formIsVisible = document.visibilityState === 'visible' && !app.hidden && app.querySelector('#assessment-form');
  answerVisibleSince = formIsVisible ? now : null;
});

function renderTest() {
  if (!assessment) {
    showTestStart();
    return;
  }
  const stepCount = Math.ceil(assessment.questions.length / questionsPerStep);
  state.step = Math.max(0, Math.min(stepCount - 1, Number.isInteger(state.step) ? state.step : 0));
  const isLast = state.step === stepCount - 1;
  const total = assessment.questions.length;
  if (!Number.isFinite(state.testStartedAt)) {
    state.testStartedAt = sofiaFlow ? performance.timeOrigin : Date.now();
    saveSession();
  }
  app.innerHTML = `
    <section class="view-narrow" aria-labelledby="test-title">
      <div class="test-head">
        <p class="eyebrow">${sofiaFlow ? 'Короткий опрос для взрослых' : 'Тест рабочих интересов'}</p>
        <h1 class="page-title" id="test-title" tabindex="-1">Чем вам интересно заниматься?</h1>
        <p class="lead">Представьте себя за каждой задачей. Насколько вам было бы интересно ею заниматься?</p>
      </div>
      <div class="test-progress-label">
        <span>Шаг ${state.step + 1} из ${stepCount}</span>
        <span id="answered" aria-live="polite">Отвечено ${answeredCount()} из ${total}</span>
      </div>
      <progress class="test-progress" value="${answeredCount()}" max="${total}" aria-label="Прогресс опроса"></progress>
      <form id="assessment-form" novalidate>
        <input type="hidden" name="timings" value="${escapeText(JSON.stringify(state.timings))}">
        <div class="test-scale"><span>1 — совсем неинтересно</span><span>5 — очень интересно</span></div>
        <div class="test-list">${stepQuestions().map(questionMarkup).join('')}</div>
        ${isLast ? `${goalMarkup()}
          <p class="supporting-text">При AI-анализе ответы и интервалы выбора передаются в OpenRouter для подготовки отчёта.</p>` : ''}
        <p id="form-error" class="inline-error" role="alert" hidden></p>
        <div class="actions">
          <button class="button button-outline" type="button" data-action="back-test">Назад</button>
          <button class="button button-primary" type="submit">${isLast ? 'Получить результат' : 'Продолжить'}</button>
        </div>
      </form>
    </section>`;
  beginAnswerInterval();
  focusPage();
}

function questionMarkup({ id, text }) {
  const key = escapeText(id);
  const options = assessment.scale.map(({ value, label }) => `
    <label title="${escapeText(label)}">
      <input type="radio" name="${key}" value="${value}" aria-label="${value} — ${escapeText(label)}" ${state.answers[id] === value ? 'checked' : ''}>
      <span aria-hidden="true">${value}</span>
    </label>`).join('');
  return `
    <div class="question" data-question="${key}" role="radiogroup" aria-labelledby="task-${key}">
      <span class="question-text" id="task-${key}">${escapeText(text)}</span>
      <div class="choice-grid">${options}</div>
    </div>`;
}

function goalMarkup() {
  const options = assessment.goals.map(({ id, label }) => `
    <option value="${escapeText(id)}" ${state.goal === id ? 'selected' : ''}>${escapeText(label)}</option>`).join('');
  return `
    <div class="goal-row">
      <label for="goal">Какая у вас карьерная цель сейчас?</label>
      <select id="goal" name="goal">${options}</select>
    </div>`;
}

function resultCharts(analysis, example) {
  const interests = analysis.interests.map(({ label, score }) => `
    <li class="score-line">
      <div class="score-label"><b>${escapeText(label)}</b><span>${scoreFormat.format(score)} из 5</span></div>
      <progress value="${Number(score)}" max="5" aria-hidden="true"></progress>
    </li>`).join('');

  const savedRatings = example ? analysis.evidence.map(({ value }) => value) : Object.values(state.answers);
  const counts = analysis.ratingCounts ?? [1, 2, 3, 4, 5].map((rating) => (
    savedRatings.filter((value) => value === rating).length
  ));
  const highestCount = Math.max(1, ...counts);
  const ratings = counts.map((count, index) => `
    <li class="rating-column" aria-label="Оценка ${index + 1}, ответов ${Number(count)}">
      <strong aria-hidden="true">${Number(count)}</strong>
      <progress value="${Number(count)}" max="${highestCount}" aria-hidden="true"></progress>
      <span aria-hidden="true">${index + 1}</span>
    </li>`).join('');

  return `
    <div class="result-grid">
      <section class="panel" aria-labelledby="interests-title">
        <h2 id="interests-title">Карта интересов</h2>
        <p class="chart-description">${escapeText(analysis.chartNotes?.interests ?? 'Средняя оценка заданий по каждому типу интересов.')}</p>
        <ul class="score-list" role="list">${interests}</ul>
      </section>
      <section class="panel" aria-labelledby="ratings-title">
        <h2 id="ratings-title">Как вы оценили задания</h2>
        <p class="chart-description">${escapeText(analysis.chartNotes?.ratings ?? 'Высота столбца показывает количество ответов.')}</p>
        <ul class="rating-chart" role="list">${ratings}</ul>
        <p class="rating-scale"><span>Низкий интерес</span><span>Высокий интерес</span></p>
      </section>
    </div>`;
}

function reportTopicMarkup({ id, title, description }, prefix) {
  return `
    <li>
      <a class="report-topic" href="${prefix}${escapeText(id)}">
        <strong>${escapeText(title)}</strong>
        <span>${escapeText(description)}</span>
      </a>
    </li>`;
}

function renderResult() {
  const { analysis, example, source, modelIssue } = state.result;
  const resultLabel = example ? 'Пример на вымышленных ответах' : source === 'openrouter' ? 'Ваш карьерный ориентир · AI-разбор' : 'Ваш карьерный ориентир · демо';
  const trials = analysis.directions.filter(({ trial }) => trial);
  const directions = analysis.directions.map(({ name }) => name).join(', ');
  const practice = trials.length
    ? trials.map(({ name, trial }) => `<li><strong>${escapeText(name)}</strong><p>${escapeText(trial.text)}</p></li>`).join('')
    : `<li><strong>${escapeText(analysis.step.title)}</strong><p>${escapeText(analysis.step.text)}</p></li>`;
  const personalTopics = analysis.personalTopics ?? [];

  app.innerHTML = `
    <section class="view-medium" aria-labelledby="result-title">
      <div class="result-head">
        <p class="eyebrow">${resultLabel}</p>
        <h1 class="page-title" id="result-title" tabindex="-1">${escapeText(analysis.title)}</h1>
        <p class="lead">${escapeText(analysis.summary)}</p>
        ${modelIssue && modelIssue !== 'missing_key' ? '<p class="supporting-text">Показан резервный разбор по вашим ответам.</p>' : ''}
        <p class="result-goal">${escapeText(analysis.goalLabel)}</p>
        <div class="result-practice">
          <h2>Что попробовать на этой неделе</h2>
          ${!trials.length && directions ? `<p>${escapeText(directions)}</p>` : ''}
          <ul class="result-practice-list" role="list">${practice}</ul>
          <p class="result-practice-next">${escapeText(analysis.step.next)}</p>
        </div>
      </div>
      ${resultCharts(analysis, example)}
      <section class="panel report-offer" aria-labelledby="full-report-title">
        <div class="report-offer-head">
          <div>
            <h2 id="full-report-title">Что можно узнать в полном отчёте</h2>
            <p>Все разделы и разбор с профориентологом доступны по подписке.</p>
          </div>
          <a class="button button-primary" href="#subscription">Посмотреть подписку</a>
        </div>
        ${personalTopics.length ? `
          <div class="personal-offer">
            <h3>По вашему результату</h3>
            <ul class="personal-topics" role="list">
              ${personalTopics.map((topic) => reportTopicMarkup(topic, '#subscription/personal/')).join('')}
            </ul>
          </div>` : ''}
        <ul class="report-topics" role="list">
          ${reportTopics.map((topic) => reportTopicMarkup(topic, '#subscription/')).join('')}
        </ul>
      </section>
      <p class="supporting-text">Короткий опрос оценивает интерес к задачам. Направления в отчёте — гипотезы для самостоятельной проверки.</p>
      <div class="result-actions">
        ${example ? '<a class="text-link" href="#test">Пройти свой тест</a>' : `
          <button class="text-link" type="button" data-action="edit-answers">Изменить ответы</button>
          <button class="text-link" type="button" data-action="restart">Начать заново</button>`}
      </div>
    </section>`;
  focusPage();
}

function renderSubscription() {
  const { offer, analysis } = state.result;
  const receipt = state.receipt;
  const [, segment, personalId] = location.hash.slice(1).split('/');
  const personal = segment === 'personal';
  const catalogTopic = reportTopicsById.get(personal ? personalId : segment);
  const preferredTopic = personal && catalogTopic && analysis.personalTopics?.find(({ id }) => id === personalId);
  const topic = preferredTopic || catalogTopic;
  app.innerHTML = `
    <section class="view-narrow" aria-labelledby="subscription-title">
      <p class="eyebrow">Демонстрационная подписка</p>
      <h1 class="page-title" id="subscription-title" tabindex="-1">Полная профориентация</h1>
      ${topic ? `
        <div class="panel checkout-topic">
          <p class="eyebrow">Раздел полного отчёта</p>
          <h2>${escapeText(topic.title)}</h2>
          <p class="lead">${escapeText(topic.description)}</p>
          ${preferredTopic ? `<p class="checkout-section">Из раздела «${escapeText(catalogTopic.title)}»</p>` : ''}
        </div>` : `
        <p class="lead">Продолжите с подробной диагностикой и обсудите свой карьерный выбор со специалистом.</p>`}
      <div class="panel checkout-card">
        <h2>Что входит</h2>
        <ul class="checkout-list">
          <li>Расширенная анкета и персональный отчёт</li>
          <li>Разбор выводов с профориентологом</li>
          <li>План действий по выбранному направлению</li>
        </ul>
        <p class="checkout-price"><strong>${escapeText(formatPrice(offer))}</strong><span>в ${escapeText(offer.interval)}</span></p>
        <p class="checkout-meta">Пример цены в прототипе</p>
      </div>
      ${receipt ? `
        <div class="panel success-card" role="status">
          <strong tabindex="-1" id="payment-status">Демо-оплата завершена</strong>
          <p>Списано 0 ₽. Номер примера ${escapeText(receipt.reference.slice(0, 8).toUpperCase())}.</p>
        </div>` : ''}
      <p id="checkout-error" class="inline-error" role="alert" hidden></p>
      <div class="actions">
        <a class="button button-outline" href="#result">К результату</a>
        ${receipt ? '' : '<button type="button" class="button button-primary" data-action="checkout">Проверить демо-оплату</button>'}
      </div>
    </section>`;
  if (receipt) {
    const status = document.querySelector('#payment-status');
    status.focus({ preventScroll: true });
    status.closest('.success-card').scrollIntoView({ block: 'center', behavior: 'instant' });
  } else {
    focusPage();
  }
}

document.addEventListener('change', (event) => {
  const field = event.target;
  if (field.form?.id !== 'assessment-form') return;
  if (state.result) {
    state.result = null;
    state.receipt = null;
  }
  if (field.name === 'goal') {
    state.goal = field.value;
  } else if (field.type === 'radio') {
    recordAnswerTiming(field.form, field.name);
    state.answers[field.name] = Number(field.value);
    const question = field.closest('.question');
    question.classList.remove('invalid');
    question.removeAttribute('aria-invalid');
    document.querySelector('.test-progress').value = answeredCount();
    document.querySelector('#answered').textContent = `Отвечено ${answeredCount()} из ${assessment.questions.length}`;
    if (stepQuestions().every(({ id }) => Number.isInteger(state.answers[id]))) {
      showError(document.querySelector('#form-error'));
    }
  }
  saveSession();
});

document.addEventListener('submit', (event) => {
  const form = event.target;
  if (form.id !== 'assessment-form') return;
  event.preventDefault();
  const errorElement = form.querySelector('#form-error');
  const missing = stepQuestions().filter(({ id }) => !Number.isInteger(state.answers[id]));
  if (missing.length) {
    for (const { id } of missing) {
      const question = form.querySelector(`[data-question="${CSS.escape(id)}"]`);
      question.classList.add('invalid');
      question.setAttribute('aria-invalid', 'true');
    }
    showError(errorElement, 'Оцените все задачи на этом шаге.');
    form.querySelector(`input[name="${CSS.escape(missing[0].id)}"]`).focus();
    return;
  }

  const stepCount = Math.ceil(assessment.questions.length / questionsPerStep);
  if (state.step < stepCount - 1) {
    state.step += 1;
    saveSession();
    renderTest();
    return;
  }

  // Changing any answer or the goal clears this report. A retry of a fallback is intentional.
  if (state.result?.source === 'openrouter' && !state.result.example) {
    go('result');
    return;
  }

  const timings = JSON.parse(form.elements.namedItem('timings').value);
  const values = { version: assessment.version, answers: state.answers, goal: state.goal, timings };
  void withBusy(form.querySelector('[type="submit"]'), errorElement, 'Готовим результат…', async () => {
    const fields = [...form.querySelectorAll('input, select, [data-action="back-test"]')];
    fields.forEach((field) => { field.disabled = true; });
    try {
      const result = await api('/api/analysis', values);
      if (route() !== 'test' || !form.isConnected) return;
      state.result = result;
      state.receipt = null;
      saveSession();
      go('result');
    } finally {
      fields.forEach((field) => { field.disabled = false; });
    }
  });
});

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  switch (button.dataset.action) {
    case 'retry-test':
      renderTest();
      break;
    case 'back-test':
      if (state.step === 0) {
        go('home');
      } else {
        state.step -= 1;
        saveSession();
        renderTest();
      }
      break;
    case 'edit-answers':
      state.step = 0;
      saveSession();
      go('test');
      break;
    case 'restart':
      state = newSession(state.version);
      state.testStartedAt = Date.now();
      saveSession();
      go('test');
      break;
    case 'open-example':
      void withBusy(button, document.querySelector('#example-error'), 'Загружаем…', async () => {
        const result = await api('/api/example');
        if (landing.hidden) return;
        state.result = result;
        state.receipt = null;
        saveSession();
        go('result');
      });
      break;
    case 'checkout':
      void withBusy(button, document.querySelector('#checkout-error'), 'Проверяем оплату…', async () => {
        const receipt = await api('/api/demo-checkout', { plan: state.result.offer.id });
        if (route() !== 'subscription' || !button.isConnected) return;
        state.receipt = receipt;
        saveSession();
        renderSubscription();
      });
      break;
  }
});

window.addEventListener('hashchange', renderRoute);
renderRoute();
