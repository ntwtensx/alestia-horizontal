const {
  ContainerBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  SeparatorSpacingSize,
  ComponentType,
  MessageFlags
} = require('discord.js');
const CafeSession = require('../../models/CafeSession');
const UserDB = require('../../models/User');
const memory = require('../../utils/sharedMemory');
const priceCatalog = require('../../utils/menuPriceCatalog');
const theme = require('../../config/theme');
const liveBoardHub = require('../../utils/liveBoardHub');
const aiBarista = require('./aiBarista');

const CAFE_CHANNEL_ID = theme.discordConfig?.cafeVoiceChannelId || '995629374722297946';
const FOOTER_ICON_URL = 'https://i.ibb.co/nMzNwcw0/119111-softbunnyinlove.png';
const COOKIE_EMOJI_ID = '1562622101427323002';
const COOKIE_EMOJI_OBJ = { id: COOKIE_EMOJI_ID, name: '59632cookie', animated: true };
const REROLL_BUTTON_ID = 'alestia_reroll_drink';

const ACCENT_COLORS = {
  active: 0xC89670,  // คาราเมลอุ่น (กำลังให้บริการ)
  closing: 0x535294, // ม่วงราตรี (ปิดรอบบริการ)
  prompt: 0xE6B89C,  // ลาเต้ครีม (ถามความหวาน)
  confirm: 0x74B49B, // เขียวมัทฉะ (เสิร์ฟออเดอร์สำเร็จ)
  angry: 0xD9536F    // เบอร์รีแดง (อเลสเทียไม่พอใจ)
};

const TOPPING_CHANCE = 0.55; // โอกาสสุ่มมีท็อปปิ้งติดมากับเครื่องดื่ม (55%)
const DESSERT_CHANCE = 0.50; // โอกาสสุ่มมีขนม/ของทานเล่นติดมาด้วย (50%)

const REROLL_ANGRY_CHANCES = [0.50, 0.75, 0.90]; // โอกาสไม่พอใจ: ครั้งที่ 1 (50%), ครั้งที่ 2 (75%), ครั้งที่ 3 (90%)
const MAX_REROLLS = REROLL_ANGRY_CHANCES.length; // ขอเปลี่ยนเมนูได้สูงสุด 3 ครั้ง
const REROLL_COLLECTOR_MS = 10 * 60 * 1000; // เปิดรับการกดปุ่มรีโรลนาน 10 นาที
const KICK_NOTICE_DELETE_MS = 10000; // ลบข้อความแจ้งเตือนอเลสเทียไม่พอใจหลัง 10 วินาที
const MIN_VALID_STAY_MS = 60 * 1000; // อยู่ต่ำกว่า 1 นาทีแล้วตัดการเชื่อมต่อถือเป็นข้อมูลขยะ -> ลบประวัติทิ้ง
const MAX_DISPLAY_RECEIPTS = 18; // จำนวนรายการสูงสุดที่แสดงบนการ์ด V2 เพื่อคุมความยาวไม่เกิน 4,000 ตัวอักษร
const MAX_RECEIPTS_CHARS = 3000; // เพดานตัวอักษรส่วนรายการใบเสร็จ

const ANGRY_KICK_LINES = [
  'อเลสเทียไม่พอใจที่เรื่องมากและเปลี่ยนเมนูค่ะ! เชิญออกไปนั่งด้านนอกก่อนนะคะ~✦',
  'อเลสเทียรู้สึกเบื่อขี้หน้าแล้วค่ะ สุ่มเมนูใหม่แล้วยังไม่ถูกใจ เชิญออกจากคาเฟ่ไปก่อนเลยค่ะ~✦',
  'ขอเปลี่ยนเมนูทำไมคะ? ไม่ชอบก็ขอเชิญออกไปนั่งด้านนอกก่อนนะคะ~✦'
];

const { COIN_EMOJI, COIN_TEXT, DEFAULT_SWEETNESS } = priceCatalog;

if (!memory.sessionMsgCache) memory.sessionMsgCache = new Map();
if (!memory.draftSessionEmbeds) memory.draftSessionEmbeds = new Map();
if (!memory.pendingOrders) memory.pendingOrders = new Map();
if (!memory.pendingUnmuteUsers) memory.pendingUnmuteUsers = new Set();
if (!memory.cafeVerifiedUsers) memory.cafeVerifiedUsers = new Set();

let trackerQueue = Promise.resolve();

const getDashboardUrl = () => {
  const rawUrl =
    process.env.PUBLIC_URL ||
    theme.publicUrl ||
    (process.env.KOYEB_PUBLIC_DOMAIN ? `https://${process.env.KOYEB_PUBLIC_DOMAIN}` : 'https://cheerful-sande-ntwtensx-49047ca7.apps.mistral.run');
  return rawUrl.replace(/\/$/, '');
};

const safeThumbUrl = (url) =>
  typeof url === 'string' && /^https?:\/\//i.test(url) ? url : FOOTER_ICON_URL;

const formatPoliteCustomerName = (rawName) => {
  const clean = String(rawName || 'ลูกค้าคาเฟ่').trim();
  return /^คุณ/.test(clean) ? clean : `คุณ${clean}`;
};

const createWebButtonRow = () => {
  const baseUrl = getDashboardUrl();

  const boardBtn = new ButtonBuilder()
    .setLabel('🧾 บอร์ดใบเสร็จคาเฟ่ (Web)')
    .setStyle(ButtonStyle.Link)
    .setURL(baseUrl);

  const menuBtn = new ButtonBuilder()
    .setLabel('📖 สมุดเมนู & รายละเอียดเครื่องดื่ม')
    .setStyle(ButtonStyle.Link)
    .setURL(`${baseUrl}/menu`);

  return new ActionRowBuilder().addComponents(boardBtn, menuBtn);
};

const getThaiDateTime = () => {
  const now = new Date();
  const dateKey = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
  const dateDisplay = now.toLocaleDateString('en-GB', { timeZone: 'Asia/Bangkok' });
  const timeText = now.toLocaleTimeString('th-TH', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  return { now, dateKey, dateDisplay, timeText };
};

const formatDateKeyToDDMMYYYY = (dateKey) => {
  if (!dateKey || typeof dateKey !== 'string') return getThaiDateTime().dateDisplay;
  const parts = dateKey.split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  return dateKey;
};

const toUnixSec = (dateVal) => {
  const ms = dateVal ? new Date(dateVal).getTime() : Date.now();
  return Math.floor((Number.isNaN(ms) ? Date.now() : ms) / 1000);
};

const sendWithRetry = async (channel, payload, maxRetries = 2) => {
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      return await channel.send(payload);
    } catch (err) {
      if (attempt > maxRetries) throw err;
      await new Promise((res) => setTimeout(res, 1000 * attempt));
    }
  }
};

