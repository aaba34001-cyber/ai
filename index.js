require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');
const db = require('./database');
const { ask } = require('./ai');

const { BOT_TOKEN, ADMIN_ID } = process.env;
if (!BOT_TOKEN) { console.error('❌ В .env нет BOT_TOKEN'); process.exit(1); }
if (!process.env.AI_API_KEY) { console.error('❌ В .env нет AI_API_KEY'); process.exit(1); }

const HISTORY = parseInt(process.env.HISTORY_LIMIT || '10', 10);
const bot = new Telegraf(BOT_TOKEN, { handlerTimeout: 180000 });

const isAdmin = (ctx) => !!ADMIN_ID && String(ctx.from?.id) === String(ADMIN_ID).trim();
const isGroup = (ctx) => ['group', 'supergroup'].includes(ctx.chat?.type);
const bg = (p) => p.catch((e) => console.error(new Date().toISOString(), 'ошибка:', e.message));
const nameOf = (u) => u.first_name || u.username || 'Аноним';

// ---------- стили ----------
const PERSONAS = {
  normal: { title: '🙂 Обычный', prompt: '' },
  funny: { title: '😂 Шутник', prompt: 'Стиль: шутливый, с юмором и эмодзи.' },
  rude: { title: '😈 Дерзкий', prompt: 'Стиль: дерзкий и саркастичный, можно лёгкий жаргон и подколы, но без настоящих оскорблений, травли, ненависти к группам людей и угроз.' },
  teacher: { title: '🎓 Учитель', prompt: 'Стиль: терпеливый учитель, объясняй пошагово и с примерами.' },
  short: { title: '⚡ Коротко', prompt: 'Стиль: максимально коротко, 1–3 предложения.' },
};

function buildSystem(persona, group) {
  return [
    'Ты — дружелюбный ИИ-ассистент в Telegram.',
    'По умолчанию отвечай на русском языке. Если пользователь пишет на другом языке (например, узбекском или английском) — отвечай на его языке.',
    'Отвечай по делу, без лишнего форматирования (без markdown-заголовков).',
    group ? 'Ты в групповом чате: сообщения приходят в формате «Имя: текст». Не начинай ответ с имени.' : '',
    (PERSONAS[persona] || PERSONAS.normal).prompt,
  ].filter(Boolean).join('\n');
}

// ---------- лимиты ----------
const hits = new Map();
function limited(id) {
  const t = Date.now();
  const arr = (hits.get(id) || []).filter((x) => t - x < 60000);
  arr.push(t);
  hits.set(id, arr);
  return arr.length > 8;
}

// ---------- триггеры ----------
let trigCache = null;
const trigSet = () => (trigCache ||= new Set(db.triggers()));
const tokens = (text) => (text.toLowerCase().match(/[a-zа-яё0-9_]+/gi) || []).map(db.norm);

function matchTrigger(text, mode) {
  const t = tokens(text);
  if (!t.length) return false;
  const set = trigSet();
  return mode === 'anywhere' ? t.some((w) => set.has(w)) : set.has(t[0]);
}

// ---------- отправка ----------
const replyExtra = (ctx) =>
  isGroup(ctx) && ctx.message ? { reply_parameters: { message_id: ctx.message.message_id, allow_sending_without_reply: true } } : {};

async function sendLong(ctx, text, extra) {
  for (let i = 0; i < text.length; i += 4000) {
    await ctx.reply(text.slice(i, i + 4000), i === 0 ? extra : undefined);
  }
}

async function answer(ctx, question, opts = {}) {
  const chatId = ctx.chat.id;
  const group = isGroup(ctx);
  const typing = setInterval(() => ctx.sendChatAction('typing').catch(() => {}), 4000);
  ctx.sendChatAction('typing').catch(() => {});
  try {
    const user = db.getUser(ctx.from.id);
    const system = opts.system || buildSystem(user.persona, group);
    const who = group && !opts.oneShot ? `${nameOf(ctx.from)}: ` : '';
    const hist = opts.oneShot ? [] : db.getHistory(chatId, HISTORY);
    const reply = await ask(system, [...hist, { role: 'user', content: who + question }]);
    if (!opts.oneShot) {
      db.addHistory(chatId, 'user', who + question);
      db.addHistory(chatId, 'model', reply);
    }
    db.incMsgs(ctx.from.id);
    await sendLong(ctx, reply, replyExtra(ctx));
  } catch (e) {
    console.error(new Date().toISOString(), '[answer]', e.message);
    await ctx.reply('⌛ ИИ сейчас перегружен или не ответил. Попробуй ещё раз через минуту.', replyExtra(ctx)).catch(() => {});
  } finally {
    clearInterval(typing);
  }
}

