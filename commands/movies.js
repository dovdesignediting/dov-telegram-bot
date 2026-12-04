const { getGroupData, saveGroupData } = require('./utils');

const CREATOR_ID = 1773089386;
const MOVIES_STATE_KEY = 'movies_catalog_state';
const ITEMS_PER_PAGE = 10;
const DRIVE_REGEX = /https?:\/\/(?:drive|docs)\.google\.com\/\S+/i;
const URL_REGEX = /https?:\/\/[^\s<>()]+/i;

const isCreator = (ctx) => Number(ctx.from?.id) === CREATOR_ID;
const isPrivate = (ctx) => ctx.chat?.type === 'private';
const isGroup = (ctx) => ['group', 'supergroup'].includes(ctx.chat?.type);
const cb = (text, callback_data) => ({ text, callback_data });
const ack = (ctx, text, alert) => ctx.answerCbQuery(text, alert ? { show_alert: true } : undefined).catch(() => {});
const typeLbl = (t) => (t === 'series' ? '📺 סדרה' : '🎬 סרט');
const makeId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const botUser = (ctx) => ctx.botInfo?.username || 'VolticMod_bot';

function sourceLbl(item) {
  if (item?.videoFileId) return '▶️ צפייה ישירה';
  if (item?.documentFileId) return '📁 קובץ';
  if (DRIVE_REGEX.test(item?.content || '')) return '🔗 קישור דרייב';
  return '🔗 קישור';
}

function shortSourceLbl(item) {
  if (item?.videoFileId) return 'צפייה ישירה';
  if (item?.documentFileId) return 'קובץ';
  return 'קישור';
}

function findExactDuplicate(items, type, title) {
  const target = normTitle(title);
  if (!target) return null;
  return items.find((i) => i.type === type && normTitle(i.title) === target) || null;
}

function showView(ctx, text, rows, edit = true, md = true) {
  const extra = { ...(md ? { parse_mode: 'Markdown' } : {}), reply_markup: { inline_keyboard: rows } };
  return edit ? ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra)) : ctx.reply(text, extra);
}

async function isGroupAdmin(ctx) {
  if (isCreator(ctx)) return true;
  if (!isGroup(ctx) || !ctx.from?.id) return false;
  const m = await ctx.telegram.getChatMember(ctx.chat.id, ctx.from.id).catch(() => null);
  return Boolean(m && ['creator', 'administrator'].includes(m.status));
}

async function getMoviesState() {
  const d = await getGroupData(MOVIES_STATE_KEY);
  return {
    items: Array.isArray(d.items) ? d.items : [],
    pending: d.pending && typeof d.pending === 'object' ? d.pending : {},
    wizards: d.wizards && typeof d.wizards === 'object' ? d.wizards : {},
    liveChats: d.liveChats && typeof d.liveChats === 'object' ? d.liveChats : {},
    liveMsgMap: d.liveMsgMap && typeof d.liveMsgMap === 'object' ? d.liveMsgMap : {},
    groupPrefixWiz: d.groupPrefixWiz && typeof d.groupPrefixWiz === 'object' ? d.groupPrefixWiz : {}
  };
}

async function saveMoviesState(st) {
  const keys = Object.keys(st.liveMsgMap || {});
  if (keys.length > 300) {
    for (const k of keys.slice(0, keys.length - 300)) delete st.liveMsgMap[k];
  }
  await saveGroupData(MOVIES_STATE_KEY, st);
}