const calculateDurationText = (session, stTimeFallback = '') => {
  if (!session) return stTimeFallback ? `เพิ่งเริ่มบริการ (เปิดรอบ ${stTimeFallback} น.)` : 'เพิ่งเริ่มบริการ';
  let startMs = session.createdAt ? new Date(session.createdAt).getTime() : null;
  if (!startMs && session.messageId && /^\d+$/.test(session.messageId)) {
    try {
      startMs = Number((BigInt(session.messageId) >> 22n) + 1420070400000n);
    } catch (_) {}
  }
  if (!startMs) return 'ไม่ทราบระยะเวลา';

  const endMs = session.endedAt ? new Date(session.endedAt).getTime() : Date.now();
  const totalSeconds = Math.floor(Math.max(0, endMs - startMs) / 1000);
  const totalMinutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (totalMinutes === 0) return `${Math.max(1, totalSeconds)} วินาที`;
  if (hours > 0 && minutes > 0) return `${hours} ชั่วโมง ${minutes} นาที`;
  if (hours > 0) return `${hours} ชั่วโมง`;
  return `${minutes} นาที`;
};

async function getCafeChannel(client, guildFallback = null) {
  let ch = guildFallback?.channels?.cache?.get(CAFE_CHANNEL_ID) || client?.channels?.cache?.get(CAFE_CHANNEL_ID);
  if (!ch && guildFallback) ch = await guildFallback.channels.fetch(CAFE_CHANNEL_ID).catch(() => null);
  if (!ch && client) ch = await client.channels.fetch(CAFE_CHANNEL_ID).catch(() => null);
  return ch;
}

function cleanupPendingEntry(pending) {
  if (!pending) return;
  if (pending.collector && !pending.collector.ended) {
    pending.collector.stop('cleanup');
  }
}

// 🧹 ลบการ์ดเปล่าชั่วคราว (กรณีไม่มีใครยืนยันออเดอร์เลย)
async function cleanupDraftEmbed(cafeChannel) {
  const draft = memory.draftSessionEmbeds.get(CAFE_CHANNEL_ID);
  if (!draft) return;
  memory.draftSessionEmbeds.delete(CAFE_CHANNEL_ID);

  try {
    if (draft.message) {
      await draft.message.delete().catch(() => null);
    } else if (draft.messageId && cafeChannel) {
      const msg = await cafeChannel.messages.fetch(draft.messageId).catch(() => null);
      if (msg) await msg.delete().catch(() => null);
    }
    console.log('[Cafe Draft Purge] 🧹 ลบการ์ดเปล่าที่ยังไม่มีการยืนยันออเดอร์เรียบร้อยแล้ว');
  } catch (err) {
    console.error('❌ [cleanupDraftEmbed Error]:', err.message);
  }
}

// ==========================================
// 🎨 0. ชุดสร้างข้อความ Components V2 สำหรับห้องเสียงคาเฟ่
// ==========================================

// 0.1 การ์ดถามระดับความหวาน + ปุ่มกดสุ่มเครื่องดื่มใหม่
function buildSweetnessPromptPayload({
  userId,
  userName,
  avatarUrl,
  drinkName,
  rerollCount = 0,
  rerollExpired = false
}) {
  const remaining = Math.max(0, MAX_REROLLS - rerollCount);
  const canReroll = !rerollExpired && remaining > 0;

  let bodyText = '';
  let hintText = '';

  if (rerollExpired) {
    bodyText =
      `<a:mloader:1570077645624971356> เครื่องดื่มของคุณ **${userName}** คือ\n` +
      `### ☕ "${drinkName}"\n` +
      `กรุณาระบุความหวานให้ด้วยนะคะ~✦`;
    hintText = `-# พิมพ์ข้อความระบุความหวานส่งมาในแชทได้เลยค่ะ (หมดเวลาขอเปลี่ยนเมนูแล้วนะคะ)`;
  } else if (rerollCount === 0) {
    bodyText =
      `<a:mloader:1570077645624971356> เครื่องดื่มของคุณ **${userName}** อเลสเทียได้เลือกเป็น\n` +
      `### ☕ "${drinkName}"\n` +
      `กรุณาระบุความหวานให้ด้วยนะคะ~✦`;
    hintText = `-# พิมพ์ข้อความระบุความหวานส่งมาในแชทได้เลยค่ะ หรือกดปุ่มด้านล่างเพื่อขอสุ่มเครื่องดื่มใหม่`;
  } else if (rerollCount < MAX_REROLLS) {
    bodyText =
      `<a:mloader:1570077645624971356> อเลสเทียเลือกเครื่องดื่มใหม่ครั้งที่ ${rerollCount} ให้คุณ **${userName}** เป็น\n` +
      `### ☕ "${drinkName}"\n` +
      `กรุณาระบุความหวานให้ด้วยนะคะ~✦`;
    hintText = `-# พิมพ์ข้อความระบุความหวานส่งมาในแชทได้เลยค่ะ (ขอสุ่มใหม่ได้อีก ${remaining} ครั้ง)`;
  } else {
    bodyText =
      `<a:mloader:1570077645624971356> อเลสเทียเปลี่ยนเครื่องดื่มให้คุณ **${userName}** ครบทั้งสิ้น ${MAX_REROLLS} ครั้งแล้วค่ะ!\n` +
      `### ☕ "${drinkName}"\n` +
      `กรุณาระบุความหวานให้กับแก้วนี้ด้วยนะคะ~✦`;
    hintText = `-# พิมพ์ข้อความระบุความหวานส่งมาในแชทได้เลยค่ะ`;
  }

  const container = new ContainerBuilder()
    .setAccentColor(ACCENT_COLORS.prompt)
    .addSectionComponents((section) =>
      section
        .addTextDisplayComponents((td) => td.setContent(`-# <@${userId}>\n${bodyText}`))
        .setThumbnailAccessory((thumb) => thumb.setURL(safeThumbUrl(avatarUrl)))
    )
    .addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents((td) => td.setContent(hintText));

  if (canReroll) {
    const rerollBtn = new ButtonBuilder()
      .setCustomId(REROLL_BUTTON_ID)
      .setLabel(`สุ่มเครื่องดื่มใหม่ (${remaining}/${MAX_REROLLS})`)
      .setEmoji(COOKIE_EMOJI_OBJ)
      .setStyle(ButtonStyle.Secondary);

    container.addActionRowComponents(new ActionRowBuilder().addComponents(rerollBtn));
  }

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2
  };
}