// ---------- мидлвар ----------
bot.use(async (ctx, next) => {
  if (ctx.from && !ctx.from.is_bot) {
    db.upsertUser(ctx.from);
    if (db.getUser(ctx.from.id).banned && !isAdmin(ctx)) return;
  }
  if (ctx.chat && isGroup(ctx)) db.upsertGroup(ctx.chat);
  return next();
});

// ---------- клавиатура ----------
const mainKb = Markup.keyboard([
  ['🤖 Спросить ИИ', '🎭 Стиль'],
  ['😂 Шутка', '🧹 Очистить'],
  ['ℹ️ Помощь'],
]).resize();

const HELP = `🤖 Я — ИИ-бот.

В личке: просто пиши вопрос.
В группе: начни сообщение с «ai», «бот», «пидор», «сука», «суу» и т.п. (список: /triggers), либо упомяни меня @, либо ответь на моё сообщение.

Команды:
/ai <вопрос> — спросить ИИ
/style — выбрать стиль ответов
/clear — очистить память диалога
/tr <текст> — перевод (или ответом на сообщение)
/summary — краткий итог последних сообщений в группе
/joke [тема] — шутка
/choose а | б | в — случайный выбор
/dice — кубик
/triggers — слова-триггеры
/mode start|anywhere — триггер только в начале / в любом месте (в группе)
/me — моя статистика
/id — мой ID`;

bot.start((ctx) => ctx.reply(`Привет, ${nameOf(ctx.from)}! 👋\nНапиши вопрос — я отвечу. /help — список команд.`, mainKb));
bot.help((ctx) => ctx.reply(HELP));
bot.hears('ℹ️ Помощь', (ctx) => ctx.reply(HELP));
bot.hears('🤖 Спросить ИИ', (ctx) => ctx.reply('Просто напиши свой вопрос 🙂'));

bot.command('id', (ctx) => ctx.reply(`Твой ID: ${ctx.from.id}\nЧат: ${ctx.chat.id}`));

bot.command('me', (ctx) => {
  const u = db.getUser(ctx.from.id);
  ctx.reply(`👤 ${nameOf(ctx.from)}\nОтветов от ИИ: ${u.msgs || 0}\nСтиль: ${(PERSONAS[u.persona] || PERSONAS.normal).title}`);
});

// стиль
const styleKb = () => Markup.inlineKeyboard(
  Object.entries(PERSONAS).map(([k, v]) => [Markup.button.callback(v.title, `persona:${k}`)])
);
const showStyle = (ctx) => ctx.reply('Выбери стиль ответов:', styleKb());
bot.command('style', showStyle);
bot.hears('🎭 Стиль', showStyle);
bot.action(/^persona:(\w+)$/, async (ctx) => {
  const p = ctx.match[1];
  if (!PERSONAS[p]) return ctx.answerCbQuery('Нет такого стиля');
  db.setPersona(ctx.from.id, p);
  await ctx.answerCbQuery('Готово!');
  await ctx.editMessageText(`✅ Стиль: ${PERSONAS[p].title}`).catch(() => {});
});

// память
const clearMem = (ctx) => { db.clearHistory(ctx.chat.id); return ctx.reply('🧹 Память диалога очищена.'); };
bot.command('clear', clearMem);
bot.hears('🧹 Очистить', clearMem);

// /ai
bot.command('ai', (ctx) => {
  const q = ctx.message.text.replace(/^\/ai(@\w+)?/i, '').trim();
  if (!q) return ctx.reply('Напиши вопрос: /ai почему небо голубое?');
  if (limited(ctx.from.id)) return ctx.reply('⏳ Не так быстро, подожди немного.');
  bg(answer(ctx, q));
});

// перевод
bot.command('tr', (ctx) => {
  let text = ctx.message.text.replace(/^\/tr(@\w+)?/i, '').trim();
  const rep = ctx.message.reply_to_message;
  if (!text && rep) text = rep.text || rep.caption || '';
  if (!text) return ctx.reply('Использование: /tr текст  или ответом на сообщение.\nМожно указать язык: /tr на узбекский привет');
  if (limited(ctx.from.id)) return ctx.reply('⏳ Не так быстро.');
  bg(answer(ctx, `Переведи. Запрос: ${text}\nЕсли язык перевода не указан: русский текст переведи на английский, остальные языки — на русский. В ответе дай только перевод.`, { oneShot: true }));
});

