const fs = require('fs');
const { Telegraf } = require('telegraf');
const {
  getGroupData,
  saveGroupData,
  parseRichMessage,
  sendFormattedMessage
} = require('../commands/utils');
const registerUsersCommands = require('../commands/users');
const registerContentCommands = require('../commands/content');
const registerProtectionCommands = require('../commands/protection');
const registerInfoCommands = require('../commands/info');
const registerSystemCommands = require('../commands/system');
const registerAiCommands = require('../commands/ai');
const registerMoviesCommands = require('../commands/movies');
const registerI18n = require('../commands/i18n');

const token = process.env.BOT_TOKEN;
const bot = token ? new Telegraf(token) : null;
const CREATOR_ID = 1773089386;
const isCreator = (ctx) => Number(ctx.from?.id) === CREATOR_ID;
const STATE_FILE = '/tmp/owner_cloud_state.json';
const BOT_VERSION = registerSystemCommands.BOT_VERSION || '1.1.0.0v';
let memState = null;

const MAINTENANCE_MSG = 'אני כרגע בתחזוקה ושיפוצים🛠️ לפניות למתכנת: @Dov_Prince_the_movies';

function defaultState() {
  return {
    groups: {},
    users: {},
    wizards: {},
    globalBanned: [],
    maintenance: false,
    maintenanceCommands: [],
    liveChatTarget: null,
    lastVersion: null
  };
}

// שליחה חכמה לקבוצה/משתמש: מתקנת אוטומטית קו תחתון בפקודות ואם יש שגיאת Markdown שולחת כטקסט רגיל
async function safeSendRich(telegram, chatId, rawText) {
  const fixedText = String(rawText || '').replace(/([/@][a-zA-Z0-9_]+)/g, (m) => m.replace(/\\?_/g, '\\_'));
  const p = parseRichMessage(fixedText);
  try {
    return await telegram.sendMessage(chatId, p.text, p.extra);
  } catch (err) {
    const plain = parseRichMessage(rawText);
    const fallbackExtra = { disable_web_page_preview: true };
    if (plain.extra.reply_markup) fallbackExtra.reply_markup = plain.extra.reply_markup;
    return await telegram.sendMessage(chatId, plain.text, fallbackExtra);
  }
}

async function getState() {
  try {
    const redisData = await getGroupData('owner_global');
    if (redisData && (redisData.users || redisData.groups || redisData.wizards)) {
      memState = {
        groups: redisData.groups || {},
        users: redisData.users || {},
        wizards: redisData.wizards || {},
        globalBanned: redisData.globalBanned || [],
        maintenance: Boolean(redisData.maintenance),
        maintenanceCommands: Array.isArray(redisData.maintenanceCommands) ? redisData.maintenanceCommands : [],
        liveChatTarget: redisData.liveChatTarget || null,
        lastVersion: redisData.lastVersion || null
      };
      return memState;
    }
  } catch (e) {}

  if (memState) return memState;
  try {
    if (fs.existsSync(STATE_FILE)) {
      memState = { ...defaultState(), ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
      return memState;
    }
  } catch (e) {}

  if (bot) {
    try {
      const cmds = await bot.telegram.callApi('getMyCommands', {
        scope: { type: 'chat', chat_id: CREATOR_ID },
        language_code: 'zu'
      });
      if (Array.isArray(cmds) && cmds.length > 0) {
        const b64 = cmds.map((c) => c.description).join('');
        const parsed = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
        memState = { ...defaultState(), ...parsed };
        await saveGroupData('owner_global', memState);
        return memState;
      }
    } catch (e) {}
  }

  memState = defaultState();
  return memState;
}

async function saveState(state) {
  memState = state;
  try { await saveGroupData('owner_global', state); } catch (e) {}
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(state), 'utf8'); } catch (e) {}

  if (bot) {
    try {
      const b64 = Buffer.from(JSON.stringify(state), 'utf8').toString('base64');
      const chunks = (b64.match(/.{1,250}/g) || []).slice(0, 95);
      const commands = chunks.map((chunk, i) => ({ command: `d_${i}`, description: chunk }));
      await bot.telegram.callApi('setMyCommands', {
        commands,
        scope: { type: 'chat', chat_id: CREATOR_ID },
        language_code: 'zu'
      });
    } catch (e) {}
  }
}

async function scanRealtime(telegram, state) {
  const today = new Date().toISOString().slice(0, 10);
  for (const gid of Object.keys(state.groups)) {
    try {
      const chat = await telegram.getChat(gid);
      const count = await telegram.getChatMembersCount(gid).catch(() => state.groups[gid].membersCount || '?');
      state.groups[gid] = {
        ...state.groups[gid],
        id: chat.id,
        title: chat.title || state.groups[gid].title || 'קבוצה',
        membersCount: count
      };
      const admins = await telegram.getChatAdministrators(gid).catch(() => []);
      for (const a of admins) {
        if (a.user && !a.user.is_bot) {
          const uid = String(a.user.id);
          const prev = state.users[uid] || {};
          state.users[uid] = {
            id: a.user.id,
            name: `${a.user.first_name || ''} ${a.user.last_name || ''}`.trim() || 'משתמש',
            username: a.user.username ? `@${a.user.username}` : 'ללא',
            lastSeen: prev.lastSeen || today
          };
        }
      }
    } catch (e) {}
  }
  await saveState(state);
}

async function getLink(tg, cid) {
  try {
    const c = await tg.getChat(cid);
    if (c.username) return `https://t.me/${c.username}`;
    if (c.invite_link) return c.invite_link;
  } catch (e) {}
  try {
    const r = await tg.createChatInviteLink(cid, { name: 'Owner' });
    if (r?.invite_link) return r.invite_link;
  } catch (e) {}
  try { return await tg.exportChatInviteLink(cid); } catch (e) { return null; }
}

function buildOwnerPanel(s) {
  const today = new Date().toISOString().slice(0, 10);
  const uList = Object.values(s.users);
  const todayU = uList.filter((u) => u.lastSeen === today).length;
  const mBtn = s.maintenance ? '🟢 כבה מצב תחזוקה' : '🔴 הפעל מצב תחזוקה';

  const text =
    `👑 פאנל שליטה ראשי – יוצר הבוט\n` +
    `🔖 גרסה נוכחית: עדכון ${BOT_VERSION}\n\n` +
    `• קבוצות: ${Object.keys(s.groups).length}\n` +
    `• סה"כ משתמשים: ${uList.length} (היום: ${todayU})\n` +
    `• כתיבה חיה: ${s.liveChatTarget || 'כבוי'}\n` +
    `• תחזוקה מלאה: ${s.maintenance ? 'פעיל 🔴' : 'כבוי 🟢'}
` +
    `• פקודות בתחזוקה: ${(s.maintenanceCommands || []).length ? (s.maintenanceCommands || []).map((c) => '/' + c).join(', ') : 'אין'}`;

  const mcCount = (s.maintenanceCommands || []).length;
  const reply_markup = {
    inline_keyboard: [
      [{ text: '📋 כל הפקודות של הבוט (מה לכתוב ומה ישיב)', callback_data: 'cexp_page_0' }],
      [{ text: '🔄 סרוק ועדכן נתונים בזמן אמת', callback_data: 'own_refresh' }],
      [{ text: '📣 שליחת הודעה לכולם (כולל קבוצות)', callback_data: 'own_bcast_all' }],
      [{ text: '✉️ שליחת הודעה לכל משתמשי הבוט (בפרטי)', callback_data: 'own_bcast_users' }],
      [{ text: `🚀 שלח הודעת עדכון ${BOT_VERSION} לכולם`, callback_data: 'own_announce_ver' }],
      [{ text: '🏢 רשימת קבוצות וקישורים', callback_data: 'own_groups' }, { text: '👥 משתמשי הבוט', callback_data: 'own_users' }],
      [{ text: '💬 כתיבה חיה לקבוצה', callback_data: 'own_groups' }, { text: '🛑 עצור כתיבה חיה', callback_data: 'own_livechat_stop' }],
      [{ text: mBtn, callback_data: 'own_toggle_maint' }, { text: `🛠️ תחזוקה לפקודות (${mcCount})`, callback_data: 'own_maint_cmds' }],
      [{ text: '📖 מדריך פקודות יוצר', callback_data: 'own_help' }]
    ]
  };
  return { text, reply_markup };
}