// 0.2 การ์ดยืนยันรับออเดอร์ + ข้อความพูดคุยทิ้งท้ายจาก AI อเลสเทีย (ตอบกลับลงข้อความบอกความหวาน ไม่ลบทิ้ง)
function buildOrderConfirmPayload({
  userId,
  userName,
  avatarUrl,
  drinkWithTopping,
  dessertName,
  totalPrice,
  aiComment = ''
}) {
  const customerLabel = formatPoliteCustomerName(userName);
  const lines = [
    `-# <@${userId}>`,
    `### ☕ เสิร์ฟออเดอร์${customerLabel} เรียบร้อยแล้วค่ะ~✦`,
    `> ~✦ **${drinkWithTopping}**`
  ];
  if (dessertName) {
    lines.push(`> 🥐 พร้อมของทานเล่น **${dessertName}**`);
  }
  lines.push(
    `-# ราคารวม ${Number(totalPrice || 0).toLocaleString('en-US')} ${COIN_EMOJI} • สามารถย้ายไปใช้งานห้องเสียงอื่นได้แล้วค่ะ`
  );

  const container = new ContainerBuilder()
    .setAccentColor(ACCENT_COLORS.confirm)
    .addSectionComponents((section) =>
      section
        .addTextDisplayComponents((td) => td.setContent(lines.join('\n')))
        .setThumbnailAccessory((thumb) => thumb.setURL(safeThumbUrl(avatarUrl)))
    );

  const cleanComment = String(aiComment || '').trim();
  if (cleanComment) {
    container
      .addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents((td) => td.setContent(`💬 ${cleanComment}`));
  }

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2
  };
}

// 0.3 การ์ดแจ้งเตือนอเลสเทียไม่พอใจจากการขอเปลี่ยนเมนู (ลบอัตโนมัติใน 10 วินาที)
function buildAngryKickPayload({ userId, userName, avatarUrl, attemptNum, angryLine }) {
  const customerLabel = formatPoliteCustomerName(userName);
  const container = new ContainerBuilder()
    .setAccentColor(ACCENT_COLORS.angry)
    .addSectionComponents((section) =>
      section
        .addTextDisplayComponents((td) =>
          td.setContent(
            [
              `-# <@${userId}>`,
              `<:xmark:1570079859454124082> **รายงาน ${customerLabel}** • ขอเปลี่ยนเมนูครั้งที่ ${attemptNum} — **ไม่สำเร็จ**`,
              angryLine
            ].join('\n')
          )
        )
        .setThumbnailAccessory((thumb) => thumb.setURL(safeThumbUrl(avatarUrl)))
    );

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2
  };
}

// ==========================================
// 🎲 1. ระบบสุ่มเมนูอัตโนมัติ (เครื่องดื่ม + สุ่มท็อปปิ้ง + สุ่มขนมและของทานเล่น)
// ==========================================
function getAllDrinkNames() {
  return [
    ...Object.keys(priceCatalog.DRINK_PRICES || {}).filter((n) => n !== 'เอิร์ลเกรย์ลาเวเดอร์'),
    ...Array.from(priceCatalog.MYSTERY_MENU_SET || [])
  ];
}

function rollOptionalTopping() {
  const allToppingNames = Object.keys(priceCatalog.TOPPING_PRICES || {});
  if (allToppingNames.length === 0 || Math.random() >= TOPPING_CHANCE) {
    return { toppingName: '', toppingPrice: 0 };
  }
  const toppingName = allToppingNames[Math.floor(Math.random() * allToppingNames.length)];
  const toppingPrice = priceCatalog.getItemPrice(toppingName, 'topping', 0) || 25;
  return { toppingName, toppingPrice };
}

function rollOptionalDessert() {
  const allDessertNames = Object.keys(priceCatalog.DESSERT_PRICES || {});
  if (allDessertNames.length === 0 || Math.random() >= DESSERT_CHANCE) {
    return { dessertName: '', dessertPrice: 0 };
  }
  const dessertName = allDessertNames[Math.floor(Math.random() * allDessertNames.length)];
  const dessertPrice = priceCatalog.getItemPrice(dessertName, 'dessert', 0) || 95;
  return { dessertName, dessertPrice };
}

function rollRandomCafeMenu(userDataDB = null) {
  const allDrinkNames = getAllDrinkNames();
  const pickRandom = (arr) => (arr.length > 0 ? arr[Math.floor(Math.random() * arr.length)] : '');

  let drinkName = '';
  const fav = userDataDB?.favoriteMenu ? String(userDataDB.favoriteMenu).trim() : '';
  if (fav && fav !== 'ขอคิดดูก่อน' && allDrinkNames.includes(fav) && Math.random() < 0.2) {
    drinkName = fav;
  } else {
    drinkName = pickRandom(allDrinkNames) || 'ลาเต้อาร์ตมาสเตอร์พีซ';
  }

  const drinkPrice = priceCatalog.getItemPrice(drinkName, 'drink', 0) || 120;
  const { toppingName, toppingPrice } = rollOptionalTopping();
  const { dessertName, dessertPrice } = rollOptionalDessert();
  const totalPrice = drinkPrice + toppingPrice + dessertPrice;

  return {
    drinkName,
    drinkPrice,
    toppingName,
    toppingPrice,
    dessertName,
    dessertPrice,
    totalPrice
  };
}

function rerollDrinkOnly(currentMenu) {
  const allDrinkNames = getAllDrinkNames();
  const candidates = allDrinkNames.filter((n) => n !== currentMenu.drinkName);
  const pool = candidates.length > 0 ? candidates : allDrinkNames;

  const newDrinkName = pool[Math.floor(Math.random() * pool.length)] || currentMenu.drinkName;
  const newDrinkPrice = priceCatalog.getItemPrice(newDrinkName, 'drink', 0) || 120;
  const newTotalPrice = newDrinkPrice + (currentMenu.toppingPrice || 0) + (currentMenu.dessertPrice || 0);

  return {
    ...currentMenu,
    drinkName: newDrinkName,
    drinkPrice: newDrinkPrice,
    totalPrice: newTotalPrice
  };
}

// ==========================================
// 🍯 2. ระบบจัดรูปแบบระดับความหวานแบบมือโปร
// ==========================================
function formatProfessionalSweetness(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') return DEFAULT_SWEETNESS;

  const cleaned = rawInput
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim()
    .slice(0, 40);

  if (!cleaned) return DEFAULT_SWEETNESS;

  if (cleaned.includes('หวาน')) {
    return cleaned;
  }

  if (/^(น้ำตาล|ไม่ใส่|ไม่เอา|งด|จืด|ไร้)/.test(cleaned)) {
    return cleaned;
  }

  if (/^\d+\s*%?$/.test(cleaned)) {
    return `หวาน ${cleaned}`;
  }

  return `หวาน${cleaned}`;
}