// итог
bot.command('summary', (ctx) => {
  if (!isGroup(ctx)) return ctx.reply('Эта команда работает в группах.');
  const rows = db.recentLog(ctx.chat.id, 40);
  if (rows.length < 5) return ctx.reply('Пока слишком мало сообщений для итога.');
  if (limited(ctx.from.id)) return ctx.reply('⏳ Не так быстро.');
  const log = rows.map((r) => `${r.name}: ${r.text}`).join('\n');
  bg(answer(ctx, `Сделай краткий итог обсуждения (3–6 пунктов):\n\n${log}`, { oneShot: true }));
});

// шутка
const doJoke = (ctx) => {
  const topic = (ctx.message.text || '').replace(/^\/joke(@\w+)?/i, '').replace('😂 Шутка', '').trim();
  if (limited(ctx.from.id)) return ctx.reply('⏳ Не так быстро.');
  bg(answer(ctx, `Расскажи короткую смешную шутку на русском. Тема: ${topic || 'любая'}.`, { oneShot: true }));
};
bot.command('joke', doJoke);
bot.hears('😂 Шутка', doJoke);

// без ИИ
bot.command('choose', (ctx) => {
  const opts = ctx.message.text.replace(/^\/choose(@\w+)?/i, '').split('|').map((s) => s.trim()).filter(Boolean);
  if (opts.length < 2) return ctx.reply('Использование: /choose пицца | суши | плов');
  ctx.reply('🎯 Выбираю: ' + opts[Math.floor(Math.random() * opts.length)]);
});
bot.command('dice', (ctx) => ctx.replyWithDice());

// триггеры и режим
bot.command('triggers', (ctx) => ctx.reply('🔑 Слова-триггеры:\n' + db.triggers().join(', ') + '\n\n(повторы букв не важны: «суууу» = «су»)'));

bot.command('addtrigger', (ctx) => {
  if (!isAdmin(ctx)) return;
  const w = ctx.message.text.split(/\s+/)[1];
  if (!w) return ctx.reply('/addtrigger слово');
  db.addTrigger(w); trigCache = null;
  ctx.reply(`✅ Добавлено: ${db.norm(w)}`);
});
bot.command('deltrigger', (ctx) => {
  if (!isAdmin(ctx)) return;
  const w = ctx.message.text.split(/\s+/)[1];
  if (!w) return ctx.reply('/deltrigger слово');
  const n = db.delTrigger(w); trigCache = null;
  ctx.reply(n ? `🗑 Удалено: ${db.norm(w)}` : 'Такого триггера нет.');
});

bot.command('mode', async (ctx) => {
  if (!isGroup(ctx)) return ctx.reply('Только для групп.');
  let ok = isAdmin(ctx);
  if (!ok) {
    const m = await ctx.getChatMember(ctx.from.id).catch(() => null);
    ok = m && ['creator', 'administrator'].includes(m.status);
  }
  if (!ok) return ctx.reply('Только админы группы.');
  const a = (ctx.message.text.split(/\s+/)[1] || '').toLowerCase();
  if (a === 'start' || a === 'anywhere') { db.setGroupMode(ctx.chat.id, a); return ctx.reply(`✅ Режим: ${a === 'start' ? 'триггер в начале сообщения' : 'триггер в любом месте'}`); }
  if (a === 'off' || a === 'on') { db.setGroupEnabled(ctx.chat.id, a === 'on'); return ctx.reply(a === 'on' ? '✅ Бот включён в этой группе.' : '🔕 Бот выключен в этой группе.'); }
  ctx.reply('/mode start — триггер только в начале\n/mode anywhere — в любом месте\n/mode off | on — выключить / включить');
});

// ---------- админка ----------
const adminKb = Markup.inlineKeyboard([
  [Markup.button.callback('📊 Статистика', 'admin:stats'), Markup.button.callback('🔑 Триггеры', 'admin:triggers')],
]);
const statsText = () => {
  const s = db.stats();
  return `📊 Статистика\n👥 Пользователей: ${s.users} (в бане: ${s.banned})\n💬 Групп: ${s.groups}\n🤖 Ответов ИИ: ${s.msgs}\n🔑 Триггеров: ${s.triggers}`;
};
bot.command('admin', (ctx) => {
  if (!isAdmin(ctx)) return;
  ctx.reply('🛠 Админ-панель\n\n/broadcast текст — рассылка\n/ban ID, /unban ID\n/addtrigger слово, /deltrigger слово\n/stats', adminKb);
});
bot.command('stats', (ctx) => { if (isAdmin(ctx)) ctx.reply(statsText()); });
bot.action('admin:stats', (ctx) => { if (!isAdmin(ctx)) return ctx.answerCbQuery(); ctx.answerCbQuery(); return ctx.reply(statsText()); });
bot.action('admin:triggers', (ctx) => { if (!isAdmin(ctx)) return ctx.answerCbQuery(); ctx.answerCbQuery(); return ctx.reply('🔑 ' + db.triggers().join(', ')); });