function buildMaintCmdsPanel(s) {
  const cmds = Array.isArray(s.maintenanceCommands) ? s.maintenanceCommands : [];
  const listTxt = cmds.length
    ? cmds.map((c, i) => `${i + 1}. \`/${c}\``).join('\n')
    : 'אין כרגע פקודות ספציפיות בתחזוקה.';
  const text =
    `🛠️ *ניהול תחזוקה לפקודות ספציפיות*\n` +
    `📌 *תחזוקה מלאה לבוט:* ${s.maintenance ? 'פעילה 🔴' : 'כבויה 🟢'}\n\n` +
    `📋 *פקודות שנמצאות כרגע בתחזוקה (${cmds.length}):*\n${listTxt}\n\n` +
    `💡 ניתן להוסיף כמה פקודות שתרצה בלי להשפיע על שאר הבוט, או להשתמש בפקודה \`/owner_maint_cmd add ban mute\`.`;
  const rows = [
    [{ text: '➕ הוסף פקודות לתחזוקה', callback_data: 'own_maint_cmd_add' }]
  ];
  for (const c of cmds.slice(0, 15)) {
    rows.push([{ text: `🔓 הסר /${c} מתחזוקה`, callback_data: `own_maint_cmd_del_${c}` }]);
  }
  if (cmds.length) {
    rows.push([{ text: '🧹 שחרר את כל הפקודות מתחזוקה', callback_data: 'own_maint_cmd_clear' }]);
  }
  rows.push([{ text: '👑 חזרה לפאנל היוצר', callback_data: 'own_panel' }]);
  return { text, reply_markup: { inline_keyboard: rows } };
}

const WIZARD_STEP1_TEXT =
  '💡 *הצעה לשיפור / הוספת פקודה*\n\n' +
  'איזו מילה או פקודה תרצה שתוסיף? (למשל: /rules)';

const WIZARD_CANCEL_KB = {
  inline_keyboard: [[{ text: '❌ ביטול', callback_data: 'reqcmd_cancel' }]]
};

const OWNER_BCAST_CANCEL_KB = {
  inline_keyboard: [[{ text: '❌ ביטול וחזרה לפאנל היוצר', callback_data: 'own_bcast_cancel' }]]
};

// מקלדת חזרה לתפריט – רק כפתור "🔙 חזרה"
const BACK_TO_MENU_KB = {
  inline_keyboard: [[{ text: '🔙 חזרה', callback_data: 'help_main' }]]
};

// מקלדת בחירת כוכבים לדירוג הבוט
const RATE_STARS_KB = {
  inline_keyboard: [
    [
      { text: '1⭐', callback_data: 'rate_stars_1' },
      { text: '2⭐', callback_data: 'rate_stars_2' },
      { text: '3⭐', callback_data: 'rate_stars_3' },
      { text: '4⭐', callback_data: 'rate_stars_4' },
      { text: '5⭐', callback_data: 'rate_stars_5' }
    ],
    [{ text: '🔙 חזרה', callback_data: 'help_main' }]
  ]
};

// מקלדת לשלב הפידבק אחרי בחירת כוכבים – עם כפתור "⏭️ דילוג"
const RATE_FEEDBACK_KB = {
  inline_keyboard: [
    [{ text: '⏭️ דילוג (שלח דירוג ללא פידבק)', callback_data: 'rate_skip' }],
    [{ text: '❌ ביטול', callback_data: 'reqcmd_cancel' }]
  ]
};

function getMainMenuText() {
  return registerSystemCommands.MAIN_MENU_TEXT || `שלום! 👋\nאני בוט מתקדם לניהול והגנה על קבוצות.\n🔖 *גרסה נוכחית:* עדכון ${BOT_VERSION}`;
}

function getMainMenuKeyboard() {
  return registerSystemCommands.getHelpKeyboard();
}

async function broadcastVersionUpdate(telegram, state) {
  const msg = registerSystemCommands.CHANGELOG_TEXT || `🚀 *עדכון ${BOT_VERSION}* עלה לאוויר!`;
  let gc = 0, uc = 0;
  for (const gid of Object.keys(state.groups)) { try { await safeSendRich(telegram, gid, msg); gc++; } catch (e) {} }
  for (const uid of Object.keys(state.users)) { try { await safeSendRich(telegram, uid, msg); uc++; } catch (e) {} }
  return { gc, uc };
}