// ==========================================
// 🧹 3. ลบเซสชันขยะออกจากทั้ง Discord และ MongoDB
// ==========================================
async function purgeSessionNow(cafeChannel, sessionId, messageId) {
  try {
    if (messageId) {
      const cachedMsg = memory.sessionMsgCache.get(CAFE_CHANNEL_ID);
      if (cachedMsg && cachedMsg.id === messageId) {
        await cachedMsg.delete().catch(() => null);
        memory.sessionMsgCache.delete(CAFE_CHANNEL_ID);
      } else if (cafeChannel) {
        const targetMsg = await cafeChannel.messages.fetch(messageId).catch(() => null);
        if (targetMsg) await targetMsg.delete().catch(() => null);
      }
    }

    if (sessionId) {
      await CafeSession.deleteOne({ _id: sessionId }).catch(() => null);
    }

    console.log(`[Cafe Garbage Purge] 🧹 ลบเซสชันขยะ (${sessionId || '-'}) และข้อความ (${messageId || '-'}) เรียบร้อยแล้ว`);
  } catch (err) {
    console.error('❌ [purgeSessionNow Error]:', err.message);
  }
}

// ==========================================
// 🎨 4. สร้างบอร์ดใบบันทึกการเข้าใช้งานแบบ Components V2
// ==========================================
function buildSessionV2Payload(cafeChannel, session, isClosing = false) {
  const channelLabel = cafeChannel?.name || '☕⟆﹕ᴄᴀꜰᴇ・:';
  const receipts = Array.isArray(session.receipts) ? session.receipts : [];
  const presentCount = receipts.filter((r) => r.isPresent).length;
  const formattedRevenue = Number(session.totalRevenue || 0).toLocaleString('en-US');
  const durationStr = calculateDurationText(session, session.startTimeText);
  const dateDisplay = formatDateKeyToDDMMYYYY(session.dateKey);
  const startTimeDisplay = session.startTimeText || getThaiDateTime().timeText;

  const recentSlice = receipts.slice(-MAX_DISPLAY_RECEIPTS);
  const baseOffset = Math.max(0, receipts.length - recentSlice.length);

  const formattedEntries = recentSlice.map((r, idx) => {
    const seqNumber = String(baseOffset + idx + 1).padStart(2, '0');
    const userIdPrefix4 = String(r.userId || '0000').slice(0, 4);
    const enterUnix = toUnixSec(r.enteredAt || session.createdAt);
    const exitUnix = toUnixSec(r.exitedAt || Date.now());

    const statusHeader = r.isPresent
      ? `<a:9887greentick:1562617728005705799> [<t:${enterUnix}:t>] **"${r.userName || 'ลูกค้าคาเฟ่'}"** • กำลังอยู่ในคาเฟ่`
      : `<a:1162greytick:1562617731583311872> [<t:${enterUnix}:t>-<t:${exitUnix}:t>] **"${r.userName || 'ลูกค้าคาเฟ่'}"** • ${r.exitReason || 'ออกไปแล้ว'}`;

    const drinkLine = `${r.drinkName || 'เมนูซิกเนเจอร์'}${r.sweetness || DEFAULT_SWEETNESS}${r.toppingName ? ` ${r.toppingName}` : ''}`;
    const lines = [statusHeader, `> ~✦${drinkLine}`];

    if (r.dessertName) {
      lines.push(`> ~✦${r.dessertName}`);
    }

    lines.push(`> **R#${seqNumber}${userIdPrefix4} ราคา ${Number(r.totalPrice || 0).toLocaleString('en-US')} ${COIN_EMOJI}**`);
    return lines.join('\n');
  });

  const keptEntries = [];
  let charBudget = MAX_RECEIPTS_CHARS;
  for (let i = formattedEntries.length - 1; i >= 0; i--) {
    const block = formattedEntries[i];
    if (keptEntries.length > 0 && block.length + 2 > charBudget) break;
    keptEntries.unshift(block);
    charBudget -= block.length + 2;
  }

  const hiddenCount = Math.max(0, receipts.length - keptEntries.length);

  const container = new ContainerBuilder()
    .setAccentColor(isClosing ? ACCENT_COLORS.closing : ACCENT_COLORS.active)
    .addSectionComponents((section) =>
      section
        .addTextDisplayComponents((td) =>
          td.setContent(
            [
              `### <a:spkran:1513650594546712706>${channelLabel}<a:greenrollingstar:1524672296344752128> บันทึกการเข้าใช้งาน`,
              `<:14618bunnyoutline:1570084097622155365> ประจำวันที่ **${dateDisplay}** เวลา **${startTimeDisplay} น.**`,
              `- **สมาชิกที่อยู่ทั้งสิ้น ${presentCount} คน** (รวมออเดอร์ ${receipts.length} รายการ)`
            ].join('\n')
          )
        )
        .setThumbnailAccessory((thumb) => thumb.setURL(FOOTER_ICON_URL))
    )
    .addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  if (keptEntries.length === 0) {
    container.addTextDisplayComponents((td) =>
      td.setContent(`-# ⏳ กำลังรอสมาชิกท่านแรกยืนยันระดับความหวานเพื่อเปิดใบบันทึกรอบนี้ค่ะ~✦`)
    );
  } else {
    const bodyBlocks = [];
    if (hiddenCount > 0) {
      bodyBlocks.push(`-# *...ซ่อนรายการก่อนหน้า ${hiddenCount} รายการ (ดูประวัติครบทั้งหมดได้ที่บอร์ดใบเสร็จด้านล่าง)*`);
    }
    bodyBlocks.push(...keptEntries);
    container.addTextDisplayComponents((td) => td.setContent(bodyBlocks.join('\n\n')));
  }

  container
    .addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents((td) =>
      td.setContent(
        `-# **สถานะ :** ${isClosing ? 'ปิดรอบบริการแล้ว' : 'กำลังให้บริการ'} | **ยอดขายรวม** ${formattedRevenue} ${COIN_TEXT} | [ ใช้เวลาทั้งสิ้น ${durationStr} ]`
      )
    )
    .addActionRowComponents(createWebButtonRow());

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2
  };
}

async function renderAndSaveSessionEmbed(cafeChannel, session, isClosing = false) {
  const v2Payload = buildSessionV2Payload(cafeChannel, session, isClosing);

  try {
    let targetMsg = memory.sessionMsgCache.get(CAFE_CHANNEL_ID);
    if (!targetMsg || targetMsg.id !== session.messageId) {
      targetMsg = await cafeChannel.messages.fetch(session.messageId);
      memory.sessionMsgCache.set(CAFE_CHANNEL_ID, targetMsg);
    }

    const editPayload = { ...v2Payload };
    if (!targetMsg.flags?.has(MessageFlags.IsComponentsV2)) {
      editPayload.content = null;
      editPayload.embeds = [];
    }

    await targetMsg.edit(editPayload);
  } catch (_) {
    const newMsg = await sendWithRetry(cafeChannel, v2Payload);
    session.messageId = newMsg.id;
    memory.sessionMsgCache.set(CAFE_CHANNEL_ID, newMsg);
  }

  if (isClosing) {
    memory.sessionMsgCache.delete(CAFE_CHANNEL_ID);
  }

  await session.save();
  return session;
}