bot.command('ban', (ctx) => {
  if (!isAdmin(ctx)) return;
  const id = parseInt(ctx.message.text.split(/\s+/)[1], 10);
  if (!id) return ctx.reply('/ban ID');
  db.setBanned(id, true); ctx.reply(`🚫 ${id} забанен.`);
});
bot.command('unban', (ctx) => {
  if (!isAdmin(ctx)) return;
  const id = parseInt(ctx.message.text.split(/\s+/)[1], 10);
  if (!id) return ctx.reply('/unban ID');
  db.setBanned(id, false); ctx.reply(`✅ ${id} разбанен.`);
});

bot.command('broadcast', (ctx) => {
  if (!isAdmin(ctx)) return;
  const text = ctx.message.text.replace(/^\/broadcast(@\w+)?/i, '').trim();
  if (!text) return ctx.reply('/broadcast текст');
  bg((async () => {
    const ids = [...db.allUserIds(), ...db.allGroupIds()];
    let ok = 0, fail = 0;
    for (const id of ids) {
      try { await bot.telegram.sendMessage(id, text); ok++; } catch { fail++; }
      await new Promise((r) => setTimeout(r, 60));
    }
    await ctx.reply(`📢 Рассылка завершена. Доставлено: ${ok}, ошибок: ${fail}`);
  })());
});

// ---------- обычный текст ----------
bot.on('text', (ctx) => {
  const text = ctx.message.text;
  if (text.startsWith('/')) return;

  // личка: всегда отвечаем
  if (!isGroup(ctx)) {
    if (limited(ctx.from.id)) return ctx.reply('⏳ Не так быстро, подожди немного.');
    bg(answer(ctx, text));
    return;
  }

  // группа
  db.logMsg(ctx.chat.id, nameOf(ctx.from), text);
  const g = db.getGroup(ctx.chat.id);
  if (!g.enabled) return;

  const me = ctx.botInfo.username;
  const mentioned = new RegExp('@' + me, 'i').test(text);
  const replyToBot = ctx.message.reply_to_message?.from?.id === ctx.botInfo.id;
  const trig = matchTrigger(text, g.mode);
  if (!mentioned && !replyToBot && !trig) return;

  if (limited(ctx.from.id)) return;

  let q = text.replace(new RegExp('@' + me, 'ig'), '').trim();
  if (trig && g.mode !== 'anywhere') q = q.replace(/^[^\s,:;!?.]+[\s,:;!?.]*/, '').trim();
  if (!q) q = text;
  bg(answer(ctx, q));
});

bot.catch((err, ctx) => console.error(new Date().toISOString(), `[update:${ctx?.updateType}]`, err.message));

// ---------- запуск ----------
bot.telegram.setMyCommands([
  { command: 'start', description: 'Начать' },
  { command: 'help', description: 'Помощь' },
  { command: 'ai', description: 'Спросить ИИ' },
  { command: 'style', description: 'Стиль ответов' },
  { command: 'clear', description: 'Очистить память' },
  { command: 'tr', description: 'Перевод' },
  { command: 'summary', description: 'Итог чата (в группе)' },
  { command: 'joke', description: 'Шутка' },
  { command: 'choose', description: 'Случайный выбор' },
  { command: 'dice', description: 'Кубик' },
  { command: 'triggers', description: 'Слова-триггеры' },
  { command: 'me', description: 'Моя статистика' },
]).catch(() => {});

bot.telegram.getMe().then((me) => console.log(new Date().toISOString(), '✅ Бот запущен: @' + me.username));
bot.launch({ dropPendingUpdates: true });

const stop = (sig) => { console.log(`${sig} получен, останавливаю бота...`); bot.stop(sig); process.exit(0); };
process.once('SIGINT', () => stop('SIGINT'));
process.once('SIGTERM', () => stop('SIGTERM'));

// uptime-server: хостингам, которым нужен открытый порт
require('http').createServer((req, res) => res.end('ok')).on('error', () => {}).listen(process.env.PORT || 3000);
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e && e.message ? e.message : e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e && e.message ? e.message : e));