function normTitle(s) {
  return String(s || '').toLowerCase().replace(/["'״׳`~*_\[\](){}<>.,!?:;\\/|+]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractTitle(raw) {
  const lines = String(raw || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const cleaned = line
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/^["'״׳\s\-–|:•]+|["'״׳\s\-–|:•]+$/g, '')
      .trim();
    if (cleaned.length >= 2) return cleaned.slice(0, 90);
  }
  return '';
}

function extractTitleFromFileName(fileName) {
  if (!fileName) return '';
  const base = String(fileName)
    .replace(/\.(mp4|mkv|avi|mov|wmv|flv|webm|m4v|ts|mpg|mpeg|3gp|zip|rar|7z)$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base || base.length < 2) return '';
  if (/^(?:vid|img|mov|file|video|document|doc|movie|clip|recording|whatsapp|telegram|tg|pxl|dsc|cam)[\s\-_]*\d*$/i.test(base)) return '';
  if (/^[\d\s\-_.()]+$/.test(base)) return '';
  return base.slice(0, 90);
}

function sortAlpha(items) {
  return [...items].sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'he', { sensitivity: 'base', numeric: true }));
}

function findMatches(items, rawQuery) {
  const q = normTitle(rawQuery);
  if (!q || q.length < 2) return [];
  const exact = [], partial = [];
  for (const item of items) {
    const full = normTitle(item.title);
    const parts = String(item.title || '').split(/\s*[-–|:]\s*/).map(normTitle).filter(Boolean);
    const noYear = parts.map((p) => p.replace(/\b(19|20)\d{2}\b/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const cands = new Set([full, ...parts, ...noYear]);
    if (cands.has(q)) { exact.push(item); continue; }
    if (q.length >= 3) {
      for (const c of cands) {
        if (c && (c.includes(q) || (q.length >= 4 && q.includes(c) && c.length >= 3))) {
          partial.push(item);
          break;
        }
      }
    }
  }
  return exact.length ? sortAlpha(exact) : sortAlpha(partial);
}

function buildMainMoviesMenu(ctx, st) {
  const mc = st.items.filter((i) => i.type === 'movie').length;
  const sc = st.items.filter((i) => i.type === 'series').length;
  const text =
    `🎬 *תפריט סרטים וסדרות*\n\n` +
    `• סרטים במאגר: *${mc}*\n• סדרות במאגר: *${sc}*\n` +
    `• פורמטים נתמכים: דרייב, צפייה ישירה וקבצי סרטים\n\n` +
    `💡 בחר מהתפריט לפי סדר א-ב או פשוט כתוב את שם הסרט או הסדרה בצ'אט.`;
  const rows = [
    [cb(`🎬 סרטים לפי א-ב (${mc})`, 'mov_list_movie_0'), cb(`📺 סדרות לפי א-ב (${sc})`, 'mov_list_series_0')],
    [cb('➕ הצעת הוספת סרט או סדרה', 'mov_submit_start')],
    [cb('💬 כתיבה חיה עם היוצר', 'mov_live_start')]
  ];
  if (isGroup(ctx)) rows.push([cb('⚙️ הגדרות חיפוש בקבוצה (למנהלים)', 'mov_grp_cfg')]);
  if (isCreator(ctx) && isPrivate(ctx)) {
    rows.push([cb(`👑 ניהול מאגר (ממתינים: ${Object.keys(st.pending).length} | צ'אט חי: ${Object.keys(st.liveChats).length})`, 'mov_admin_panel')]);
  }
  rows.push([cb('🔙 חזרה לתפריט הראשי', 'help_main')]);
  return { text, rows, reply_markup: { inline_keyboard: rows } };
}

function buildCatalogPage(items, type, page) {
  const list = sortAlpha(items.filter((i) => i.type === type));
  const pages = Math.max(1, Math.ceil(list.length / ITEMS_PER_PAGE));
  const p = Math.max(0, Math.min(page, pages - 1));
  const slice = list.slice(p * ITEMS_PER_PAGE, (p + 1) * ITEMS_PER_PAGE);
  const icon = type === 'series' ? '📺' : '🎬';
  const rows = slice.map((it) => [cb(`${icon} ${it.title.length > 42 ? it.title.slice(0, 40) + '…' : it.title}`, `mov_view_${it.id}`)]);
  const nav = [];
  if (p > 0) nav.push(cb('➡️ עמוד קודם', `mov_list_${type}_${p - 1}`));
  if (p < pages - 1) nav.push(cb('⬅️ עמוד הבא', `mov_list_${type}_${p + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([cb(type === 'series' ? '🎬 מעבר לסרטים' : '📺 מעבר לסדרות', `mov_list_${type === 'series' ? 'movie' : 'series'}_0`), cb('🔙 חזרה לתפריט סרטים', 'mov_menu')]);
  const head = type === 'series' ? '📺 סדרות לפי סדר א-ב' : '🎬 סרטים לפי סדר א-ב';
  const text = list.length ? `${head}\nעמוד ${p + 1} מתוך ${pages} (סה"כ ${list.length}):\n\nבחר מהרשימה או כתוב את השם בצ'אט:` : `${head}\n\nעדיין אין ${type === 'series' ? 'סדרות' : 'סרטים'} במאגר. אפשר להציע הוספה דרך התפריט בפרטי!`;
  return { text, rows };
}

function buildAdminListPage(items, page) {
  const sorted = sortAlpha(items);
  const pages = Math.max(1, Math.ceil(sorted.length / ITEMS_PER_PAGE));
  const p = Math.max(0, Math.min(page, pages - 1));
  const slice = sorted.slice(p * ITEMS_PER_PAGE, (p + 1) * ITEMS_PER_PAGE);
  const rows = slice.map((it) => [
    cb(`${it.type === 'series' ? '📺' : '🎬'} ${it.title.slice(0, 26)} | ${shortSourceLbl(it)}`, `mov_view_${it.id}`)
  ]);
  const nav = [];
  if (p > 0) nav.push(cb('➡️ עמוד קודם', `mov_admin_list_${p - 1}`));
  if (p < pages - 1) nav.push(cb('⬅️ עמוד הבא', `mov_admin_list_${p + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([cb('🔙 חזרה לניהול מאגר', 'mov_admin_panel')]);
  const lines = slice.map((it, idx) => `${p * ITEMS_PER_PAGE + idx + 1}. ${it.type === 'series' ? '📺' : '🎬'} ${it.title} | [${shortSourceLbl(it)}]`).join('\n');
  const text = sorted.length
    ? `📋 רשימת כל המאגר ליוצר (עמוד ${p + 1}/${pages}, סה"כ ${sorted.length}):\n\n${lines}`
    : 'אין כרגע פריטים במאגר.';
  return { text, rows };
}

function buildDeletePage(items, page) {
  const sorted = sortAlpha(items);
  const pages = Math.max(1, Math.ceil(sorted.length / ITEMS_PER_PAGE));
  const p = Math.max(0, Math.min(page, pages - 1));
  const rows = sorted.slice(p * ITEMS_PER_PAGE, (p + 1) * ITEMS_PER_PAGE).map((it) => [
    cb(`🗑️ ${it.title.slice(0, 26)} | ${shortSourceLbl(it)}`, `mov_del_exec_${it.id}_${p}`)
  ]);
  const nav = [];
  if (p > 0) nav.push(cb('➡️ עמוד קודם', `mov_admin_del_${p - 1}`));
  if (p < pages - 1) nav.push(cb('⬅️ עמוד הבא', `mov_admin_del_${p + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([cb('🔙 חזרה לניהול מאגר', 'mov_admin_panel')]);
  const text = sorted.length ? `🗑️ בחר סרט או סדרה למחיקה (עמוד ${p + 1}/${pages}):` : 'אין כרגע פריטים במאגר.';
  return { text, rows };
}

function buildEditPage(items, page) {
  const sorted = sortAlpha(items);
  const pages = Math.max(1, Math.ceil(sorted.length / ITEMS_PER_PAGE));
  const p = Math.max(0, Math.min(page, pages - 1));
  const rows = sorted.slice(p * ITEMS_PER_PAGE, (p + 1) * ITEMS_PER_PAGE).map((it) => [
    cb(`✏️ ${it.title.slice(0, 26)} | ${shortSourceLbl(it)}`, `mov_edit_pick_${it.id}_${p}`)
  ]);
  const nav = [];
  if (p > 0) nav.push(cb('➡️ עמוד קודם', `mov_admin_edit_${p - 1}`));
  if (p < pages - 1) nav.push(cb('⬅️ עמוד הבא', `mov_admin_edit_${p + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([cb('🔙 חזרה לניהול מאגר', 'mov_admin_panel')]);
  const text = sorted.length ? `✏️ בחר סרט או סדרה לעריכת שם (עמוד ${p + 1}/${pages}):` : 'אין כרגע פריטים במאגר.';
  return { text, rows };
}

function buildAdminReqKb(reqId, type) {
  return {
    inline_keyboard: [
      [cb('✅ אשר והוסף לתפריט', `mov_app_${reqId}`), cb('❌ דחה בקשה', `mov_rej_${reqId}`)],
      [cb('✏️ ערוך שם לפני אישור', `mov_pedit_${reqId}`), cb(`🔄 החלף סוג (${typeLbl(type)})`, `mov_swap_${reqId}`)]
    ]
  };
}

function hasMediaAttachment(item) {
  return Boolean(item?.videoFileId || item?.documentFileId || item?.photoFileId);
}

async function sendPendingToCreator(ctx, req) {
  const head = `📩 בקשת הוספה חדשה (${typeLbl(req.type)} | ${sourceLbl(req)})\n👤 מאת: ${req.byName} (${req.byTag})\n🏷️ שם בתפריט א-ב: ${req.title}${req.content ? `\n\n${req.content}` : ''}`;
  const kb = buildAdminReqKb(req.id, req.type);
  if (req.videoFileId) {
    return ctx.telegram.sendVideo(CREATOR_ID, req.videoFileId, { caption: head.slice(0, 1024), reply_markup: kb })
      .catch(() => ctx.telegram.sendMessage(CREATOR_ID, head.slice(0, 4000), { reply_markup: kb }).catch(() => {}));
  }
  if (req.documentFileId) {
    return ctx.telegram.sendDocument(CREATOR_ID, req.documentFileId, { caption: head.slice(0, 1024), reply_markup: kb })
      .catch(() => ctx.telegram.sendMessage(CREATOR_ID, head.slice(0, 4000), { reply_markup: kb }).catch(() => {}));
  }
  if (req.photoFileId) {
    return ctx.telegram.sendPhoto(CREATOR_ID, req.photoFileId, { caption: head.slice(0, 1024), reply_markup: kb })
      .catch(() => ctx.telegram.sendMessage(CREATOR_ID, head.slice(0, 4000), { reply_markup: kb }).catch(() => {}));
  }
  return ctx.telegram.sendMessage(CREATOR_ID, head.slice(0, 4000), { reply_markup: kb }).catch(() => {});
}

async function sendMovieItem(ctx, item) {
  const kb = { inline_keyboard: [[cb(item.type === 'series' ? '📺 חזרה לסדרות' : '🎬 חזרה לסרטים', `mov_list_${item.type}_0`), cb('🏠 תפריט סרטים', 'mov_menu')]] };
  const cap = (item.content || item.title || '').slice(0, 1024);
  if (item.videoFileId) {
    return ctx.replyWithVideo(item.videoFileId, { caption: cap, reply_markup: kb })
      .catch(() => ctx.reply(item.content || item.title, { disable_web_page_preview: false, reply_markup: kb }));
  }
  if (item.documentFileId) {
    return ctx.replyWithDocument(item.documentFileId, { caption: cap, reply_markup: kb })
      .catch(() => ctx.reply(item.content || item.title, { disable_web_page_preview: false, reply_markup: kb }));
  }
  if (item.photoFileId) {
    return ctx.replyWithPhoto(item.photoFileId, { caption: cap, reply_markup: kb })
      .catch(() => ctx.reply(item.content || item.title, { disable_web_page_preview: false, reply_markup: kb }));
  }
  return ctx.reply(item.content || item.title, { disable_web_page_preview: false, reply_markup: kb });
}

async function buildGroupCfgView(chatId) {
  const g = await getGroupData(chatId);
  const reqPfx = Boolean(g.moviesPrefixRequired);
  const pfx = g.moviesPrefixWord || 'סרט';
  const text =
    `⚙️ *הגדרות חיפוש סרטים וסדרות בקבוצה*\n\n` +
    `• מצב נוכחי: *${reqPfx ? `נדרשת מילת פתיחה ("${pfx}")` : 'חיפוש חופשי (עונה רק אם השם קיים במאגר)'}*\n\n` +
    `בחיפוש חופשי הבוט עונה רק כשהשם נמצא במאגר.\nבמצב מילת פתיחה כותבים למשל: \`${pfx} משולש פראי 2\``;
  const rows = [
    [cb(reqPfx ? '🔓 עבור לחיפוש חופשי (ללא מילת פתיחה)' : '🔒 הפעל חובת מילת פתיחה לפני השם', 'mov_grp_toggle_pfx')],
    [cb(`✏️ שנה מילת פתיחה (נוכחית: ${pfx})`, 'mov_grp_set_pfx')],
    [cb('🔙 חזרה לתפריט סרטים', 'mov_menu')]
  ];
  return { text, rows };
}

async function startSubmitWizard(ctx, edit = false) {
  if (!isPrivate(ctx)) {
    const url = `https://t.me/${botUser(ctx)}?start=movies_suggest`;
    return ctx.reply('⚠️ הוספת סרטים וסדרות מתבצעת בצ\'אט פרטי מול הבוט בלבד:', {
      reply_markup: { inline_keyboard: [[{ text: '➕ לחץ כאן להוספת סרט או סדרה בפרטי', url }]] }
    });
  }
  const st = await getMoviesState();
  st.wizards[String(ctx.from.id)] = { step: 'choose_type' };
  await saveMoviesState(st);
  const rows = [[cb('🎬 הוספת סרט', 'mov_sub_type_movie'), cb('📺 הוספת סדרה', 'mov_sub_type_series')], [cb('❌ ביטול', 'mov_sub_cancel')]];
  return showView(ctx, '➕ *הוספת סרט או סדרה למאגר*\n\nבחר מה תרצה להוסיף (הבקשה תישלח לאישור יוצר הבוט):', rows, edit);
}

async function startLiveChat(ctx, edit = false) {
  if (!isPrivate(ctx)) {
    const url = `https://t.me/${botUser(ctx)}?start=movies_livechat`;
    return ctx.reply('⚠️ כתיבה חיה עם יוצר הבוט פועלת בצ\'אט פרטי מול הבוט בלבד:', {
      reply_markup: { inline_keyboard: [[{ text: '💬 לחץ כאן לפתיחת כתיבה חיה בפרטי', url }]] }
    });
  }
  if (isCreator(ctx)) {
    return ctx.reply('👑 אתה יוצר הבוט! כשמשתמש יפתח מולך כתיבה חיה, תקבל את ההודעות שלו לכאן ותוכל לענות על ידי תגובה (Reply) ישירה להודעה.');
  }
  const uid = String(ctx.from.id);
  const name = `${ctx.from.first_name || ''} ${ctx.from.last_name || ''}`.trim() || 'משתמש';
  const username = ctx.from.username ? `@${ctx.from.username}` : 'ללא';
  const st = await getMoviesState();
  delete st.wizards[uid];
  const wasOpen = Boolean(st.liveChats[uid]);
  st.liveChats[uid] = { id: ctx.from.id, name, username, openedAt: Date.now() };
  await saveMoviesState(st);

  if (!wasOpen) {
    const sent = await ctx.telegram.sendMessage(
      CREATOR_ID,
      `🟢 פתיחת כתיבה חיה חדשה!\n👤 משתמש: ${name} (${username})\n\n↩️ כדי לענות למשתמש, חובה להגיב (Reply) ישירות להודעה שלו.`,
      { reply_markup: { inline_keyboard: [[cb('🔴 סגור כתיבה חיה למשתמש זה', `mov_live_cclose_${uid}`)]] } }
    ).catch(() => null);
    if (sent?.message_id) {
      st.liveMsgMap[String(sent.message_id)] = uid;
      await saveMoviesState(st);
    }
  }
  const txt = '🟢 *כתיבה חיה מול יוצר הבוט פעילה!*\n\nכל הודעה שתשלח עכשיו תגיע ישירות ליוצר הבוט.\nכשתסיים, לחץ על הכפתור למטה כדי לסגור את הכתיבה החיה.';
  return showView(ctx, txt, [[cb('🔴 סגור כתיבה חיה', 'mov_live_close')]], edit);
}

function registerMoviesCommands(bot) {
  if (!bot || bot._moviesRegistered) return;
  bot._moviesRegistered = true;

  if (bot.telegram && !bot.telegram._moviesMenuInjected) {
    bot.telegram._moviesMenuInjected = true;
    const prevCallApi = bot.telegram.callApi.bind(bot.telegram);
    const moviesCallApi = async function (method, payload, ...rest) {
      try {
        if ((method === 'sendMessage' || method === 'editMessageText') && typeof payload?.text === 'string') {
          const kb = payload.reply_markup?.inline_keyboard;
          if (Array.isArray(kb) && payload.text.includes('תפריט הפקודות הראשי') && !kb.some((r) => Array.isArray(r) && r.some((b) => b?.callback_data === 'mov_menu'))) {
            kb.unshift([cb('🎬 סרטים וסדרות', 'mov_menu')]);
          }
        }
      } catch (e) {}
      return prevCallApi(method, payload, ...rest);
    };
    bot.telegram.callApi = moviesCallApi;
    const proto = Object.getPrototypeOf(bot.telegram);
    if (proto) proto.callApi = moviesCallApi;
  }

  bot.command(['movies_menu', 'catalog', 'sratim', 'sdarot'], async (ctx) => {
    const v = buildMainMoviesMenu(ctx, await getMoviesState());
    return showView(ctx, v.text, v.rows, false);
  });
  bot.command('add_movie', (ctx) => startSubmitWizard(ctx, false));
  bot.command('live_chat', (ctx) => startLiveChat(ctx, false));
  bot.command('movies_prefix', async (ctx) => {
    if (!isGroup(ctx)) return ctx.reply('⚠️ הגדרה זו פועלת בקבוצות בלבד.');
    if (!(await isGroupAdmin(ctx))) return ctx.reply('⛔ רק מנהל קבוצה יכול לשנות את הגדרות החיפוש.');
    const v = await buildGroupCfgView(ctx.chat.id);
    return showView(ctx, v.text, v.rows, false);
  });

  bot.action('mov_menu', async (ctx) => {
    await ack(ctx);
    const v = buildMainMoviesMenu(ctx, await getMoviesState());
    return showView(ctx, v.text, v.rows, true);
  });
  bot.action(/^mov_list_(movie|series)_(\d+)$/, async (ctx) => {
    await ack(ctx);
    const v = buildCatalogPage((await getMoviesState()).items, ctx.match[1], parseInt(ctx.match[2], 10) || 0);
    return showView(ctx, v.text, v.rows, true, false);
  });
  bot.action(/^mov_view_([a-z0-9]+)$/i, async (ctx) => {
    await ack(ctx);
    const item = (await getMoviesState()).items.find((i) => i.id === ctx.match[1]);
    return item ? sendMovieItem(ctx, item) : ctx.reply('❌ הסרט או הסדרה לא נמצאו במאגר.');
  });
  bot.action('mov_submit_start', async (ctx) => { await ack(ctx); return startSubmitWizard(ctx, true); });
  bot.action(/^mov_sub_type_(movie|series)$/, async (ctx) => {
    await ack(ctx);
    if (!isPrivate(ctx)) return;
    const type = ctx.match[1];
    const st = await getMoviesState();
    st.wizards[String(ctx.from.id)] = { step: 'choose_format', type };
    await saveMoviesState(st);
    const w = type === 'series' ? 'הסדרה' : 'הסרט';
    const txt = `➕ *הוספת ${w} למאגר*\n\nבחר באיזו צורה תרצה להוסיף את ${w}:`;
    const rows = [
      [cb('🔗 קישור דרייב', `mov_sub_fmt_${type}_drive`)],
      [cb('📁 קובץ', `mov_sub_fmt_${type}_file`)],
      [cb('▶️ צפייה ישירה (סרטון וידאו)', `mov_sub_fmt_${type}_video`)],
      [cb('🔙 חזרה', 'mov_submit_start'), cb('❌ ביטול', 'mov_sub_cancel')]
    ];
    return showView(ctx, txt, rows, true);
  });

  bot.action(/^mov_sub_fmt_(movie|series)_(drive|file|video)$/, async (ctx) => {
    await ack(ctx);
    if (!isPrivate(ctx)) return;
    const type = ctx.match[1];
    const format = ctx.match[2];
    const st = await getMoviesState();
    st.wizards[String(ctx.from.id)] = { step: 'await_post', type, format };
    await saveMoviesState(st);
    const w = type === 'series' ? 'הסדרה' : 'הסרט';
    let guide = '';
    if (format === 'drive') {
      guide = `🔗 *שליחת ${w} באמצעות קישור דרייב*\n\nשלח עכשיו הודעה עם קישור לגוגל דרייב (אפשר פוסט מלא עם תמונה).\n💡 אם לא יופיע שם ל${w}, הבוט יבקש ממך לכתוב אותו.`;
    } else if (format === 'file') {
      guide = `📁 *שליחת ${w} כקובץ*\n\nשלח עכשיו את קובץ ${w} (MP4 / MKV וכדומה).\n💡 אם אין שם לקובץ, הבוט יבקש ממך לכתוב את שם ${w}.`;
    } else {
      guide = `▶️ *שליחת ${w} לצפייה ישירה (סרטון וידאו)*\n\nשלח עכשיו את סרטון הווידאו של ${w} (אפשר עם כיתוב).\n💡 אם אין שם לסרטון, הבוט יבקש ממך לכתוב את שם ${w}.`;
    }
    return showView(ctx, guide, [[cb('🔙 בחר פורמט אחר', `mov_sub_type_${type}`), cb('❌ ביטול', 'mov_sub_cancel')]], true);
  });
  bot.action('mov_sub_cancel', async (ctx) => {
    await ack(ctx, 'בוטל');
    const st = await getMoviesState();
    delete st.wizards[String(ctx.from.id)];
    await saveMoviesState(st);
    const v = buildMainMoviesMenu(ctx, st);
    return showView(ctx, `❌ התהליך בוטל.\n\n${v.text}`, v.rows, true);
  });

  bot.action(/^mov_swap_([a-z0-9]+)$/i, async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר הבוט בלבד', true);
    const reqId = ctx.match[1];
    const st = await getMoviesState();
    const req = st.pending[reqId];
    if (!req) return ack(ctx, 'הבקשה כבר טופלה', true);
    req.type = req.type === 'series' ? 'movie' : 'series';
    await saveMoviesState(st);
    await ack(ctx, `שונה ל-${typeLbl(req.type)}`);
    const head = `📩 בקשת הוספה חדשה (${typeLbl(req.type)} | ${sourceLbl(req)})\n👤 מאת: ${req.byName} (${req.byTag})\n🏷️ שם בתפריט א-ב: ${req.title}${req.content ? `\n\n${req.content}` : ''}`;
    const kb = buildAdminReqKb(reqId, req.type);
    return hasMediaAttachment(req)
      ? ctx.editMessageCaption(head.slice(0, 1024), { reply_markup: kb }).catch(() => {})
      : ctx.editMessageText(head.slice(0, 4000), { reply_markup: kb }).catch(() => {});
  });

  bot.action(/^mov_app_([a-z0-9]+)$/i, async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר הבוט בלבד', true);
    const reqId = ctx.match[1];
    const st = await getMoviesState();
    const req = st.pending[reqId];
    if (!req) return ack(ctx, 'הבקשה כבר טופלה', true);
    st.items = sortAlpha([
      ...st.items,
      {
        id: reqId,
        type: req.type,
        title: req.title,
        content: req.content || req.title,
        photoFileId: req.photoFileId || null,
        videoFileId: req.videoFileId || null,
        documentFileId: req.documentFileId || null,
        addedBy: req.byUid,
        addedAt: Date.now()
      }
    ]);
    delete st.pending[reqId];
    await saveMoviesState(st);
    await ack(ctx, '✅ אושר ונוסף לתפריט א-ב!');
    const done = `✅ אושר ונוסף לתפריט (${typeLbl(req.type)} | ${sourceLbl(req)}): ${req.title}`;
    if (hasMediaAttachment(req)) await ctx.editMessageCaption(done.slice(0, 1024)).catch(() => {});
    else await ctx.editMessageText(`${done}\n\n${req.content}`.slice(0, 4000)).catch(() => {});
    await ctx.telegram.sendMessage(req.byUid, `🎉 הבקשה שלך אושרה!\n${typeLbl(req.type)}: *${req.title}*\nנוסף לתפריט לפי סדר א-ב וכבר זמין לחיפוש.`, { parse_mode: 'Markdown' }).catch(() => {});
  });

  bot.action(/^mov_rej_([a-z0-9]+)$/i, async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר הבוט בלבד', true);
    const reqId = ctx.match[1];
    const st = await getMoviesState();
    const req = st.pending[reqId];
    if (!req) return ack(ctx, 'הבקשה כבר טופלה', true);
    delete st.pending[reqId];
    await saveMoviesState(st);
    await ack(ctx, '❌ הבקשה נדחתה');
    const rej = `❌ נדחה: ${req.title}`;
    if (hasMediaAttachment(req)) await ctx.editMessageCaption(rej.slice(0, 1024)).catch(() => {});
    else await ctx.editMessageText(`${rej}\n\n${req.content}`.slice(0, 4000)).catch(() => {});
    await ctx.telegram.sendMessage(req.byUid, `❌ הבקשה שלך להוספת *${req.title}* נדחתה על ידי יוצר הבוט.`, { parse_mode: 'Markdown' }).catch(() => {});
  });

  bot.action('mov_admin_panel', async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר בלבד', true);
    await ack(ctx);
    const st = await getMoviesState();
    const lives = Object.values(st.liveChats);
    const liveTxt = lives.length ? lives.map((u, i) => `${i + 1}. ${u.name} (${u.username})`).join('\n') : 'אין כרגע שיחות כתיבה חיה פתוחות.';
    const videoCnt = st.items.filter((i) => i.videoFileId).length;
    const fileCnt = st.items.filter((i) => !i.videoFileId && i.documentFileId).length;
    const linkCnt = st.items.length - videoCnt - fileCnt;
    const text =
      `👑 *ניהול מאגר סרטים וסדרות*\n\n` +
      `• פריטים במאגר: *${st.items.length}* (🔗 קישור: ${linkCnt} | 📁 קובץ: ${fileCnt} | ▶️ צפייה ישירה: ${videoCnt})\n` +
      `• ממתינים לאישור: *${Object.keys(st.pending).length}*\n\n` +
      `💬 *כתיבה חיה פתוחה (${lives.length}):*\n${liveTxt}`;
    return showView(ctx, text, [
      [cb('📋 רשימת המאגר (קישור / קובץ / צפייה ישירה)', 'mov_admin_list_0')],
      [cb('✏️ עריכת שם סרט או סדרה', 'mov_admin_edit_0')],
      [cb('🗑️ מחיקת סרט או סדרה מהמאגר', 'mov_admin_del_0')],
      [cb('🔙 חזרה לתפריט סרטים', 'mov_menu')]
    ], true);
  });

  bot.action(/^mov_admin_list_(\d+)$/, async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר בלבד', true);
    await ack(ctx);
    const v = buildAdminListPage((await getMoviesState()).items, parseInt(ctx.match[1], 10) || 0);
    return showView(ctx, v.text, v.rows, true, false);
  });

  bot.action(/^mov_admin_edit_(\d+)$/, async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר בלבד', true);
    await ack(ctx);
    const v = buildEditPage((await getMoviesState()).items, parseInt(ctx.match[1], 10) || 0);
    return showView(ctx, v.text, v.rows, true, false);
  });

  bot.action(/^mov_edit_pick_([a-z0-9]+)_(\d+)$/i, async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר בלבד', true);
    const itemId = ctx.match[1];
    const page = parseInt(ctx.match[2], 10) || 0;
    const st = await getMoviesState();
    const item = st.items.find((i) => i.id === itemId);
    if (!item) return ack(ctx, 'הפריט לא נמצא במאגר', true);
    st.wizards[String(ctx.from.id)] = { step: 'admin_edit_title', itemId, page };
    await saveMoviesState(st);
    await ack(ctx);
    const txt = `✏️ עריכת שם (${typeLbl(item.type)})\n\n• שם נוכחי: ${item.title}\n\nכתוב עכשיו את השם החדש (הוא יתעדכן מיד בתפריט א-ב ובחיפוש):`;
    return showView(ctx, txt, [[cb('❌ ביטול', 'mov_edit_cancel')]], true, false);
  });

  bot.action(/^mov_pedit_([a-z0-9]+)$/i, async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר הבוט בלבד', true);
    const reqId = ctx.match[1];
    const st = await getMoviesState();
    const req = st.pending[reqId];
    if (!req) return ack(ctx, 'הבקשה כבר טופלה', true);
    st.wizards[String(ctx.from.id)] = { step: 'admin_edit_pending_title', reqId };
    await saveMoviesState(st);
    await ack(ctx);
    return showView(ctx, `✏️ עריכת שם לבקשה ממתינה\n\n• שם נוכחי: ${req.title}\n\nכתוב עכשיו את השם החדש שיופיע בתפריט א-ב:`, [[cb('❌ ביטול', 'mov_edit_cancel')]], false, false);
  });

  bot.action('mov_edit_cancel', async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר בלבד', true);
    await ack(ctx, 'בוטל');
    const st = await getMoviesState();
    delete st.wizards[String(ctx.from.id)];
    await saveMoviesState(st);
    return showView(ctx, '❌ עריכת השם בוטלה.', [[cb('👑 חזרה לניהול מאגר', 'mov_admin_panel')]], true, false);
  });

  bot.action(/^mov_admin_del_(\d+)$/, async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר בלבד', true);
    await ack(ctx);
    const v = buildDeletePage((await getMoviesState()).items, parseInt(ctx.match[1], 10) || 0);
    return showView(ctx, v.text, v.rows, true, false);
  });

  bot.action(/^mov_del_exec_([a-z0-9]+)_(\d+)$/i, async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר בלבד', true);
    const st = await getMoviesState();
    const before = st.items.length;
    st.items = st.items.filter((i) => i.id !== ctx.match[1]);
    await saveMoviesState(st);
    await ack(ctx, st.items.length < before ? '🗑️ נמחק מהמאגר' : 'לא נמצא');
    const v = buildDeletePage(st.items, parseInt(ctx.match[2], 10) || 0);
    return showView(ctx, v.text, v.rows, true, false);
  });

  bot.action('mov_grp_cfg', async (ctx) => {
    if (!isGroup(ctx)) return ack(ctx, 'פועל בקבוצות בלבד');
    if (!(await isGroupAdmin(ctx))) return ack(ctx, '⛔ למנהלי הקבוצה בלבד!', true);
    await ack(ctx);
    const v = await buildGroupCfgView(ctx.chat.id);
    return showView(ctx, v.text, v.rows, true);
  });
  bot.action('mov_grp_toggle_pfx', async (ctx) => {
    if (!isGroup(ctx)) return ack(ctx);
    if (!(await isGroupAdmin(ctx))) return ack(ctx, '⛔ למנהלי הקבוצה בלבד!', true);
    const g = await getGroupData(ctx.chat.id);
    g.moviesPrefixRequired = !g.moviesPrefixRequired;
    if (!g.moviesPrefixWord) g.moviesPrefixWord = 'סרט';
    await saveGroupData(ctx.chat.id, g);
    await ack(ctx, g.moviesPrefixRequired ? 'חובת מילת פתיחה הופעלה' : 'עבר לחיפוש חופשי');
    const v = await buildGroupCfgView(ctx.chat.id);
    return showView(ctx, v.text, v.rows, true);
  });
  bot.action('mov_grp_set_pfx', async (ctx) => {
    if (!isGroup(ctx)) return ack(ctx);
    if (!(await isGroupAdmin(ctx))) return ack(ctx, '⛔ למנהלי הקבוצה בלבד!', true);
    await ack(ctx);
    const st = await getMoviesState();
    st.groupPrefixWiz[`${ctx.chat.id}:${ctx.from.id}`] = { expiresAt: Date.now() + 180000 };
    await saveMoviesState(st);
    return showView(ctx, '✏️ כתוב עכשיו בקבוצה את מילת הפתיחה החדשה לחיפוש סרטים וסדרות (לדוגמה: `סרט` או `חפש` או `!`):', [[cb('❌ ביטול', 'mov_grp_pfx_cancel')]], false);
  });
  bot.action('mov_grp_pfx_cancel', async (ctx) => {
    await ack(ctx, 'בוטל');
    const st = await getMoviesState();
    delete st.groupPrefixWiz[`${ctx.chat?.id}:${ctx.from?.id}`];
    await saveMoviesState(st);
    return ctx.editMessageText('❌ שינוי מילת הפתיחה בוטל.').catch(() => {});
  });

  bot.action('mov_live_start', async (ctx) => { await ack(ctx); return startLiveChat(ctx, true); });
  bot.action('mov_live_close', async (ctx) => {
    if (!isPrivate(ctx)) return ack(ctx);
    const uid = String(ctx.from.id);
    const st = await getMoviesState();
    const s = st.liveChats[uid];
    if (!s) {
      await ack(ctx, 'הכתיבה החיה כבר סגורה');
      return showView(ctx, '🔴 הכתיבה החיה כבר סגורה.', [[cb('🎬 חזרה לתפריט סרטים', 'mov_menu')]], true, false);
    }
    delete st.liveChats[uid];
    await saveMoviesState(st);
    await ack(ctx, 'הכתיבה החיה נסגרה');
    await ctx.telegram.sendMessage(CREATOR_ID, `🔴 סגירת כתיבה חיה!\n👤 המשתמש ${s.name} (${s.username}) סגר ברגע זה את ה"כתיבה חיה".\nלא ניתן להשיב יותר לשיחה זו עד שהמשתמש יפתח אותה מחדש.`).catch(() => {});
    return showView(ctx, '🔴 הכתיבה החיה נסגרה בהצלחה. יוצר הבוט קיבל על כך עדכון.', [[cb('🎬 חזרה לתפריט סרטים', 'mov_menu')]], true, false);
  });

  bot.action(/^mov_live_cclose_(\d+)$/, async (ctx) => {
    if (!isCreator(ctx)) return ack(ctx, '⛔ ליוצר בלבד', true);
    const uid = ctx.match[1];
    const st = await getMoviesState();
    const s = st.liveChats[uid];
    if (!s) return ack(ctx, 'השיחה כבר סגורה');
    delete st.liveChats[uid];
    await saveMoviesState(st);
    await ack(ctx, 'השיחה נסגרה');
    await ctx.reply(`🔴 סגרת את הכתיבה החיה עם ${s.name} (${s.username}).`).catch(() => {});
    await ctx.telegram.sendMessage(uid, '🔴 יוצר הבוט סגר את הכתיבה החיה. ניתן לפתוח שוב בכל עת מהתפריט.', { reply_markup: { inline_keyboard: [[cb('🎬 חזרה לתפריט סרטים', 'mov_menu')]] } }).catch(() => {});
  });

  bot.on('message', async (ctx, next) => {
    const msg = ctx.message;
    if (!msg || ctx.from?.is_bot) return next();
    const text = (msg.text || msg.caption || '').trim();
    const isSlash = Boolean(msg.text && msg.text.trim().startsWith('/'));
    const uid = String(ctx.from.id);

    // 1. תגובת היוצר בפרטי לכתיבה חיה (חובת Reply בלבד)
    if (isCreator(ctx) && isPrivate(ctx) && !isSlash && msg.reply_to_message?.message_id) {
      const st = await getMoviesState();
      const targetUid = st.liveMsgMap[String(msg.reply_to_message.message_id)];
      if (targetUid) {
        const active = st.liveChats[targetUid];
        if (!active) return ctx.reply('⚠️ המשתמש כבר סגר את ה"כתיבה חיה", לכן ההודעה לא נשלחה.');
        const kb = { inline_keyboard: [[cb('🔴 סגור כתיבה חיה', 'mov_live_close')]] };
        if (msg.text) {
          await ctx.telegram.sendMessage(targetUid, `💬 *תשובה מיוצר הבוט:*\n\n${msg.text}`, { parse_mode: 'Markdown', reply_markup: kb })
            .catch(() => ctx.telegram.sendMessage(targetUid, `💬 תשובה מיוצר הבוט:\n\n${msg.text}`, { reply_markup: kb }));
        } else {
          await ctx.telegram.copyMessage(targetUid, ctx.chat.id, msg.message_id, { reply_markup: kb }).catch(() => {});
        }
        return ctx.reply(`✅ התשובה נשלחה אל ${active.name}.`);
      }
    }

    // 2. משתמש בפרטי: אשף הוספת סרט/סדרה, עריכת שם ליוצר או כתיבה חיה פעילה
    if (isPrivate(ctx) && !isSlash) {
      const st = await getMoviesState();
      const wiz = st.wizards[uid];

      if (isCreator(ctx) && wiz && wiz.step === 'admin_edit_title') {
        if (!msg.text || URL_REGEX.test(msg.text.trim())) {
          return showView(ctx, '⚠️ אנא כתוב שם חדש בטקסט (ללא קישור):', [[cb('❌ ביטול', 'mov_edit_cancel')]], false, false);
        }
        const newTitle = extractTitle(msg.text);
        if (!newTitle) {
          return showView(ctx, '⚠️ השם קצר מדי. כתוב שם חדש:', [[cb('❌ ביטול', 'mov_edit_cancel')]], false, false);
        }
        const item = st.items.find((i) => i.id === wiz.itemId);
        delete st.wizards[uid];
        if (!item) {
          await saveMoviesState(st);
          return showView(ctx, '❌ הפריט כבר לא נמצא במאגר.', [[cb('👑 חזרה לניהול מאגר', 'mov_admin_panel')]], false, false);
        }
        const oldTitle = item.title;
        item.title = newTitle;
        if (!item.content || item.content.trim() === oldTitle) item.content = newTitle;
        st.items = sortAlpha(st.items);
        await saveMoviesState(st);
        return showView(
          ctx,
          `✅ השם עודכן בהצלחה!\n\n• שם קודם: ${oldTitle}\n• שם חדש: ${newTitle}`,
          [[cb('✏️ ערוך שם נוסף', `mov_admin_edit_${wiz.page || 0}`)], [cb('👑 חזרה לניהול מאגר', 'mov_admin_panel')]],
          false,
          false
        );
      }

      if (isCreator(ctx) && wiz && wiz.step === 'admin_edit_pending_title') {
        if (!msg.text || URL_REGEX.test(msg.text.trim())) {
          return showView(ctx, '⚠️ אנא כתוב שם חדש בטקסט (ללא קישור):', [[cb('❌ ביטול', 'mov_edit_cancel')]], false, false);
        }
        const newTitle = extractTitle(msg.text);
        if (!newTitle) {
          return showView(ctx, '⚠️ השם קצר מדי. כתוב שם חדש:', [[cb('❌ ביטול', 'mov_edit_cancel')]], false, false);
        }
        const req = st.pending[wiz.reqId];
        delete st.wizards[uid];
        if (!req) {
          await saveMoviesState(st);
          return showView(ctx, '⚠️ הבקשה כבר טופלה.', [[cb('👑 חזרה לניהול מאגר', 'mov_admin_panel')]], false, false);
        }
        const oldTitle = req.title;
        req.title = newTitle;
        if (!req.content || req.content.trim() === oldTitle) req.content = newTitle;
        await saveMoviesState(st);
        await sendPendingToCreator(ctx, req);
        return ctx.reply(`✅ השם בבקשה עודכן ל-"${newTitle}". כרטיס האישור המעודכן נשלח מעל הודעה זו.`);
      }

      if (wiz && wiz.step === 'await_title' && wiz.draft) {
        if (!msg.text || URL_REGEX.test(msg.text.trim())) {
          return showView(ctx, '⚠️ אנא כתוב את *השם* של הסרט או הסדרה (בטקסט, ללא קישור):', [[cb('❌ ביטול', 'mov_sub_cancel')]], false);
        }
        const manualTitle = extractTitle(msg.text);
        if (!manualTitle) {
          return showView(ctx, '⚠️ השם קצר מדי. כתוב את שם הסרט או הסדרה:', [[cb('❌ ביטול', 'mov_sub_cancel')]], false, false);
        }
        const dup = findExactDuplicate(st.items, wiz.type, manualTitle);
        if (dup) {
          delete st.wizards[uid];
          await saveMoviesState(st);
          const dupMsg = wiz.type === 'series' ? '⚠️ הסדרה נמצאת כבר במאגר.' : '⚠️ הסרט נמצא כבר במאגר.';
          return showView(ctx, dupMsg, [[cb('👁️ צפה בפריט הקיים', `mov_view_${dup.id}`)], [cb('🎬 חזרה לתפריט סרטים', 'mov_menu')]], false, false);
        }
        const reqId = makeId();
        const byName = `${ctx.from.first_name || ''} ${ctx.from.last_name || ''}`.trim() || 'משתמש';
        const byTag = ctx.from.username ? `@${ctx.from.username}` : 'ללא';
        const draft = wiz.draft;
        const finalContent = draft.content
          ? (draft.content.includes(manualTitle) ? draft.content : `${manualTitle}\n${draft.content}`)
          : manualTitle;
        const req = {
          id: reqId,
          type: wiz.type,
          title: manualTitle,
          content: finalContent,
          photoFileId: draft.photoFileId || null,
          videoFileId: draft.videoFileId || null,
          documentFileId: draft.documentFileId || null,
          byUid: uid,
          byName,
          byTag,
          createdAt: Date.now()
        };
        st.pending[reqId] = req;
        delete st.wizards[uid];
        await saveMoviesState(st);
        await sendPendingToCreator(ctx, req);
        return showView(ctx, `✅ הבקשה עבור "${manualTitle}" נשלחה לאישור יוצר הבוט! נעדכן אותך מיד ברגע שתאושר.`, [[cb('🎬 חזרה לתפריט סרטים', 'mov_menu')]], false, false);
      }

      if (wiz && wiz.step === 'await_post') {
        const fmt = wiz.format || 'any';
        const videoFileId = msg.video?.file_id || null;
        const documentFileId = msg.document?.file_id || null;
        const photoFileId = Array.isArray(msg.photo) && msg.photo.length ? msg.photo[msg.photo.length - 1].file_id : null;
        const hasDrive = Boolean(text && DRIVE_REGEX.test(text));
        const hasUrl = Boolean(text && URL_REGEX.test(text));

        if (fmt === 'drive' && !hasDrive) {
          return showView(
            ctx,
            '⚠️ בחרת באפשרות "קישור דרייב". יש לשלוח הודעה עם קישור תקין של Google Drive (אפשר עם תמונה):',
            [[cb('🔙 בחר פורמט אחר', `mov_sub_type_${wiz.type}`), cb('❌ ביטול', 'mov_sub_cancel')]],
            false,
            false
          );
        }
        if (fmt === 'file' && !documentFileId) {
          return showView(
            ctx,
            '⚠️ בחרת באפשרות "קובץ". יש לשלוח קובץ סרט או סדרה (כמסמך/קובץ בטלגרם):',
            [[cb('🔙 בחר פורמט אחר', `mov_sub_type_${wiz.type}`), cb('❌ ביטול', 'mov_sub_cancel')]],
            false,
            false
          );
        }
        if (fmt === 'video' && !videoFileId) {
          return showView(
            ctx,
            '⚠️ בחרת באפשרות "צפייה ישירה". יש לשלוח סרטון וידאו ישירות בטלגרם:',
            [[cb('🔙 בחר פורמט אחר', `mov_sub_type_${wiz.type}`), cb('❌ ביטול', 'mov_sub_cancel')]],
            false,
            false
          );
        }
        if (fmt === 'any' && !videoFileId && !documentFileId && !hasUrl) {
          return showView(
            ctx,
            '⚠️ יש לשלוח קישור דרייב, קובץ סרט או סרטון צפייה ישירה:',
            [[cb('❌ ביטול', 'mov_sub_cancel')]],
            false,
            false
          );
        }

        const fileName = msg.video?.file_name || msg.document?.file_name || '';
        const title = extractTitle(text) || extractTitleFromFileName(fileName);

        if (!title) {
          st.wizards[uid] = {
            step: 'await_title',
            type: wiz.type,
            format: fmt,
            draft: { content: text, photoFileId, videoFileId, documentFileId }
          };
          await saveMoviesState(st);
          const w = wiz.type === 'series' ? 'הסדרה' : 'הסרט';
          return showView(
            ctx,
            `🏷️ לא זוהה שם ל${w} או לקובץ.\n\nכתוב לי עכשיו את השם המדויק של ${w} (לדוגמה: חליסה - 2024) כדי שאוסיף אותו לתפריט א-ב ואשלח לאישור היוצר:`,
            [[cb('❌ ביטול', 'mov_sub_cancel')]],
            false,
            false
          );
        }

        const dup = findExactDuplicate(st.items, wiz.type, title);
        if (dup) {
          delete st.wizards[uid];
          await saveMoviesState(st);
          const dupMsg = wiz.type === 'series' ? '⚠️ הסדרה נמצאת כבר במאגר.' : '⚠️ הסרט נמצא כבר במאגר.';
          return showView(ctx, dupMsg, [[cb('👁️ צפה בפריט הקיים', `mov_view_${dup.id}`)], [cb('🎬 חזרה לתפריט סרטים', 'mov_menu')]], false, false);
        }

        const reqId = makeId();
        const byName = `${ctx.from.first_name || ''} ${ctx.from.last_name || ''}`.trim() || 'משתמש';
        const byTag = ctx.from.username ? `@${ctx.from.username}` : 'ללא';
        const req = {
          id: reqId,
          type: wiz.type,
          title,
          content: text || title,
          photoFileId,
          videoFileId,
          documentFileId,
          byUid: uid,
          byName,
          byTag,
          createdAt: Date.now()
        };
        st.pending[reqId] = req;
        delete st.wizards[uid];
        await saveMoviesState(st);

        await sendPendingToCreator(ctx, req);
        return showView(ctx, `✅ הבקשה עבור "${title}" נשלחה לאישור יוצר הבוט! נעדכן אותך מיד ברגע שתאושר.`, [[cb('🎬 חזרה לתפריט סרטים', 'mov_menu')]], false, false);
      }

      if (!isCreator(ctx) && st.liveChats[uid]) {
        const s = st.liveChats[uid];
        const closeKb = { inline_keyboard: [[cb('🔴 סגור כתיבה חיה למשתמש זה', `mov_live_cclose_${uid}`)]] };
        let sent = null;
        if (msg.text) {
          sent = await ctx.telegram.sendMessage(CREATOR_ID, `💬 כתיבה חיה מ-${s.name} (${s.username}):\n\n${msg.text}\n\n↩️ השב (Reply) ישירות להודעה זו כדי לענות.`, { reply_markup: closeKb }).catch(() => null);
        } else {
          const info = await ctx.telegram.sendMessage(CREATOR_ID, `💬 כתיבה חיה מ-${s.name} (${s.username}) (מדיה למטה):\n↩️ השב (Reply) להודעה זו כדי לענות.`, { reply_markup: closeKb }).catch(() => null);
          const cp = await ctx.telegram.copyMessage(CREATOR_ID, ctx.chat.id, msg.message_id).catch(() => null);
          if (info?.message_id) st.liveMsgMap[String(info.message_id)] = uid;
          sent = cp ? { message_id: cp.message_id } : info;
        }
        if (sent?.message_id) {
          st.liveMsgMap[String(sent.message_id)] = uid;
          await saveMoviesState(st);
        }
        return;
      }
    }

    // 3. מנהל קבוצה שמגדיר מילת פתיחה חדשה
    if (isGroup(ctx) && msg.text && !isSlash) {
      const st = await getMoviesState();
      const wizKey = `${ctx.chat.id}:${uid}`;
      const pw = st.groupPrefixWiz[wizKey];
      if (pw) {
        delete st.groupPrefixWiz[wizKey];
        await saveMoviesState(st);
        if (Date.now() <= pw.expiresAt && (await isGroupAdmin(ctx))) {
          const newPfx = msg.text.trim().split(/\s+/)[0].slice(0, 20);
          const g = await getGroupData(ctx.chat.id);
          g.moviesPrefixWord = newPfx;
          g.moviesPrefixRequired = true;
          await saveGroupData(ctx.chat.id, g);
          const v = await buildGroupCfgView(ctx.chat.id);
          return showView(ctx, `✅ מילת הפתיחה עודכנה ל-"${newPfx}" והופעלה!\n\n${v.text}`, v.rows, false);
        }
      }
    }

    // 4. חיפוש סרטים וסדרות בהקלדה חופשית (בקבוצות ובפרטי)
    if (msg.text && !isSlash && text.length >= 2 && text.length <= 120) {
      let q = text;
      if (isGroup(ctx)) {
        const g = await getGroupData(ctx.chat.id);
        if (g.moviesPrefixRequired) {
          const pfx = String(g.moviesPrefixWord || 'סרט').trim();
          const lowT = text.toLowerCase(), lowP = pfx.toLowerCase();
          if (lowT.startsWith(`${lowP} `)) q = text.slice(pfx.length).trim();
          else if (pfx.length === 1 && lowT.startsWith(lowP) && text.length > 1) q = text.slice(1).trim();
          else return next();
        }
      }
      const st = await getMoviesState();
      if (!st.items.length) return next();
      const matches = findMatches(st.items, q);
      if (matches.length === 1) return sendMovieItem(ctx, matches[0]);
      if (matches.length > 1) {
        const rows = matches.slice(0, 10).map((it) => [cb(`${it.type === 'series' ? '📺' : '🎬'} ${it.title.slice(0, 40)}`, `mov_view_${it.id}`)]);
        return showView(ctx, `🔍 נמצאו ${matches.length} תוצאות עבור "${q}":`, rows, false, false);
      }
    }
    return next();
  });
}

registerMoviesCommands.startSubmitWizard = startSubmitWizard;
registerMoviesCommands.startLiveChat = startLiveChat;
registerMoviesCommands.buildMainMoviesMenu = buildMainMoviesMenu;
registerMoviesCommands.getMoviesState = getMoviesState;

module.exports = registerMoviesCommands;