async function getOrCloseStaleActiveSessionOnJoin(cafeChannel, joiningUserId = '') {
  const session = await CafeSession.findOne({ channelId: CAFE_CHANNEL_ID, isActive: { $ne: false } }).sort({ createdAt: -1 });
  if (!session) return null;

  const hMembers = cafeChannel.members.filter((m) => !m.user.bot);
  const otherHumanPresentInVoice = hMembers.some((m) => m.id !== joiningUserId);
  const hasOtherPending = Array.from(memory.pendingOrders.keys()).some(
    (uid) => uid !== joiningUserId && cafeChannel.members.has(uid)
  );
  const hasPresentReceiptInVoice = (session.receipts || []).some(
    (r) => r.isPresent && r.userId !== joiningUserId && cafeChannel.members.has(r.userId)
  );

  if (!otherHumanPresentInVoice && !hasOtherPending && !hasPresentReceiptInVoice) {
    if (!session.receipts || session.receipts.length === 0) {
      await purgeSessionNow(cafeChannel, session._id, session.messageId);
      return null;
    }

    const { now, timeText } = getThaiDateTime();
    session.isActive = false;
    session.endTimeText = timeText;
    session.endedAt = now;
    session.receipts.forEach((r) => {
      if (r.isPresent) {
        r.isPresent = false;
        r.exitTimeText = timeText;
        r.exitedAt = now;
        r.exitReason = 'ปิดรอบระบบอัตโนมัติ';
      }
    });
    await renderAndSaveSessionEmbed(cafeChannel, session, true).catch(() => session.save().catch(() => null));
    return null;
  }

  return session;
}

// ==========================================
// 💢 5. กรณีอเลสเทียไม่พอใจจากการขอเปลี่ยนเมนู -> เตะออกพร้อมการ์ด V2 (ไม่บันทึกประวัติ)
// ==========================================
async function handleAletheaDispleasedKick(pending, attemptNum, cafeChannel, client) {
  const { userId, userName, actorUser, promptMsg } = pending;

  cleanupPendingEntry(pending);
  memory.pendingOrders.delete(userId);
  memory.cafeVerifiedUsers.delete(userId);

  if (promptMsg) {
    await promptMsg.delete().catch(() => null);
  }

  const angryLine = ANGRY_KICK_LINES[Math.floor(Math.random() * ANGRY_KICK_LINES.length)];
  const noticePayload = buildAngryKickPayload({
    userId,
    userName,
    avatarUrl: actorUser?.avatar,
    attemptNum,
    angryLine
  });

  const noticeMsg = await sendWithRetry(cafeChannel, noticePayload).catch(() => null);
  if (noticeMsg) {
    setTimeout(() => {
      noticeMsg.delete().catch(() => null);
    }, KICK_NOTICE_DELETE_MS);
  }

  memory.pendingUnmuteUsers.add(userId);

  try {
    const guild = cafeChannel.guild || client?.guilds?.cache?.first();
    const member =
      guild?.members?.cache?.get(userId) ||
      (guild ? await guild.members.fetch(userId).catch(() => null) : null);

    if (member?.voice?.channelId === CAFE_CHANNEL_ID) {
      await member.voice.disconnect(`อเลสเทียไม่พอใจจากการขอเปลี่ยนเมนูครั้งที่ ${attemptNum}`);
    } else if (memory.pendingOrders.size === 0) {
      await cleanupDraftEmbed(cafeChannel);
    }
  } catch (kickErr) {
    const guild = cafeChannel.guild || client?.guilds?.cache?.first();
    const member = guild?.members?.cache?.get(userId);
    if (member?.voice?.channelId) {
      await member.voice.setMute(false, 'ปลดไมค์คืนเมื่อไม่สามารถตัดการเชื่อมต่อได้').catch(() => null);
      memory.pendingUnmuteUsers.delete(userId);
    }

    if (memory.pendingOrders.size === 0 && memory.draftSessionEmbeds.has(CAFE_CHANNEL_ID)) {
      await cleanupDraftEmbed(cafeChannel);
    }
  }
}