if (bot) {
  bot.use(async (ctx, next) => {
    try {
      const s = await getState();
      const today = new Date().toISOString().slice(0, 10);
      let chg = false;

      if (ctx.from && !ctx.from.is_bot) {
        const uid = String(ctx.from.id);
        if (s.globalBanned.includes(uid) && !isCreator(ctx)) {
          if (ctx.chat && ctx.chat.type !== 'private') {
            await ctx.telegram.banChatMember(ctx.chat.id, ctx.from.id).catch(() => {});
          }
          return;
        }
        s.users[uid] = {
          id: ctx.from.id,
          name: `${ctx.from.first_name || ''} ${ctx.from.last_name || ''}`.trim() || 'משתמש',
          username: ctx.from.username ? `@${ctx.from.username}` : 'ללא',
          lastSeen: today
        };
        chg = true;
      }

      if (ctx.chat && ['group', 'supergroup'].includes(ctx.chat.type)) {
        const gid = String(ctx.chat.id);
        s.groups[gid] = { ...(s.groups[gid] || {}), id: ctx.chat.id, title: ctx.chat.title || 'קבוצה' };
        chg = true;
      }

      if (s.lastVersion !== BOT_VERSION) {
        s.lastVersion = BOT_VERSION;
        await saveState(s);
        await broadcastVersionUpdate(ctx.telegram, s);
      } else if (chg) {
        await saveState(s);
      }

      // תיעוד אוטומטי של חברי קבוצה לצורך פקודת התיוג של היוצר (/tagall)
      if (ctx.chat && ['group', 'supergroup'].includes(ctx.chat.type) && ctx.from && !ctx.from.is_bot) {
        try {
          const gMemData = await getGroupData(ctx.chat.id);
          gMemData.knownMembers = gMemData.knownMembers && typeof gMemData.knownMembers === 'object' ? gMemData.knownMembers : {};
          const mUid = String(ctx.from.id);
          const mName = `${ctx.from.first_name || ''} ${ctx.from.last_name || ''}`.trim() || 'חבר';
          const mUser = ctx.from.username || '';
          const prevM = gMemData.knownMembers[mUid];
          if (!prevM || prevM.name !== mName || prevM.username !== mUser) {
            gMemData.knownMembers[mUid] = { id: ctx.from.id, name: mName, username: mUser };
            await saveGroupData(ctx.chat.id, gMemData);
          }
        } catch (e) {}
      }

      const uid = ctx.from ? String(ctx.from.id) : null;
      const text = ctx.message?.text?.trim();
      const isPrivate = ctx.chat?.type === 'private';
      const wiz = isPrivate && uid ? s.wizards[uid] : null;
      const cmd = text ? text.split(/\s+/)[0].split('@')[0].toLowerCase() : '';

      // מצב תחזוקה מלאה לכל הבוט
      if (s.maintenance && !isCreator(ctx)) {
        if (cmd.startsWith('/')) {
          return await ctx.reply(MAINTENANCE_MSG);
        }
        if (ctx.callbackQuery) {
          await ctx.answerCbQuery(MAINTENANCE_MSG, { show_alert: true }).catch(() => {});
          return;
        }
        return;
      }

      // מצב תחזוקה לפקודות ספציפיות בלבד
      if (!isCreator(ctx) && cmd.startsWith('/')) {
        const cleanCmd = cmd.replace(/^\//, '');
        if (Array.isArray(s.maintenanceCommands) && s.maintenanceCommands.includes(cleanCmd)) {
          return await ctx.reply(MAINTENANCE_MSG);
        }
      }

      if (isPrivate && cmd === '/cancel') {
        if (wiz) {
          delete s.wizards[uid];
          await saveState(s);
          return await ctx.reply('❌ התהליך בוטל.', { reply_markup: BACK_TO_MENU_KB });
        }
        return await ctx.reply('אין תהליך פעיל לביטול.', { reply_markup: BACK_TO_MENU_KB });
      }

      if (wiz && (cmd.startsWith('/owner') || ['/god', '/start', '/help', '/broadcast', '/broadcast_users', '/request_command'].includes(cmd))) {
        delete s.wizards[uid];
        await saveState(s);
        return next();
      }

      if (isPrivate && wiz && text) {
        if (isCreator(ctx) && wiz.step === 'owner_bcast_all') {
          delete s.wizards[uid];
          await saveState(s);
          let gc = 0, uc = 0;
          for (const gid of Object.keys(s.groups)) { try { await safeSendRich(ctx.telegram, gid, text); gc++; } catch (e) {} }
          for (const u of Object.keys(s.users)) { try { await safeSendRich(ctx.telegram, u, text); uc++; } catch (e) {} }
          return await ctx.reply(`📣 ההודעה נשלחה בהצלחה ל-${gc} קבוצות ו-${uc} משתמשים!`);
        }

        if (isCreator(ctx) && wiz.step === 'owner_bcast_users') {
          delete s.wizards[uid];
          await saveState(s);
          let uc = 0;
          for (const u of Object.keys(s.users)) { try { await safeSendRich(ctx.telegram, u, text); uc++; } catch (e) {} }
          return await ctx.reply(`✉️ ההודעה נשלחה בפרטי ל-${uc} משתמשי הבוט!`);
        }

        if (isCreator(ctx) && wiz.step === 'owner_maint_cmd_add') {
          delete s.wizards[uid];
          const toAdd = text.split(/[\s,]+/).map((x) => x.replace(/^\//, '').trim().toLowerCase()).filter(Boolean);
          s.maintenanceCommands = Array.isArray(s.maintenanceCommands) ? s.maintenanceCommands : [];
          for (const c of toAdd) {
            if (!s.maintenanceCommands.includes(c)) s.maintenanceCommands.push(c);
          }
          await saveState(s);
          const mp = buildMaintCmdsPanel(s);
          return await ctx.reply(`✅ נוספו לתחזוקה: ${toAdd.map((c) => '/' + c).join(', ')}\n\n${mp.text}`, {
            parse_mode: 'Markdown',
            reply_markup: mp.reply_markup
          });
        }

        // שלב כתיבת הפידבק בדירוג הבוט
        if (wiz.step === 'rate_feedback') {
          const stars = wiz.stars || 5;
          delete s.wizards[uid];
          await saveState(s);
          const uName = ctx.from.first_name || 'משתמש';
          const uTag = ctx.from.username ? `@${ctx.from.username}` : 'ללא';
          await ctx.telegram.sendMessage(
            CREATOR_ID,
            `⭐ דירוג ופידבק חדש לבוט!\n👤 מאת: ${uName} (${uTag})\n🆔 ID: ${uid}\n🌟 דירוג: ${'⭐'.repeat(stars)} (${stars}/5)\n💬 פידבק:\n${text}`
          ).catch(() => {});
          return await ctx.reply(`🙏 תודה רבה על הדירוג (${stars}⭐) והפידבק שלך! ההודעה הועברה ליוצר הבוט.`, {
            reply_markup: BACK_TO_MENU_KB
          });
        }

        if (wiz.step === 1) {
          s.wizards[uid] = { step: 2, cmd: text };
          await saveState(s);
          return await ctx.reply('מה הבוט צריך לענות כשמישהו יכתוב את זה?', { reply_markup: WIZARD_CANCEL_KB });
        }
        if (wiz.step === 2) {
          const reqCmd = wiz.cmd;
          delete s.wizards[uid];
          await saveState(s);
          const uName = ctx.from.first_name || 'משתמש';
          const uTag = ctx.from.username ? `@${ctx.from.username}` : 'ללא';
          await ctx.telegram.sendMessage(
            CREATOR_ID,
            `📩 הצעה חדשה לשיפור / פקודה:\n👤 מאת: ${uName} (${uTag})\n🆔 ID: ${uid}\n⌨️ פקודה/נושא: ${reqCmd}\n💬 תוכן ההצעה:\n${text}`,
            {
              reply_markup: {
                inline_keyboard: [[
                  { text: '✅ לאשר', callback_data: `reqcmd_approve_${uid}` },
                  { text: '❌ לדחות', callback_data: `reqcmd_reject_${uid}` }
                ]]
              }
            }
          );
          return await ctx.reply('בקשתך נשלחה לאישור היוצר, נעדכן אותך בקרוב', { reply_markup: BACK_TO_MENU_KB });
        }
      }
      if (isCreator(ctx) && isPrivate && s.liveChatTarget && text && !cmd.startsWith('/owner') && !['/god', '/start', '/help', '/cancel', '/broadcast', '/broadcast_users', '/request_command'].includes(cmd)) {
        try {
          await safeSendRich(ctx.telegram, s.liveChatTarget, text);
          return await ctx.reply(`✅ נשלח לקבוצה (${s.liveChatTarget}). לעצירה: /owner_stop`);
        } catch (err) {
          return await ctx.reply(`❌ שגיאה בשליחה לקבוצה (${s.liveChatTarget}): ${err.description || err.message}`);
        }
      }
    } catch (e) {}
    return next();
  });

  bot.command(['owner', 'god'], async (ctx) => {
    if (!isCreator(ctx)) return;
    const s = await getState();
    await scanRealtime(ctx.telegram, s);
    const panel = buildOwnerPanel(s);
    await ctx.reply(panel.text, { reply_markup: panel.reply_markup });
  });
  async function showGroups(ctx) {
    const s = await getState();
    await scanRealtime(ctx.telegram, s);
    const groups = Object.values(s.groups);
    if (!groups.length) return ctx.reply('📭 שלח הודעה אחת בתוך הקבוצה שבה הבוט נמצא כדי שהבוט יסרוק וישמור אותה לתמיד.');
    const btns = [];
    let txt = `🏢 קבוצות שבהן הבוט נמצא (${groups.length}):\n\n`;
    for (const g of groups.slice(0, 15)) {
      txt += `• ${g.title} | ID: ${g.id} | חברים: ${g.membersCount || '?'}\n`;
      btns.push([
        { text: `🔗 קישור: ${g.title.slice(0, 9)}`, callback_data: `own_link_${g.id}` },
        { text: '💬 כתוב', callback_data: `own_chat_${g.id}` },
        { text: '🕵️ מידע', callback_data: `own_spy_${g.id}` }
      ]);
    }
    await ctx.reply(txt, { reply_markup: { inline_keyboard: btns } });
  }

  async function showUsers(ctx) {
    const s = await getState();
    await scanRealtime(ctx.telegram, s);
    const today = new Date().toISOString().slice(0, 10);
    const uList = Object.values(s.users);
    const todayC = uList.filter((u) => u.lastSeen === today).length;
    const rows = uList.slice(-35).reverse().map((u, i) => `${i + 1}. ${u.name} (${u.username}) – ${u.id} ${u.lastSeen === today ? '🟢' : ''}`).join('\n');
    await ctx.reply(`👥 משתמשים: סה"כ ${uList.length} | היום: ${todayC} | קבוצות: ${Object.keys(s.groups).length}\n\n${rows || 'אין'}`);
  }

  bot.command('owner_groups', async (ctx) => { if (isCreator(ctx)) await showGroups(ctx); });
  bot.command('owner_users', async (ctx) => { if (isCreator(ctx)) await showUsers(ctx); });

  bot.command('owner_link', async (ctx) => {
    if (!isCreator(ctx)) return;
    const cid = (ctx.message.text || '').trim().split(/\s+/)[1];
    if (!cid) return ctx.reply('שימוש: /owner_link [ChatID]');
    const link = await getLink(ctx.telegram, cid);
    await ctx.reply(link ? `🔗 קישור:\n${link}` : '⚠️ אין לבוט הרשאת קישור בקבוצה זו.');
  });

  bot.command('owner_chat', async (ctx) => {
    if (!isCreator(ctx)) return;
    const cid = (ctx.message.text || '').trim().split(/\s+/)[1];
    if (!cid) return ctx.reply('שימוש: /owner_chat [ChatID]');
    const s = await getState();
    s.liveChatTarget = cid;
    await saveState(s);
    await ctx.reply(`🎙️ כתיבה חיה הופעלה לקבוצה ${cid}! כל הודעה רגילה שתכתוב לי כאן בפרטי תישלח בשם הבוט לקבוצה. לעצירה: /owner_stop`);
  });

  bot.command('owner_stop', async (ctx) => {
    if (!isCreator(ctx)) return;
    const s = await getState();
    s.liveChatTarget = null;
    await saveState(s);
    await ctx.reply('🛑 כתיבה חיה הופסקה.');
  });

  bot.command('owner_say', async (ctx) => {
    if (!isCreator(ctx)) return;
    const cid = (ctx.message.text || '').trim().split(/\s+/)[1];
    const msg = (ctx.message.text || '').replace(/^\/owner_say(@\S+)?\s+\S+\s*/i, '');
    if (!cid || !msg) return ctx.reply('שימוש: /owner_say [ChatID] [הודעה]');
    try {
      await safeSendRich(ctx.telegram, cid, msg);
      await ctx.reply(`✅ נשלח לקבוצה ${cid}!`);
    } catch (e) { await ctx.reply(`❌ ${e.message}`); }
  });

  bot.command('owner_pin', async (ctx) => {
    if (!isCreator(ctx)) return;
    const cid = (ctx.message.text || '').trim().split(/\s+/)[1];
    const msg = (ctx.message.text || '').replace(/^\/owner_pin(@\S+)?\s+\S+\s*/i, '');
    if (!cid || !msg) return ctx.reply('שימוש: /owner_pin [ChatID] [הודעה]');
    try {
      const sent = await safeSendRich(ctx.telegram, cid, msg);
      await ctx.telegram.pinChatMessage(cid, sent.message_id).catch(() => {});
      await ctx.reply(`📌 נשלח וננעץ בקבוצה ${cid}!`);
    } catch (e) { await ctx.reply(`❌ ${e.message}`); }
  });

  bot.command(['broadcast', 'owner_sendall'], async (ctx) => {
    if (!isCreator(ctx)) return;
    const msg = (ctx.message.text || '').replace(/^\/(broadcast|owner_sendall)(@\S+)?\s*/i, '');
    if (!msg) return ctx.reply('שימוש: /broadcast [הודעה לכולם כולל קבוצות]');
    const s = await getState();
    let gc = 0, uc = 0;
    for (const gid of Object.keys(s.groups)) { try { await safeSendRich(ctx.telegram, gid, msg); gc++; } catch (e) {} }
    for (const uid of Object.keys(s.users)) { try { await safeSendRich(ctx.telegram, uid, msg); uc++; } catch (e) {} }
    await ctx.reply(`📣 שודר ל-${gc} קבוצות ו-${uc} משתמשים.`);
  });

  bot.command(['broadcast_users', 'owner_sendusers'], async (ctx) => {
    if (!isCreator(ctx)) return;
    const msg = (ctx.message.text || '').replace(/^\/(broadcast_users|owner_sendusers)(@\S+)?\s*/i, '');
    if (!msg) return ctx.reply('שימוש: /broadcast_users [הודעה לכל המשתמשים בפרטי]');
    const s = await getState();
    let uc = 0;
    for (const uid of Object.keys(s.users)) { try { await safeSendRich(ctx.telegram, uid, msg); uc++; } catch (e) {} }
    await ctx.reply(`✉️ נשלח בפרטי ל-${uc} משתמשי הבוט.`);
  });

  bot.command('owner_dm', async (ctx) => {
    if (!isCreator(ctx)) return;
    const uid = (ctx.message.text || '').trim().split(/\s+/)[1];
    const msg = (ctx.message.text || '').replace(/^\/owner_dm(@\S+)?\s+\S+\s*/i, '');
    if (!uid || !msg) return ctx.reply('שימוש: /owner_dm [UserID] [הודעה]');
    try {
      await safeSendRich(ctx.telegram, uid, msg);
      await ctx.reply(`✉️ נשלח למשתמש ${uid}!`);
    } catch (e) { await ctx.reply(`❌ ${e.message}`); }
  });

  bot.command('owner_leave', async (ctx) => {
    if (!isCreator(ctx)) return;
    const cid = (ctx.message.text || '').trim().split(/\s+/)[1];
    if (!cid) return ctx.reply('שימוש: /owner_leave [ChatID]');
    try {
      await ctx.telegram.leaveChat(cid);
      const s = await getState();
      delete s.groups[String(cid)];
      await saveState(s);
      await ctx.reply(`👋 הבוט עזב את ${cid}.`);
    } catch (e) { await ctx.reply(`❌ ${e.message}`); }
  });

  bot.command('owner_globalban', async (ctx) => {
    if (!isCreator(ctx)) return;
    const uid = (ctx.message.text || '').trim().split(/\s+/)[1];
    if (!uid) return ctx.reply('שימוש: /owner_globalban [UserID]');
    const s = await getState();
    if (!s.globalBanned.includes(String(uid))) s.globalBanned.push(String(uid));
    await saveState(s);
    let c = 0;
    for (const gid of Object.keys(s.groups)) { try { await ctx.telegram.banChatMember(gid, Number(uid)); c++; } catch (e) {} }
    await ctx.reply(`⚡ ${uid} נחסם ב-${c} קבוצות!`);
  });

  bot.command('owner_unglobalban', async (ctx) => {
    if (!isCreator(ctx)) return;
    const uid = (ctx.message.text || '').trim().split(/\s+/)[1];
    if (!uid) return ctx.reply('שימוש: /owner_unglobalban [UserID]');
    const s = await getState();
    s.globalBanned = s.globalBanned.filter((id) => id !== String(uid));
    await saveState(s);
    for (const gid of Object.keys(s.groups)) { try { await ctx.telegram.unbanChatMember(gid, Number(uid), { only_if_banned: true }); } catch (e) {} }
    await ctx.reply(`✅ החסימה הגלובלית של ${uid} הוסרה.`);
  });

  // פקודת יוצר הבוט לתיוג כל המשתתפים בקבוצה
  bot.command(['tagall', 'owner_tagall'], async (ctx) => {
    if (!isCreator(ctx)) return;
    if (!ctx.chat || !['group', 'supergroup'].includes(ctx.chat.type)) {
      return ctx.reply('⚠️ יש להריץ את הפקודה /tagall בתוך קבוצה.');
    }
    const cid = ctx.chat.id;
    const customMsg = (ctx.message.text || '').replace(/^\/(tagall|owner_tagall)(@\S+)?\s*/i, '').trim();
    const membersMap = new Map();

    // 1. מנהלי הקבוצה בזמן אמת מטלגרם
    const admins = await ctx.telegram.getChatAdministrators(cid).catch(() => []);
    for (const a of admins) {
      if (a?.user && !a.user.is_bot) {
        membersMap.set(String(a.user.id), {
          id: a.user.id,
          name: `${a.user.first_name || ''} ${a.user.last_name || ''}`.trim() || 'חבר'
        });
      }
    }

    // 2. כל חברי הקבוצה שתועדו בקבוצה (knownMembers + userStats)
    const gData = await getGroupData(cid);
    for (const [k, v] of Object.entries(gData.knownMembers || {})) {
      if (v && v.id && !membersMap.has(String(k))) {
        membersMap.set(String(k), { id: v.id, name: v.name || 'חבר' });
      }
    }
    for (const [k, v] of Object.entries(gData.adv?.userStats || {})) {
      if (k && /^\d+$/.test(String(k)) && !membersMap.has(String(k))) {
        membersMap.set(String(k), { id: Number(k), name: v?.name || 'חבר' });
      }
    }

    const allMembers = Array.from(membersMap.values());
    if (!allMembers.length) {
      return ctx.reply('📭 לא נמצאו עדיין משתתפים מתועדים בקבוצה לתיוג.');
    }

    const escHtml = (str) => String(str || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const header = customMsg ? `📣 <b>${escHtml(customMsg)}</b>\n\n` : `📣 <b>קריאה לכל חברי הקבוצה (${allMembers.length}):</b>\n\n`;
    const chunkSize = 8;
    for (let i = 0; i < allMembers.length; i += chunkSize) {
      const slice = allMembers.slice(i, i + chunkSize);
      const mentions = slice.map((m) => `<a href="tg://user?id=${m.id}">${escHtml(m.name)}</a>`).join(' • ');
      const body = i === 0 ? `${header}${mentions}` : mentions;
      await ctx.telegram.sendMessage(cid, body, { parse_mode: 'HTML', disable_web_page_preview: true }).catch(() => {});
      if (i + chunkSize < allMembers.length) {
        await new Promise((r) => setTimeout(r, 350));
      }
    }
  });

  // פקודת יוצר לניהול תחזוקה לפקודות ספציפיות
  bot.command(['owner_maint_cmd', 'maint_cmd'], async (ctx) => {
    if (!isCreator(ctx)) return;
    const parts = (ctx.message.text || '').trim().split(/\s+/).slice(1);
    const s = await getState();
    s.maintenanceCommands = Array.isArray(s.maintenanceCommands) ? s.maintenanceCommands : [];

    if (!parts.length || parts[0].toLowerCase() === 'list') {
      const mp = buildMaintCmdsPanel(s);
      return ctx.reply(mp.text, { parse_mode: 'Markdown', reply_markup: mp.reply_markup });
    }

    const sub = parts[0].toLowerCase();
    if (sub === 'clear') {
      s.maintenanceCommands = [];
      await saveState(s);
      return ctx.reply('🧹 כל הפקודות שוחררו ממצב תחזוקה.');
    }
    if (sub === 'remove' || sub === 'del' || sub === 'rm') {
      const toRem = parts.slice(1).map((x) => x.replace(/^\//, '').toLowerCase()).filter(Boolean);
      s.maintenanceCommands = s.maintenanceCommands.filter((c) => !toRem.includes(c));
      await saveState(s);
      return ctx.reply(`🔓 הוסרו מתחזוקה: ${toRem.map((c) => '/' + c).join(', ') || 'כלום'}`);
    }
    const rawTargets = sub === 'add' ? parts.slice(1) : parts;
    const toAdd = rawTargets.map((x) => x.replace(/^\//, '').toLowerCase()).filter(Boolean);
    for (const c of toAdd) {
      if (!s.maintenanceCommands.includes(c)) s.maintenanceCommands.push(c);
    }
    await saveState(s);
    return ctx.reply(`🛠️ הפקודות הבאות הוכנסו לתחזוקה: ${toAdd.map((c) => '/' + c).join(', ')}\nכל משתמש שיפעיל אותן יקבל את הודעת התחזוקה.`);
  });

  bot.action(/^own_(.+)$/, async (ctx) => {
    if (!isCreator(ctx)) return;
    const act = ctx.match[1];
    await ctx.answerCbQuery().catch(() => {});
    if (act === 'panel') {
      const s = await getState();
      const panel = buildOwnerPanel(s);
      return ctx.editMessageText(panel.text, { reply_markup: panel.reply_markup }).catch(() => ctx.reply(panel.text, { reply_markup: panel.reply_markup }));
    }
    if (act === 'refresh') {
      const s = await getState();
      await scanRealtime(ctx.telegram, s);
      const panel = buildOwnerPanel(s);
      return ctx.editMessageText(panel.text, { reply_markup: panel.reply_markup }).catch(() => ctx.reply(panel.text, { reply_markup: panel.reply_markup }));
    }
    if (act === 'bcast_all') {
      const s = await getState();
      s.wizards[String(ctx.from.id)] = { step: 'owner_bcast_all' };
      await saveState(s);
      const txt = '📣 *שליחת הודעה לכולם (כולל קבוצות ומשתמשים)*\n\nכתוב עכשיו את ההודעה שתרצה לשלוח לכולם:';
      return ctx.editMessageText(txt, { parse_mode: 'Markdown', reply_markup: OWNER_BCAST_CANCEL_KB }).catch(() => ctx.reply(txt, { parse_mode: 'Markdown', reply_markup: OWNER_BCAST_CANCEL_KB }));
    }
    if (act === 'bcast_users') {
      const s = await getState();
      s.wizards[String(ctx.from.id)] = { step: 'owner_bcast_users' };
      await saveState(s);
      const txt = '✉️ *שליחת הודעה לכל משתמשי הבוט (בפרטי בלבד)*\n\nכתוב עכשיו את ההודעה שתרצה לשלוח לכל המשתמשים בפרטי:';
      return ctx.editMessageText(txt, { parse_mode: 'Markdown', reply_markup: OWNER_BCAST_CANCEL_KB }).catch(() => ctx.reply(txt, { parse_mode: 'Markdown', reply_markup: OWNER_BCAST_CANCEL_KB }));
    }
    if (act === 'bcast_cancel') {
      const s = await getState();
      delete s.wizards[String(ctx.from.id)];
      await saveState(s);
      const panel = buildOwnerPanel(s);
      return ctx.editMessageText(panel.text, { reply_markup: panel.reply_markup }).catch(() => ctx.reply(panel.text, { reply_markup: panel.reply_markup }));
    }
    if (act === 'announce_ver') {
      const s = await getState();
      s.lastVersion = BOT_VERSION;
      await saveState(s);
      const { gc, uc } = await broadcastVersionUpdate(ctx.telegram, s);
      return ctx.reply(`🚀 הודעת עדכון ${BOT_VERSION} נשלחה ל-${gc} קבוצות ו-${uc} משתמשים!`);
    }
    if (act === 'groups') return showGroups(ctx);
    if (act === 'users') return showUsers(ctx);
    if (act === 'livechat_stop') {
      const s = await getState();
      s.liveChatTarget = null;
      await saveState(s);
      const panel = buildOwnerPanel(s);
      await ctx.editMessageText(panel.text, { reply_markup: panel.reply_markup }).catch(() => {});
      return ctx.reply('🛑 כתיבה חיה הופסקה.');
    }
    if (act === 'toggle_maint') {
      const s = await getState();
      s.maintenance = !s.maintenance;
      await saveState(s);
      const panel = buildOwnerPanel(s);
      await ctx.editMessageText(panel.text, { reply_markup: panel.reply_markup }).catch(() => {});
      return ctx.reply(`🔧 מצב תחזוקה מלאה כעת: ${s.maintenance ? 'פעיל 🔴 (כל מי שמפעיל פקודה יקבל הודעת תחזוקה)' : 'כבוי 🟢 (פתוח לכולם)'}`);
    }
    if (act === 'maint_cmds') {
      const s = await getState();
      const mp = buildMaintCmdsPanel(s);
      return ctx.editMessageText(mp.text, { parse_mode: 'Markdown', reply_markup: mp.reply_markup }).catch(() => ctx.reply(mp.text, { parse_mode: 'Markdown', reply_markup: mp.reply_markup }));
    }
    if (act === 'maint_cmd_add') {
      const s = await getState();
      s.wizards[String(ctx.from.id)] = { step: 'owner_maint_cmd_add' };
      await saveState(s);
      const txt = '🛠️ *הוספת פקודות לתחזוקה*\n\nכתוב עכשיו את שמות הפקודות שתרצה להכניס לתחזוקה (מופרדות ברווח, לדוגמה: `ban mute translate` או `/ban /mute`):';
      return ctx.editMessageText(txt, { parse_mode: 'Markdown', reply_markup: OWNER_BCAST_CANCEL_KB }).catch(() => ctx.reply(txt, { parse_mode: 'Markdown', reply_markup: OWNER_BCAST_CANCEL_KB }));
    }
    if (act === 'maint_cmd_clear') {
      const s = await getState();
      s.maintenanceCommands = [];
      await saveState(s);
      const mp = buildMaintCmdsPanel(s);
      return ctx.editMessageText(mp.text, { parse_mode: 'Markdown', reply_markup: mp.reply_markup }).catch(() => ctx.reply(mp.text, { parse_mode: 'Markdown', reply_markup: mp.reply_markup }));
    }
    if (act.startsWith('maint_cmd_del_')) {
      const targetCmd = act.replace('maint_cmd_del_', '').toLowerCase();
      const s = await getState();
      s.maintenanceCommands = (s.maintenanceCommands || []).filter((c) => c !== targetCmd);
      await saveState(s);
      const mp = buildMaintCmdsPanel(s);
      return ctx.editMessageText(mp.text, { parse_mode: 'Markdown', reply_markup: mp.reply_markup }).catch(() => ctx.reply(mp.text, { parse_mode: 'Markdown', reply_markup: mp.reply_markup }));
    }
    if (act === 'help') {
      return ctx.reply(
        '👑 פקודות היוצר:\n' +
        '• /owner או /god – פאנל שליטה\n' +
        '• /broadcast [טקסט] – שליחת הודעה לכולם (כולל קבוצות)\n' +
        '• /broadcast_users [טקסט] – שליחת הודעה לכל משתמשי הבוט בפרטי\n' +
        '• /owner_groups – רשימת קבוצות וקישורים\n' +
        '• /owner_link [ChatID] – קישור לקבוצה\n' +
        '• /owner_users – משתמשים וסטטיסטיקות\n' +
        '• /owner_chat [ChatID] – כתיבה חיה לקבוצה\n' +
        '• /owner_stop – עצירת כתיבה חיה\n' +
        '• /owner_say [ChatID] [טקסט] – שליחה לקבוצה\n' +
        '• /owner_pin [ChatID] [טקסט] – שליחה ונעיצה\n' +
        '• /owner_dm [UserID] [טקסט] – הודעה למשתמש\n' +
        '• /owner_leave [ChatID] – עזיבת קבוצה\n' +
        '• /owner_globalban / /owner_unglobalban [UserID]\n' +
        '• /tagall [טקסט] – תיוג כל המשתתפים בקבוצה\n' +
        '• /owner_maint_cmd add/remove/clear [פקודות] – תחזוקה לפקודות ספציפיות'
      );
    }
    if (act.startsWith('link_')) {
      const gid = act.replace('link_', '');
      const link = await getLink(ctx.telegram, gid);
      return ctx.reply(link ? `🔗 קישור:\n${link}` : '⚠️ אין הרשאת קישור.');
    }
    if (act.startsWith('chat_')) {
      const gid = act.replace('chat_', '');
      const s = await getState();
      s.liveChatTarget = gid;
      await saveState(s);
      return ctx.reply(`🎙️ כתיבה חיה הופעלה לקבוצה ${gid}!\nכל הודעה רגילה שתכתוב לי כאן בפרטי תישלח בשם הבוט לקבוצה. לעצירה: /owner_stop`);
    }
    if (act.startsWith('spy_')) {
      const gid = act.replace('spy_', '');
      try {
        const chat = await ctx.telegram.getChat(gid);
        const cnt = await ctx.telegram.getChatMembersCount(gid).catch(() => '?');
        const adms = await ctx.telegram.getChatAdministrators(gid).catch(() => []);
        const names = adms.map((a) => a.user.username ? `@${a.user.username}` : a.user.first_name).join(', ');
        const link = await getLink(ctx.telegram, gid);
        await ctx.reply(`🕵️ מודיעין:\n• שם: ${chat.title}\n• ID: ${gid}\n• חברים: ${cnt}\n• אדמינים: ${names}\n• קישור: ${link || 'ללא'}`);
      } catch (e) { await ctx.reply('❌ שגיאה בשליפת מידע.'); }
    }
  });

  // כפתור "⭐ דירוג הבוט" מתוך התפריט הראשי
  bot.action('rate_start', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!ctx.chat || ctx.chat.type !== 'private') {
      const botUsername = ctx.botInfo?.username || (await ctx.telegram.getMe()).username;
      return ctx.reply('⭐ לדירוג הבוט ושליחת פידבק לחץ כאן למעבר לצ׳אט פרטי:', {
        reply_markup: {
          inline_keyboard: [[{ text: '⭐ לחץ כאן לדירוג הבוט בפרטי', url: `https://t.me/${botUsername}?start=rate_bot` }]]
        }
      });
    }
    const s = await getState();
    delete s.wizards[String(ctx.from.id)];
    await saveState(s);
    const txt = '⭐ *דירוג הבוט – וולטיק מוד*\n\nכמה כוכבים מגיע לבוט לדעתך? בחר מהכפתורים למטה:';
    await ctx.editMessageText(txt, { parse_mode: 'Markdown', reply_markup: RATE_STARS_KB }).catch(() => ctx.reply(txt, { parse_mode: 'Markdown', reply_markup: RATE_STARS_KB }));
  });

  // בחירת כמות כוכבים (1-5) ומעבר לשלב כתיבת פידבק או לחיצה על "דילוג"
  bot.action(/^rate_stars_([1-5])$/, async (ctx) => {
    const stars = parseInt(ctx.match[1], 10);
    const s = await getState();
    s.wizards[String(ctx.from.id)] = { step: 'rate_feedback', stars };
    await saveState(s);
    await ctx.answerCbQuery(`בחרת ${stars} כוכבים ⭐`).catch(() => {});
    const txt =
      `⭐ בחרת לדרג *${stars} כוכבים* (${'⭐'.repeat(stars)})!\n\n` +
      `✍️ *רוצה להשאיר גם פידבק כתוב ליוצר הבוט?*\n` +
      `כתוב עכשיו את הפידבק שלך בהודעה, או לחץ על הכפתור **"⏭️ דילוג"** למטה:`;
    await ctx.editMessageText(txt, { parse_mode: 'Markdown', reply_markup: RATE_FEEDBACK_KB }).catch(() => ctx.reply(txt, { parse_mode: 'Markdown', reply_markup: RATE_FEEDBACK_KB }));
  });
  // כפתור "⏭️ דילוג" – שולח את הדירוג ללא פידבק
  bot.action('rate_skip', async (ctx) => {
    const s = await getState();
    const uid = String(ctx.from.id);
    const stars = s.wizards[uid]?.stars || 5;
    delete s.wizards[uid];
    await saveState(s);
    const uName = ctx.from.first_name || 'משתמש';
    const uTag = ctx.from.username ? `@${ctx.from.username}` : 'ללא';
    await ctx.telegram.sendMessage(
      CREATOR_ID,
      `⭐ דירוג חדש לבוט!\n👤 מאת: ${uName} (${uTag})\n🆔 ID: ${uid}\n🌟 דירוג: ${'⭐'.repeat(stars)} (${stars}/5)\n💬 פידבק: (ללא פידבק – דילג)`
    ).catch(() => {});
    await ctx.answerCbQuery('תודה על הדירוג!').catch(() => {});
    const txt = `🙏 תודה רבה על הדירוג שלך (${stars}⭐)!`;
    await ctx.editMessageText(txt, { reply_markup: BACK_TO_MENU_KB }).catch(() => ctx.reply(txt, { reply_markup: BACK_TO_MENU_KB }));
  });

  bot.action('reqcmd_start', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!ctx.chat || ctx.chat.type !== 'private') {
      const botUsername = ctx.botInfo?.username || (await ctx.telegram.getMe()).username;
      return ctx.reply('⚠️ שליחת הצעה לשיפור מתבצעת בצ׳אט פרטי מול הבוט בלבד:', {
        reply_markup: {
          inline_keyboard: [[
            { text: '💡 לחץ כאן לשליחת הצעה בפרטי', url: `https://t.me/${botUsername}?start=request_command` }
          ]]
        }
      });
    }
    const s = await getState();
    s.wizards[String(ctx.from.id)] = { step: 1 };
    await saveState(s);
    await ctx.editMessageText(WIZARD_STEP1_TEXT, {
      parse_mode: 'Markdown',
      reply_markup: WIZARD_CANCEL_KB
    }).catch(() => ctx.reply(WIZARD_STEP1_TEXT, {
      parse_mode: 'Markdown',
      reply_markup: WIZARD_CANCEL_KB
    }));
  });

  bot.command('request_command', async (ctx) => {
    if (!ctx.chat || ctx.chat.type !== 'private') {
      const botUsername = ctx.botInfo?.username || (await ctx.telegram.getMe()).username;
      return ctx.reply('⚠️ שליחת הצעה לשיפור מתבצעת בצ׳אט פרטי מול הבוט בלבד:', {
        reply_markup: {
          inline_keyboard: [[
            { text: '💡 לחץ כאן לשליחת הצעה בפרטי', url: `https://t.me/${botUsername}?start=request_command` }
          ]]
        }
      });
    }
    const s = await getState();
    s.wizards[String(ctx.from.id)] = { step: 1 };
    await saveState(s);
    await ctx.reply(WIZARD_STEP1_TEXT, { parse_mode: 'Markdown', reply_markup: WIZARD_CANCEL_KB });
  });

  bot.action('reqcmd_cancel', async (ctx) => {
    const s = await getState();
    const uid = String(ctx.from.id);
    delete s.wizards[uid];
    await saveState(s);
    await ctx.answerCbQuery('בוטל').catch(() => {});
    await ctx.editMessageText('❌ התהליך בוטל.', { reply_markup: BACK_TO_MENU_KB }).catch(() => ctx.reply('❌ התהליך בוטל.', { reply_markup: BACK_TO_MENU_KB }));
  });

  bot.action(/^reqcmd_approve_(\d+)$/, async (ctx) => {
    if (!isCreator(ctx)) return;
    const uid = ctx.match[1];
    const orig = ctx.callbackQuery?.message?.text || '';
    await ctx.answerCbQuery('אושר');
    await ctx.editMessageText(`אושר\n\n${orig}`);
    await ctx.telegram.sendMessage(uid, 'הפקודה אושרה ועובדת!').catch(() => {});
  });

  bot.action(/^reqcmd_reject_(\d+)$/, async (ctx) => {
    if (!isCreator(ctx)) return;
    const uid = ctx.match[1];
    const orig = ctx.callbackQuery?.message?.text || '';
    await ctx.answerCbQuery('נדחה');
    await ctx.editMessageText(`נדחה\n\n${orig}`);
    await ctx.telegram.sendMessage(uid, 'הפקודה נדחתה עקב החלטת היוצר').catch(() => {});
  });

  bot.start(async (ctx) => {
    const payload = ctx.startPayload || (ctx.message?.text || '').split(/\s+/)[1] || '';
    if (payload.startsWith('rules_')) {
      const gid = payload.replace('rules_', '');
      const data = await getGroupData(gid);
      const title = data.groupTitle ? ` (${data.groupTitle})` : '';
      return await sendFormattedMessage(ctx, `📜 *חוקי הקבוצה${title}:*\n\n${data.rules}`, { name: ctx.from?.first_name || 'חבר' });
    }
    if (payload === 'request_command' && ctx.chat?.type === 'private') {
      const s = await getState();
      s.wizards[String(ctx.from.id)] = { step: 1 };
      await saveState(s);
      return await ctx.reply(WIZARD_STEP1_TEXT, { parse_mode: 'Markdown', reply_markup: WIZARD_CANCEL_KB });
    }
    if (payload === 'movies_suggest' && ctx.chat?.type === 'private') {
      return await registerMoviesCommands.startSubmitWizard(ctx, false);
    }
    if (payload === 'movies_livechat' && ctx.chat?.type === 'private') {
      return await registerMoviesCommands.startLiveChat(ctx, false);
    }
    if (payload === 'movies_menu') {
      const mSt = await registerMoviesCommands.getMoviesState();
      const mView = registerMoviesCommands.buildMainMoviesMenu(ctx, mSt);
      return await ctx.reply(mView.text, { parse_mode: 'Markdown', reply_markup: mView.reply_markup });
    }
    if (payload === 'rate_bot' && ctx.chat?.type === 'private') {
      const s = await getState();
      delete s.wizards[String(ctx.from.id)];
      await saveState(s);
      return await ctx.reply('⭐ *דירוג הבוט – וולטיק מוד*\n\nכמה כוכבים מגיע לבוט לדעתך? בחר מהכפתורים למטה:', {
        parse_mode: 'Markdown',
        reply_markup: RATE_STARS_KB
      });
    }
    await ctx.reply(getMainMenuText(), { parse_mode: 'Markdown', reply_markup: getMainMenuKeyboard() });
  });

  registerI18n(bot);
  registerSystemCommands(bot);
  registerUsersCommands(bot);
  registerContentCommands(bot);
  registerInfoCommands(bot);
  registerAiCommands(bot);
  registerMoviesCommands(bot);
  registerProtectionCommands(bot);
  registerI18n.wrapUpdates(bot);

  bot.catch((err, ctx) => {
    console.error(`Bot error in update ${ctx.update.update_id}:`, err);
  });
}


const crypto = require('crypto');

function validateTelegramInitData(initDataRaw, botToken) {
  if (!initDataRaw || !botToken) return null;
  try {
    const params = new URLSearchParams(initDataRaw);
    const hash = params.get('hash');
    if (!hash) return null;
    params.delete('hash');
    const authDate = Number(params.get('auth_date') || 0);
    if (!authDate || (Math.floor(Date.now() / 1000) - authDate) > 86400) return null;
    const pairs = Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const calcHash = crypto.createHmac('sha256', secretKey).update(pairs).digest('hex');
    if (calcHash.length !== hash.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(calcHash, 'hex'), Buffer.from(hash, 'hex'))) return null;
    const userStr = params.get('user');
    return userStr ? JSON.parse(userStr) : null;
  } catch (e) {
    return null;
  }
}

async function verifyGroupAdmin(telegram, chatId, userId) {
  if (Number(userId) === CREATOR_ID) return true;
  try {
    const m = await telegram.getChatMember(chatId, userId);
    return Boolean(m && ['creator', 'administrator'].includes(m.status));
  } catch (e) {
    return false;
  }
}

async function handleWebAppApi(req, res) {
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const user = validateTelegramInitData(body.initData, process.env.BOT_TOKEN);
  if (!user || !user.id) {
    return res.status(401).json({ ok: false, error: 'אימות טלגרם נכשל או פג תוקף. פתח מחדש מתוך הבוט.' });
  }

  const action = body.webappAction;
  const uid = Number(user.id);

  if (action === 'list_groups') {
    const s = await getState();
    const candidateIds = new Set(Object.keys(s.groups || {}));
    if (body.startChatId && /^-\d+$/.test(String(body.startChatId))) {
      candidateIds.add(String(body.startChatId));
    }
    const groups = [];
    await Promise.all(Array.from(candidateIds).map(async (gid) => {
      try {
        const isAdm = await verifyGroupAdmin(bot.telegram, gid, uid);
        if (!isAdm) return;
        const chatInfo = await bot.telegram.getChat(gid).catch(() => null);
        const memberCount = await bot.telegram.getChatMembersCount(gid).catch(() => 0);
        const title = chatInfo?.title || s.groups?.[gid]?.title || gid;
        groups.push({ id: gid, title, memberCount });
      } catch (e) {}
    }));
    const userLang = (await registerI18n.getUserLang(uid)) || 'he';
    return res.status(200).json({ ok: true, groups, userLang });
  }

  const chatId = String(body.chatId || '');
  if (!chatId || !(await verifyGroupAdmin(bot.telegram, chatId, uid))) {
    return res.status(403).json({ ok: false, error: 'אין לך הרשאות ניהול בקבוצה זו.' });
  }

  if (action === 'get_group') {
    const groupData = await getGroupData(chatId);
    const chatInfo = await bot.telegram.getChat(chatId).catch(() => null);
    const memberCount = await bot.telegram.getChatMembersCount(chatId).catch(() => 0);
    const userLang = (await registerI18n.getUserLang(uid)) || 'he';
    const lang = groupData.lang || userLang || 'he';
    return res.status(200).json({
      ok: true,
      groupData,
      lang,
      title: chatInfo?.title || groupData.groupTitle || chatId,
      memberCount,
      slowModeDelay: chatInfo?.slow_mode_delay || 0
    });
  }

  if (action === 'save_group') {
    const cur = await getGroupData(chatId);
    const st = body.settings || {};
    const merged = {
      ...cur,
      antispam: Boolean(st.antispam),
      antilink: Boolean(st.antilink),
      cleanService: Boolean(st.cleanService),
      antiflood: Math.max(0, Math.min(50, Number(st.antiflood) || 0)),
      locks: {
        links: Boolean(st.locks?.links),
        media: Boolean(st.locks?.media),
        stickers: Boolean(st.locks?.stickers)
      },
      filters: Array.isArray(st.filters) ? st.filters.slice(0, 100) : (cur.filters || []),
      customCommands: st.customCommands && typeof st.customCommands === 'object' ? st.customCommands : (cur.customCommands || {}),
      welcomeEnabled: st.welcomeEnabled !== false,
      welcomeText: typeof st.welcomeText === 'string' ? st.welcomeText : cur.welcomeText,
      rulesMode: st.rulesMode === 'silent' ? 'silent' : 'public',
      rulesButtonText: typeof st.rulesButtonText === 'string' ? st.rulesButtonText : cur.rulesButtonText,
      rules: typeof st.rules === 'string' ? st.rules : cur.rules,
      cleanPrevJoinMode: ['off', 'welcome', 'verify', 'both'].includes(st.cleanPrevJoinMode) ? st.cleanPrevJoinMode : (cur.cleanPrevJoinMode || 'off'),
      blockFutureUntilVerify: Boolean(st.blockFutureUntilVerify),
      lang: ['he', 'en', 'es'].includes(st.lang) ? st.lang : (cur.lang || 'he'),
      adv: { ...(cur.adv || {}), ...(st.adv || {}) }
    };
    if (typeof st.slowModeDelay === 'number') {
      await bot.telegram.callApi('setChatSlowModeDelay', { chat_id: chatId, slow_mode_delay: st.slowModeDelay }).catch(() => {});
    }
    await saveGroupData(chatId, merged);
    return res.status(200).json({ ok: true });
  }

  if (action === 'quick_action') {
    const data = await getGroupData(chatId);
    if (body.type === 'unpin_all') {
      await bot.telegram.unpinAllChatMessages(chatId);
      return res.status(200).json({ ok: true, message: '🧹 כל הנעוצים הוסרו בהצלחה!' });
    }
    if (body.type === 'restore_pins') {
      const ids = Array.isArray(data.lastUnpinnedAllIds) ? data.lastUnpinnedAllIds : [];
      if (!ids.length) return res.status(200).json({ ok: false, error: 'אין הודעות נעוצות שמורות לשחזור.' });
      for (const mid of ids) await bot.telegram.pinChatMessage(chatId, mid, { disable_notification: true }).catch(() => {});
      return res.status(200).json({ ok: true, message: `📌 שוחזרו ${ids.length} הודעות נעוצות!` });
    }
    if (body.type === 'clear_warns_all') {
      data.warns = {};
      await saveGroupData(chatId, data);
      return res.status(200).json({ ok: true, message: '🧼 כל האזהרות בקבוצה אופסו!' });
    }
    if (body.type === 'export_backup') {
      return res.status(200).json({ ok: true, backup: JSON.stringify(data) });
    }
  }

  return res.status(400).json({ ok: false, error: 'פעולה לא נתמכת' });
}

module.exports = async (req, res) => {
  try {
    if (!bot) return res.status(500).send('חסר BOT_TOKEN');
    if (req.method === 'GET') {
      if (req.query && req.query.setWebhook === '1') {
        const host = process.env.WEBHOOK_URL || `https://${req.headers.host}/api/bot`;
        await bot.telegram.setWebhook(host);
        return res.status(200).json({ ok: true, webhookUrl: host });
      }
      return res.status(200).send('הבוט פעיל ומוכן לקבל הודעות! ✅');
    }
    if (req.method === 'POST' && req.query && req.query.webapp === '1') {
      return await handleWebAppApi(req, res);
    }
    if (req.method === 'POST') {
      const incomingMsg = req.body?.message;
      const incomingCb = req.body?.callback_query;
      const incomingText = String(incomingMsg?.text || '').trim();
      const isSlashCmd = Boolean(incomingMsg?.chat?.id && incomingText.startsWith('/'));
      const isBtnClick = Boolean(incomingCb?.message?.chat?.id);
      const typingChatId = isSlashCmd ? incomingMsg.chat.id : (isBtnClick ? incomingCb.message.chat.id : null);
      const typingChatType = isSlashCmd ? incomingMsg.chat.type : (isBtnClick ? incomingCb.message.chat.type : '');
      if (typingChatId && ['private', 'group', 'supergroup'].includes(typingChatType)) {
        await bot.telegram.sendChatAction(typingChatId, 'typing').catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      await bot.handleUpdate(req.body);
      return res.status(200).json({ ok: true });
    }
    return res.status(405).send('Method Not Allowed');
  } catch (error) {
    return res.status(200).json({ ok: false, error: error.message });
  }
};
