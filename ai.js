const TIMEOUT = parseInt(process.env.AI_TIMEOUT_MS || '20000', 10);
const HEDGE = parseInt(process.env.AI_HEDGE_MS || '4000', 10);
const MAXTOK = parseInt(process.env.AI_MAX_TOKENS || '2048', 10);

function modelList() {
  const list = [process.env.AI_MODEL || 'gemini-flash-lite-latest', ...(process.env.AI_FALLBACK || '').split(',')]
    .map((s) => s.trim()).filter(Boolean);
  return [...new Set(list)];
}

const thinkingFor = (model) => (/gemini-3/.test(model) ? { thinkingLevel: 'minimal' } : { thinkingBudget: 0 });

async function request(model, system, contents, withThinking, signal) {
  const generationConfig = { maxOutputTokens: MAXTOK, temperature: 0.8 };
  if (withThinking && /gemini/.test(model)) generationConfig.thinkingConfig = thinkingFor(model);
  return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.AI_API_KEY },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig }),
    signal,
  });
}

async function callModel(model, system, messages, parent) {
  const ctrl = new AbortController();
  let timedOut = false;
  const onAbort = () => ctrl.abort();
  parent.addEventListener('abort', onAbort);
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, TIMEOUT);
  try {
    const contents = [];
    for (const m of messages) {
      const last = contents[contents.length - 1];
      if (last && last.role === m.role) last.parts[0].text += '\n' + m.content;
      else contents.push({ role: m.role, parts: [{ text: m.content }] });
    }
    while (contents.length && contents[0].role !== 'user') contents.shift();

    let res = await request(model, system, contents, true, ctrl.signal);
    if (res.status === 400) res = await request(model, system, contents, false, ctrl.signal);
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${body.slice(0, 160).replace(/\s+/g, ' ')}`);
    }
    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
    if (!text) throw new Error('пустой ответ (' + (data.candidates?.[0]?.finishReason || data.promptFeedback?.blockReason || '?') + ')');
    return text;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(timedOut ? `таймаут ${TIMEOUT} мс` : 'отменено');
    throw e;
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', onAbort);
  }
}

// эстафета: следующая модель стартует через HEDGE мс или сразу после ошибки; побеждает первая успешная
function ask(system, messages) {
  const models = modelList();
  const cancel = new AbortController();
  return new Promise((resolve, reject) => {
    let next = 0, failed = 0, done = false, lastErr;
    const timers = [];
    const launchNext = () => {
      if (done || next >= models.length) return;
      const model = models[next++];
      if (next < models.length) timers.push(setTimeout(launchNext, HEDGE));
      callModel(model, system, messages, cancel.signal)
        .then((text) => {
          if (done) return;
          done = true; cancel.abort(); timers.forEach(clearTimeout);
          console.log(`[ai] ответ от ${model}`);
          resolve(text);
        })
        .catch((e) => {
          if (done) return;
          lastErr = e; failed++;
          console.error(`[ai] ${model}: ${e.message}`);
          if (failed >= models.length) { done = true; timers.forEach(clearTimeout); reject(lastErr); }
          else launchNext();
        });
    };
    launchNext();
  });
}

module.exports = { ask };