// ==========================================
// ✅ 6. ยืนยันระดับความหวาน -> ปลด Mute -> บันทึก DB & บอร์ด V2 -> อเลสเทียตอบกลับพร้อมคุยทิ้งท้าย
// ==========================================
async function confirmMemberSweetness(userId, rawSweetnessText, client, memberMessage = null) {
  const pending = memory.pendingOrders.get(userId);
  if (!pending) return false;

  cleanupPendingEntry(pending);
  memory.pendingOrders.delete(userId);

  const savedResult = await (trackerQueue = trackerQueue.then(async () => {
    try {
      const cafeChannel = await getCafeChannel(client);
      if (!cafeChannel) return null;

      const sweetness = formatProfessionalSweetness(rawSweetnessText);
      const { rolledMenu, userName, actorUser, joinedAt } = pending;
      const drinkWithSweetness = `${rolledMenu.drinkName}${sweetness}`;
      const drinkWithTopping = rolledMenu.toppingName
        ? `${drinkWithSweetness} ${rolledMenu.toppingName}`
        : drinkWithSweetness;

      // 1. ปลด Server Mute ให้สมาชิกทันที
      const guild = cafeChannel.guild || client?.guilds?.cache?.first();
      const member =
        guild?.members?.cache?.get(userId) ||
        (guild ? await guild.members.fetch(userId).catch(() => null) : null);

      if (member?.voice?.channelId) {
        await member.voice.setMute(false, 'ระบุความหวานและรับเมนูคาเฟ่เรียบร้อยแล้ว').catch(() => null);
      }
      memory.pendingUnmuteUsers.delete(userId);

      // 2. ลบเฉพาะการ์ดถามความหวานของบอท (เก็บข้อความบอกความหวานของสมาชิกไว้เพื่อตอบกลับ)
      if (pending.promptMsg) {
        await pending.promptMsg.delete().catch(() => null);
      }

      // เช็กเผื่อสมาชิกหลุดออกห้องเสียงไปพอดีในจังหวะพิมพ์ส่ง -> ไม่บันทึกประวัติและไม่มอบสิทธิ์
      const stillInCafe = cafeChannel.members.has(userId) && member?.voice?.channelId === CAFE_CHANNEL_ID;
      if (!stillInCafe) {
        memory.cafeVerifiedUsers.delete(userId);
        const hMembers = cafeChannel.members.filter((m) => !m.user.bot);
        if (hMembers.size === 0 && memory.draftSessionEmbeds.has(CAFE_CHANNEL_ID)) {
          await cleanupDraftEmbed(cafeChannel);
        }
        return null;
      }

      // 🎟️ มอบสิทธิ์ผ่านด่านคาเฟ่ -> อนุญาตให้ย้ายไปใช้ห้องเสียงอื่นได้ในรอบการเชื่อมต่อนี้
      memory.cafeVerifiedUsers.add(userId);

      // 3. หักเหรียญทองจากกระเป๋าจริง (หากลงทะเบียนไว้แล้ว)
      let walletDeducted = 0;
      if (rolledMenu.totalPrice > 0) {
        const userDoc = await UserDB.findOne({ discordId: userId }).lean().catch(() => null);
        if (userDoc && typeof userDoc.walletBalance === 'number') {
          const nextBal = Math.max(0, userDoc.walletBalance - rolledMenu.totalPrice);
          walletDeducted = Math.max(0, userDoc.walletBalance - nextBal);
          await UserDB.updateOne({ discordId: userId }, { $set: { walletBalance: nextBal } }).catch(() => null);
        }
      }

      // 4. บันทึกลง MongoDB และอัปเดตบอร์ด V2
      const { now, dateKey } = getThaiDateTime();
      const enteredDate = joinedAt ? new Date(joinedAt) : now;
      const enterTimeText = enteredDate.toLocaleTimeString('th-TH', {
        timeZone: 'Asia/Bangkok',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      });

      const receiptObj = {
        userId,
        userName,
        userAvatar: actorUser.avatar,
        enterTimeText,
        enteredAt: enteredDate,
        exitTimeText: '',
        exitedAt: null,
        exitReason: '',
        isPresent: true,
        drinkName: rolledMenu.drinkName,
        sweetness,
        drinkPrice: rolledMenu.drinkPrice,
        toppingName: rolledMenu.toppingName,
        toppingPrice: rolledMenu.toppingPrice,
        dessertName: rolledMenu.dessertName,
        dessertPrice: rolledMenu.dessertPrice,
        totalPrice: rolledMenu.totalPrice
      };

      const logSummaryLine = `• ${userName}: ${drinkWithTopping}${rolledMenu.dessertName ? ` | ขนม: ${rolledMenu.dessertName}` : ''} (${rolledMenu.totalPrice} ${COIN_TEXT})`;

      const session = await CafeSession.findOne({ channelId: CAFE_CHANNEL_ID, isActive: { $ne: false } }).sort({ createdAt: -1 });

      if (!session) {
        const draft = memory.draftSessionEmbeds.get(CAFE_CHANNEL_ID);
        memory.draftSessionEmbeds.delete(CAFE_CHANNEL_ID);

        const sessionDateKey = draft?.dateKey || dateKey;
        const sessionStartTime = draft?.startTimeText || enterTimeText;
        const sessionCreatedAt = draft?.createdAt || enteredDate;

        const tempSession = {
          channelId: CAFE_CHANNEL_ID,
          dateKey: sessionDateKey,
          isActive: true,
          startTimeText: sessionStartTime,
          createdAt: sessionCreatedAt,
          authorName: actorUser.name,
          authorAvatar: actorUser.avatar,
          totalRevenue: rolledMenu.totalPrice,
          receipts: [receiptObj],
          logLines: [logSummaryLine]
        };

        const v2Payload = buildSessionV2Payload(cafeChannel, tempSession, false);

        let sessionMsg = null;
        if (draft?.message) {
          sessionMsg = await draft.message.edit(v2Payload).catch(() => null);
        }
        if (!sessionMsg) {
          sessionMsg = await sendWithRetry(cafeChannel, v2Payload);
        }

        await CafeSession.create({
          channelId: CAFE_CHANNEL_ID,
          messageId: sessionMsg.id,
          dateKey: sessionDateKey,
          isActive: true,
          logLines: [logSummaryLine],
          startTimeText: sessionStartTime,
          endTimeText: '',
          endedAt: null,
          authorName: actorUser.name,
          authorAvatar: actorUser.avatar,
          totalRevenue: rolledMenu.totalPrice,
          receipts: [receiptObj]
        });

        memory.sessionMsgCache.set(CAFE_CHANNEL_ID, sessionMsg);
      } else {
        if (!session.dateKey) session.dateKey = dateKey;
        if (!Array.isArray(session.receipts)) session.receipts = [];
        if (!Array.isArray(session.logLines)) session.logLines = [];

        session.receipts.push(receiptObj);
        session.logLines.push(logSummaryLine);
        if (session.logLines.length > 40) session.logLines = session.logLines.slice(-40);
        session.totalRevenue = Number(session.totalRevenue || 0) + rolledMenu.totalPrice;
        session.isActive = true;

        await renderAndSaveSessionEmbed(cafeChannel, session, false);
      }

      if (!memory.activeDeductions) memory.activeDeductions = new Map();
      memory.activeDeductions.set(userId, walletDeducted);

      liveBoardHub.pushCafeJoinOrder({
        channelId: CAFE_CHANNEL_ID,
        userId,
        userName,
        avatarUrl: actorUser?.avatar,
        drinkName: rolledMenu.drinkName,
        sweetness,
        toppingName: rolledMenu.toppingName,
        dessertName: rolledMenu.dessertName,
        totalPrice: rolledMenu.totalPrice
      });
      liveBoardHub.broadcastPresenceUpdate();

      return {
        cafeChannel,
        userName,
        actorUser,
        rolledMenu,
        sweetness,
        drinkWithTopping,
        rerollCount: Number(pending.rerollCount || 0),
        userDataDB: pending.userDataDB
      };
    } catch (err) {
      console.error('❌ [confirmMemberSweetness Error]:', err.message);
      return null;
    }
  }));

  if (!savedResult) return false;

  // 5. หลังใส่ความหวานและบันทึกออเดอร์เสร็จเรียบร้อย -> ให้ AI อเลสเทียพูดคุยทิ้งท้ายและตอบกลับลงข้อความเดิมของสมาชิก
  try {
    const {
      cafeChannel,
      userName,
      actorUser,
      rolledMenu,
      sweetness,
      drinkWithTopping,
      rerollCount,
      userDataDB
    } = savedResult;

    await cafeChannel.sendTyping().catch(() => null);

    const isFavorite = Boolean(
      userDataDB?.favoriteMenu &&
      userDataDB.favoriteMenu !== 'ขอคิดดูก่อน' &&
      String(userDataDB.favoriteMenu).trim() === rolledMenu.drinkName
    );

    const aiComment =
      typeof aiBarista.generateOrderClosingRemark === 'function'
        ? await aiBarista
            .generateOrderClosingRemark({
              userId,
              userName,
              drinkName: rolledMenu.drinkName,
              sweetness,
              rawSweetness: String(rawSweetnessText || '').trim(),
              toppingName: rolledMenu.toppingName,
              dessertName: rolledMenu.dessertName,
              totalPrice: rolledMenu.totalPrice,
              rerollCount,
              isFavorite,
              timeText: getThaiDateTime().timeText
            })
            .catch(() => '')
        : '';

    const customerLabel = formatPoliteCustomerName(userName);
    const mainReply =
      String(aiComment || '').trim() ||
      `เสิร์ฟ ${drinkWithTopping}${rolledMenu.dessertName ? ` คู่กับ ${rolledMenu.dessertName}` : ''} ให้เรียบร้อยแล้วค่ะ ${customerLabel}~✦`;

    const summaryParts = [`☕ ${drinkWithTopping}`];
    if (rolledMenu.dessertName) summaryParts.push(`🥐 ${rolledMenu.dessertName}`);
    summaryParts.push(`${Number(rolledMenu.totalPrice || 0).toLocaleString('en-US')} ${COIN_EMOJI}`);

    const replyContent = `${mainReply}\n-# ${summaryParts.join(' • ')}`;

    let repliedMsg = null;
    if (memberMessage && typeof memberMessage.reply === 'function') {
      repliedMsg = await memberMessage
        .reply({
          content: replyContent,
          allowedMentions: { repliedUser: true, parse: [] }
        })
        .catch(() => null);
    }

    if (!repliedMsg) {
      await sendWithRetry(cafeChannel, {
        content: `<@${userId}> ${replyContent}`,
        allowedMentions: { users: [userId] }
      }).catch(() => null);
    }

    if (CAFE_CHANNEL_ID === liveBoardHub.CAFE_CHANNEL_ID) {
      liveBoardHub.pushAiReply({
        channelId: CAFE_CHANNEL_ID,
        replyToName: userName,
        content: mainReply,
        botUser: client?.user
      });
    }
  } catch (replyErr) {
    console.error('❌ [confirmMemberSweetness Reply Error]:', replyErr.message);
  }

  return true;
}

// ==========================================
// 🚪 7. จัดการเหตุการณ์เข้า-ออกห้องเสียงคาเฟ่
// ==========================================
const processCafeEvent = async (oldState, newState, userName, userDataDB, client) => {
  const isChannelChange = oldState.channelId !== newState.channelId;
  const joinedCafe = isChannelChange && newState.channelId === CAFE_CHANNEL_ID;
  const leftCafe = isChannelChange && oldState.channelId === CAFE_CHANNEL_ID;
  if (!joinedCafe && !leftCafe) return;

  priceCatalog.syncPricesToDatabase().catch(() => null);

  const guild = newState.guild || oldState.guild;
  const cafeChannel = await getCafeChannel(client, guild);
  if (!cafeChannel) return;

  const memberObj = newState.member || oldState.member;
  const userId = memberObj?.id || '';
  const actorUser = {
    id: userId,
    name: userName,
    avatar:
      memberObj?.user?.displayAvatarURL({ extension: 'png', size: 128 }) ||
      'https://cdn.discordapp.com/embed/avatars/0.png'
  };

  // ==========================================
  // 🌸 ขาเข้า: สร้างบอร์ด V2 เปล่า -> Mute ไมค์ -> สุ่มเมนู -> การ์ด V2 ถามความหวาน + ปุ่มสุ่มใหม่
  // ==========================================
  if (joinedCafe) {
    if (memory.pendingOrders.has(userId)) {
      const oldPending = memory.pendingOrders.get(userId);
      cleanupPendingEntry(oldPending);
      if (oldPending.promptMsg) await oldPending.promptMsg.delete().catch(() => null);
      memory.pendingOrders.delete(userId);
    }

    const stillInCafe = cafeChannel.members.has(userId) && memberObj?.voice?.channelId === CAFE_CHANNEL_ID;
    if (!stillInCafe) return;

    await memberObj.voice.setMute(true, 'รอระบุความหวานสำหรับเมนูคาเฟ่').catch(() => null);

    const activeSession = await getOrCloseStaleActiveSessionOnJoin(cafeChannel, userId);
    if (!activeSession && !memory.draftSessionEmbeds.has(CAFE_CHANNEL_ID)) {
      const { now, dateKey, timeText } = getThaiDateTime();
      const draftData = {
        dateKey,
        startTimeText: timeText,
        createdAt: now,
        totalRevenue: 0,
        receipts: []
      };
      const blankPayload = buildSessionV2Payload(cafeChannel, draftData, false);
      const draftMsg = await sendWithRetry(cafeChannel, blankPayload).catch(() => null);

      if (draftMsg) {
        memory.draftSessionEmbeds.set(CAFE_CHANNEL_ID, {
          message: draftMsg,
          messageId: draftMsg.id,
          dateKey,
          startTimeText: timeText,
          createdAt: now
        });
      }
    }

    const rolledMenu = rollRandomCafeMenu(userDataDB);
    const promptPayload = buildSweetnessPromptPayload({
      userId,
      userName,
      avatarUrl: actorUser.avatar,
      drinkName: rolledMenu.drinkName,
      rerollCount: 0,
      rerollExpired: false
    });
    const promptMsg = await sendWithRetry(cafeChannel, promptPayload).catch(() => null);

    const stillPresentAfterSend = cafeChannel.members.has(userId) && memberObj?.voice?.channelId === CAFE_CHANNEL_ID;
    if (!stillPresentAfterSend) {
      if (promptMsg) await promptMsg.delete().catch(() => null);
      memory.pendingUnmuteUsers.add(userId);

      const remainingHumans = cafeChannel.members.filter((m) => !m.user.bot);
      if (remainingHumans.size === 0 && memory.draftSessionEmbeds.has(CAFE_CHANNEL_ID)) {
        await cleanupDraftEmbed(cafeChannel);
      }
      return;
    }

    const pendingRecord = {
      userId,
      userName,
      userDataDB,
      actorUser,
      rolledMenu,
      promptMsg,
      collector: null,
      rerollCount: 0,
      isProcessingReroll: false,
      joinedAt: Date.now()
    };

    memory.pendingOrders.set(userId, pendingRecord);

    // 🍪 เปิดตัวรับปุ่มกดสุ่มเครื่องดื่มใหม่บนการ์ด Components V2
    if (promptMsg) {
      const collector = promptMsg.createMessageComponentCollector({
        componentType: ComponentType.Button,
        filter: (i) => i.customId === REROLL_BUTTON_ID,
        time: REROLL_COLLECTOR_MS
      });

      pendingRecord.collector = collector;

      collector.on('collect', async (i) => {
        if (i.user.id !== userId) {
          await i
            .reply({
              content: `🔒 ปุ่มสุ่มเครื่องดื่มนี้สำหรับคุณ **${userName}** เท่านั้นค่ะ`,
              flags: MessageFlags.Ephemeral
            })
            .catch(() => null);
          return;
        }

        const activePending = memory.pendingOrders.get(userId);
        if (!activePending || activePending !== pendingRecord) {
          await i.deferUpdate().catch(() => null);
          collector.stop('stale');
          return;
        }
        if (activePending.isProcessingReroll || activePending.rerollCount >= MAX_REROLLS) {
          await i.deferUpdate().catch(() => null);
          return;
        }

        activePending.isProcessingReroll = true;
        await i.deferUpdate().catch(() => null);

        try {
          const attemptIdx = activePending.rerollCount;
          const attemptNum = attemptIdx + 1;
          const angryChance =
            REROLL_ANGRY_CHANCES[attemptIdx] ??
            REROLL_ANGRY_CHANCES[REROLL_ANGRY_CHANCES.length - 1];

          if (Math.random() < angryChance) {
            await handleAletheaDispleasedKick(activePending, attemptNum, cafeChannel, client);
            return;
          }

          activePending.rerollCount += 1;
          activePending.rolledMenu = rerollDrinkOnly(activePending.rolledMenu);

          const updatedPayload = buildSweetnessPromptPayload({
            userId,
            userName,
            avatarUrl: actorUser.avatar,
            drinkName: activePending.rolledMenu.drinkName,
            rerollCount: activePending.rerollCount,
            rerollExpired: false
          });
          await promptMsg.edit(updatedPayload).catch(() => null);

          if (activePending.rerollCount >= MAX_REROLLS) {
            collector.stop('max_rerolls');
          }
        } finally {
          activePending.isProcessingReroll = false;
        }
      });

      collector.on('end', async (_collected, reason) => {
        if (reason !== 'time') return;
        const activePending = memory.pendingOrders.get(userId);
        if (!activePending || activePending !== pendingRecord) return;

        const expiredPayload = buildSweetnessPromptPayload({
          userId,
          userName,
          avatarUrl: actorUser.avatar,
          drinkName: activePending.rolledMenu.drinkName,
          rerollCount: activePending.rerollCount,
          rerollExpired: true
        });
        await promptMsg.edit(expiredPayload).catch(() => null);
      });
    }
    return;
  }

  // ==========================================
  // 🚪 ขาออก: เคลียร์คิวรอความหวาน / กรองประวัติขยะ (เฉพาะคนหลุดออก < 1 นาที) / อัปเดตบอร์ด V2
  // ==========================================
  if (leftCafe) {
    const movedToOtherVoice = Boolean(newState.channelId && newState.channelId !== CAFE_CHANNEL_ID);

    if (!newState.channelId) {
      memory.cafeVerifiedUsers.delete(userId);
    }

    if (memory.pendingOrders.has(userId)) {
      const pending = memory.pendingOrders.get(userId);
      cleanupPendingEntry(pending);
      if (pending.promptMsg) await pending.promptMsg.delete().catch(() => null);
      memory.pendingOrders.delete(userId);

      if (movedToOtherVoice && newState.member?.voice?.channelId) {
        await newState.member.voice.setMute(false, 'ออกจากห้องคาเฟ่แล้ว').catch(() => null);
        memory.pendingUnmuteUsers.delete(userId);
      } else {
        memory.pendingUnmuteUsers.add(userId);
      }
    }

    const hMembers = cafeChannel.members.filter((m) => !m.user.bot);
    const isLastMember = hMembers.size === 0;

    if (isLastMember && memory.draftSessionEmbeds.has(CAFE_CHANNEL_ID)) {
      await cleanupDraftEmbed(cafeChannel);
    }

    const session = await CafeSession.findOne({ channelId: CAFE_CHANNEL_ID, isActive: { $ne: false } }).sort({ createdAt: -1 });
    if (!session) return;

    const { now, timeText } = getThaiDateTime();
    const isSleeping = memory.sleepingUsers?.has(userId);
    if (isSleeping) memory.sleepingUsers.delete(userId);

    if (!Array.isArray(session.receipts)) session.receipts = [];
    let targetIdx = -1;
    for (let i = session.receipts.length - 1; i >= 0; i--) {
      if (session.receipts[i].userId === userId && session.receipts[i].isPresent) {
        targetIdx = i;
        break;
      }
    }

    if (targetIdx !== -1) {
      const receipt = session.receipts[targetIdx];
      const enteredMs = receipt.enteredAt ? new Date(receipt.enteredAt).getTime() : Date.now();
      const stayDurationMs = Math.max(0, Date.now() - enteredMs);

      if (stayDurationMs < MIN_VALID_STAY_MS && !movedToOtherVoice) {
        session.receipts.splice(targetIdx, 1);
        session.totalRevenue = Math.max(0, Number(session.totalRevenue || 0) - Number(receipt.totalPrice || 0));

        const refundAmount = memory.activeDeductions?.get(userId) || 0;
        if (memory.activeDeductions) memory.activeDeductions.delete(userId);
        if (refundAmount > 0) {
          await UserDB.updateOne({ discordId: userId }, { $inc: { walletBalance: refundAmount } }).catch(() => null);
        }

        console.log(
          `[Cafe Garbage Filter] 🧹 ลบประวัติของ ${userName} เนื่องจากอยู่ในห้องเสียงเพียง ${Math.round(stayDurationMs / 1000)} วินาที (< 1 นาที)`
        );
      } else {
        if (memory.activeDeductions) memory.activeDeductions.delete(userId);
        receipt.isPresent = false;
        receipt.exitTimeText = timeText;
        receipt.exitedAt = now;
        receipt.exitReason = isSleeping
          ? 'หลับแล้วจึงส่งไปห้องนอน'
          : movedToOtherVoice
            ? 'ย้ายไปใช้งานห้องเสียงอื่น'
            : 'ออกจากคาเฟ่แล้ว';

        liveBoardHub.pushCafeLeave({
          channelId: CAFE_CHANNEL_ID,
          userId,
          userName,
          avatarUrl: actorUser?.avatar,
          exitReason: receipt.exitReason
        });
        liveBoardHub.broadcastPresenceUpdate();
      }
    }

    if (session.receipts.length === 0) {
      await purgeSessionNow(cafeChannel, session._id, session.messageId);
      return;
    }

    if (isLastMember) {
      session.isActive = false;
      session.endTimeText = timeText;
      session.endedAt = now;
      session.receipts.forEach((r) => {
        if (r.isPresent) {
          r.isPresent = false;
          r.exitTimeText = timeText;
          r.exitedAt = now;
          r.exitReason = 'ปิดรอบบริการ';
        }
      });
    }

    await renderAndSaveSessionEmbed(cafeChannel, session, isLastMember);
  }
};

module.exports = {
  async handleCafeWelcome(oldState, newState, userName, userDataDB, client) {
    trackerQueue = trackerQueue
      .then(() => processCafeEvent(oldState, newState, userName, userDataDB, client))
      .catch((err) => console.error('[Cafe Tracker Queue Error] ❌', err.message));
    return trackerQueue;
  },
  confirmMemberSweetness,
  confirmMemberOrder: confirmMemberSweetness,
  formatProfessionalSweetness
};