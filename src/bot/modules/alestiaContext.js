const { ChannelType, PermissionFlagsBits, ActivityType } = require('discord.js');
const mongoose = require('mongoose');
const UserDB = require('../../models/User');
const AlestiaMemory = require('../../models/AlestiaMemory');
const CafeSession = require('../../models/CafeSession');
const liveBoardHub = require('../../utils/liveBoardHub');
const theme = require('../../config/theme');

const CAFE_CHANNEL_ID = theme.discordConfig?.cafeVoiceChannelId || '995629374722297946';
const SAFE_USER_FIELDS =
  'discordId name username nickname inviter birthdayDay birthdayMonth birthdayText favoriteMenu likedMenu1 likedMenu2 likedMenus walletBalance isRegistered registeredAt updatedAt';

const DIR_CACHE_TTL_MS = 30 * 1000;
const GUILD_FETCH_TTL_MS = 10 * 60 * 1000;

let directoryCache = {
  users: [],
  userById: new Map(),
  memById: new Map(),
  updatedAt: 0
};
let lastGuildFetchAt = 0;

const thaiSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('th', { granularity: 'word' })
    : null;

const THAI_STOPWORDS = new Set([
  'อเลสเทีย', 'alestia', 'คุณ', 'พี่', 'น้อง', 'นาย', 'ไอ้', 'เจ้า', 'ตา', 'ยาย',
  'บอก', 'ว่า', 'จะ', 'ไม่', 'ใช่', 'เข้า', 'ออก', 'ดิส', 'ดิสคอร์ด', 'คาเฟ่', 'ร้าน', 'ห้อง', 'เซิฟ', 'เซิร์ฟ',
  'แท็ก', 'เรียก', 'ด่า', 'ชม', 'ทัก', 'ถาม', 'ตอบ', 'ให้', 'หน่อย', 'ที', 'สิ', 'นะ', 'คะ', 'ค่ะ', 'ครับ', 'จ้า', 'เลย',
  'อยู่', 'ไหน', 'ไหม', 'มั้ย', 'ใคร', 'อะไร', 'ทำ', 'ไร', 'เป็น', 'มี', 'เอา', 'ไป', 'มา', 'กับ', 'ของ', 'ที่', 'ใน',
  'นี้', 'นั้น', 'กัน', 'ด้วย', 'ได้', 'แล้ว', 'ยัง', 'ก็', 'แต่', 'หรือ', 'และ', 'ดู', 'ดวง', 'คน', 'ชื่อ', 'เล่น', 'เพลง', 'คลิป',
  'วันนี้', 'ตอนนี้', 'เมื่อกี้', 'ผม', 'ฉัน', 'หนู', 'เรา', 'เขา', 'มัน', 'เธอ', 'แก', 'มึง', 'กู'
]);

function invalidateMemoryCache() {
  directoryCache.updatedAt = 0;
}

function stripFancySymbols(raw) {
  return String(raw || '')
    .replace(/[^\p{L}\p{N}\s._-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanNickCore(raw) {
  return String(raw || '').trim().replace(/^คุณ\s*/, '').trim();
}

function getPreferredNameInfo(member, userDoc, fallbackUser = null) {
  const dbNick = String(userDoc?.nickname || '').trim();
  if (dbNick) {
    return {
      callName: dbNick,
      hasDbNickname: true,
      discordClean: stripFancySymbols(
        member?.displayName || fallbackUser?.globalName || userDoc?.name || fallbackUser?.username || userDoc?.username || ''
      )
    };
  }

  const rawDiscord = String(
    member?.displayName ||
      fallbackUser?.globalName ||
      fallbackUser?.displayName ||
      userDoc?.name ||
      fallbackUser?.username ||
      userDoc?.username ||
      'สมาชิก'
  ).trim();

  const cleaned = stripFancySymbols(rawDiscord) || rawDiscord;
  return {
    callName: cleaned,
    hasDbNickname: false,
    discordClean: cleaned
  };
}

function extractSearchTokens(text) {
  const raw = String(text || '').toLowerCase();
  const tokens = new Set();

  if (thaiSegmenter) {
    for (const seg of thaiSegmenter.segment(raw)) {
      if (!seg.isWordLike) continue;
      const w = seg.segment.trim();
      if (w.length >= 2 && !THAI_STOPWORDS.has(w)) {
        tokens.add(w);
      }
    }
  } else {
    for (const w of stripFancySymbols(raw).split(/[\s._-]+/)) {
      if (w.length >= 2 && !THAI_STOPWORDS.has(w)) tokens.add(w);
    }
  }

  // จับกรณี "คุณเอ", "พี่เจ", "น้องบี" (ชื่อสั้น 1-2 ตัวอักษรที่มีคำนำหน้า)
  const prefixedRe = /(?:คุณ|พี่|น้อง|ไอ้|ตา|ยาย|นาย|เจ้า)\s*([\p{L}\p{N}]{1,12})/gu;
  let m;
  while ((m = prefixedRe.exec(raw)) !== null) {
    const w = m[1].trim();
    if (w && !THAI_STOPWORDS.has(w)) tokens.add(w);
  }

  return [...tokens];
}

function scoreCandidateMatch(lowerPrompt, promptTokens, member, userDoc, memDoc) {
  let score = 0;

  const nickRaw = String(userDoc?.nickname || '').trim().toLowerCase();
  const nickCore = cleanNickCore(nickRaw);
  const discordRaw = String(member?.displayName || userDoc?.name || '').trim().toLowerCase();
  const discordClean = stripFancySymbols(discordRaw).toLowerCase();
  const username = String(member?.user?.username || userDoc?.username || '').trim().toLowerCase();
  const aliases = Array.isArray(memDoc?.aliases)
    ? memDoc.aliases.map((a) => cleanNickCore(a).toLowerCase()).filter(Boolean)
    : [];

  // 1. ตรงกับชื่อเล่นเต็มๆ หรือ Aliases
  if (nickCore.length >= 2 && lowerPrompt.includes(nickCore)) score += 100;
  for (const a of aliases) {
    if (a.length >= 2 && lowerPrompt.includes(a)) score += 95;
    else if (a.length === 1 && promptTokens.includes(a)) score += 85;
  }

  // 2. แตกคำย่อยจากชื่อดิสที่ล้างสัญลักษณ์แล้ว (เช่น "Mind.Manu" -> ["mind", "manu"])
  const discordWords = discordClean.split(/[\s._-]+/).filter((w) => w.length >= 2);
  const nickTokens = nickCore ? extractSearchTokens(nickCore) : [];

  for (const tok of promptTokens) {
    if (!tok || THAI_STOPWORDS.has(tok)) continue;

    // ตรงกับคำขึ้นต้นของ nickname (เช่น พิมพ์ "มายด์" -> ตรงกับ "มายด์ชาร์จแบตโทรศัพท์รึยัง")
    if (nickCore && (nickCore === tok || nickCore.startsWith(tok))) {
      score += tok.length >= 3 ? 85 : 65;
    } else if (nickTokens.includes(tok)) {
      score += tok.length >= 3 ? 55 : 35;
    }

    // ตรงกับ Aliases
    if (aliases.some((a) => a === tok || (tok.length >= 3 && a.startsWith(tok)))) {
      score += 80;
    }

    // ตรงกับชื่อดิสหรือ username
    if (discordWords.includes(tok)) {
      score += 65;
    } else if (username && (username === tok || (tok.length >= 3 && username.startsWith(tok)))) {
      score += 55;
    }
  }

  return score;
}

function getThaiDateParts() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const dayNames = {
    Sun: 'วันอาทิตย์',
    Mon: 'วันจันทร์',
    Tue: 'วันอังคาร',
    Wed: 'วันพุธ',
    Thu: 'วันพฤหัสบดี',
    Fri: 'วันศุกร์',
    Sat: 'วันเสาร์'
  };
  return {
    day: Number(map.day),
    month: Number(map.month),
    year: Number(map.year),
    timeText: `${map.hour}:${map.minute} น.`,
    weekdayTh: dayNames[map.weekday] || ''
  };
}

async function ensureGuildMembersCached(guild) {
  if (!guild) return;
  const now = Date.now();
  if (now - lastGuildFetchAt < GUILD_FETCH_TTL_MS && guild.members.cache.size >= 10) return;
  lastGuildFetchAt = now;
  await guild.members.fetch({ time: 3000 }).catch(() => null);
}

async function getDirectory() {
  const now = Date.now();
  if (directoryCache.updatedAt > 0 && now - directoryCache.updatedAt < DIR_CACHE_TTL_MS) {
    return directoryCache;
  }

  const dbReady = mongoose.connection.readyState === 1;
  const [users, memories] = dbReady
    ? await Promise.all([
        UserDB.find({}).select(SAFE_USER_FIELDS).sort({ updatedAt: -1 }).lean().catch(() => []),
        AlestiaMemory.find({}).select('discordId aliases notes').lean().catch(() => [])
      ])
    : [[], []];

  const userById = new Map();
  for (const u of users) {
    if (u?.discordId) userById.set(u.discordId, u);
  }

  const memById = new Map();
  for (const m of memories) {
    if (m?.discordId) memById.set(m.discordId, m);
  }

  directoryCache = { users, userById, memById, updatedAt: now };
  return directoryCache;
}

function describeVoiceFlags(voiceState) {
  if (!voiceState) return [];
  const tags = [];
  if (voiceState.streaming) tags.push('กำลังแชร์จอ');
  if (voiceState.selfVideo) tags.push('เปิดกล้อง');
  if (voiceState.selfDeaf || voiceState.serverDeaf) tags.push('ปิดหูฟัง');
  else if (voiceState.selfMute || voiceState.serverMute) tags.push('ปิดไมค์');
  return tags;
}

function describeActivity(member) {
  const acts = member?.presence?.activities;
  if (!Array.isArray(acts) || acts.length === 0) return '';
  const picked = acts.find(
    (a) => a && a.type !== ActivityType.Custom && a.name && !/^custom status$/i.test(a.name)
  );
  if (!picked) return '';

  if (picked.type === ActivityType.Listening) return `ฟัง ${picked.details || picked.name}`;
  if (picked.type === ActivityType.Playing) return `เล่น ${picked.name}`;
  if (picked.type === ActivityType.Watching) return `ดู ${picked.name}`;
  if (picked.type === ActivityType.Streaming) return `สตรีม ${picked.name}`;
  return '';
}

function isBirthdayToday(userDoc, thaiNow) {
  if (!userDoc) return false;
  return Number(userDoc.birthdayDay) === thaiNow.day && Number(userDoc.birthdayMonth) === thaiNow.month;
}

function formatDetailedMemberLine(uid, member, userDoc, memDoc, receiptMap, thaiNow, includeCafeDetails = false) {
  const nameInfo = getPreferredNameInfo(member, userDoc, member?.user);
  const parts = [];
  parts.push(`แท็กจริง: <@${uid}>`);
  if (nameInfo.hasDbNickname && nameInfo.discordClean && nameInfo.discordClean !== nameInfo.callName) {
    parts.push(`ชื่อดิส(ไว้อ้างอิงห้ามใช้เรียก): ${nameInfo.discordClean}`);
  }

  if (member?.voice?.channel) {
    const ch = member.voice.channel;
    const isCafe = ch.id === CAFE_CHANNEL_ID;
    const vFlags = describeVoiceFlags(member.voice);
    parts.push(
      `อยู่ในห้องเสียง ${isCafe ? 'คาเฟ่' : `"${ch.name}"`}${vFlags.length ? ` (${vFlags.join(', ')})` : ''}`
    );
  } else if (member) {
    const statusMap = { online: 'ออนไลน์', idle: 'ไม่อยู่ (Idle)', dnd: 'ห้ามรบกวน (DND)', offline: 'ออฟไลน์' };
    parts.push(statusMap[member.presence?.status] || 'ไม่ได้อยู่ในห้องเสียง');
  } else {
    parts.push('ไม่ได้อยู่ในห้องเสียง');
  }

  const act = describeActivity(member);
  if (act) parts.push(act);

  if (Array.isArray(memDoc?.aliases) && memDoc.aliases.length > 0) {
    parts.push(`ชื่อเรียกย่อ: ${memDoc.aliases.join(', ')}`);
  }

  if (userDoc?.inviter) parts.push(`คนชวนเข้าเซิร์ฟ: ${userDoc.inviter}`);
  if (userDoc?.birthdayText) {
    parts.push(
      isBirthdayToday(userDoc, thaiNow)
        ? `วันนี้เป็นวันเกิด! (${userDoc.birthdayText})`
        : `วันเกิด: ${userDoc.birthdayText}`
    );
  }

  const receipt = receiptMap.get(uid);
  if (receipt && receipt.drinkName) {
    const orderTxt = `${receipt.drinkName}${receipt.sweetness ? ' ' + receipt.sweetness : ''}${receipt.dessertName ? ' + ' + receipt.dessertName : ''}`;
    parts.push(`เพิ่งสั่งในรอบนี้: ${orderTxt}`);
  } else if (includeCafeDetails && userDoc?.favoriteMenu && userDoc.favoriteMenu !== 'ขอคิดดูก่อน') {
    parts.push(`เมนูโปรด: ${userDoc.favoriteMenu}`);
  }

  if (Array.isArray(memDoc?.notes) && memDoc.notes.length > 0) {
    parts.push(`ความจำเกี่ยวกับคนนี้: ${memDoc.notes.join(' ; ')}`);
  }

  return `- ชื่อที่ต้องใช้เรียก: "${nameInfo.callName}" | ${parts.join(' | ')}`;
}

async function resolveReferencedMembers(message, promptText, directory) {
  const guild = message.guild;
  if (!guild) return [];

  const speakerId = message.author.id;
  const botId = message.client?.user?.id;
  const scored = new Map();

  // 1. คนที่ถูก @mention โดยตรง
  if (message.mentions?.users?.size) {
    for (const u of message.mentions.users.values()) {
      if (u.id !== speakerId && u.id !== botId && !u.bot) scored.set(u.id, 1000);
    }
  }

  // 2. คนที่เจ้าของข้อความกด Reply ตอบกลับ
  if (message.reference?.messageId) {
    const refMsg = await message.fetchReference().catch(() => null);
    if (refMsg?.author && refMsg.author.id !== speakerId && refMsg.author.id !== botId && !refMsg.author.bot) {
      scored.set(refMsg.author.id, Math.max(scored.get(refMsg.author.id) || 0, 900));
    }
  }

  // 3. สแกนตัดคำภาษาไทย-อังกฤษเทียบกับทุกคนใน UserDB, AlestiaMemory และ Guild
  const lowerPrompt = String(promptText || '').toLowerCase();
  const promptTokens = extractSearchTokens(lowerPrompt);

  if (lowerPrompt.length >= 2) {
    const allIds = new Set([...directory.userById.keys(), ...directory.memById.keys()]);
    for (const m of guild.members.cache.values()) {
      if (!m.user?.bot) allIds.add(m.id);
    }

    for (const uid of allIds) {
      if (uid === speakerId || uid === botId) continue;
      const member = guild.members.cache.get(uid) || null;
      const doc = directory.userById.get(uid) || null;
      const mem = directory.memById.get(uid) || null;
      const sc = scoreCandidateMatch(lowerPrompt, promptTokens, member, doc, mem);
      if (sc >= 50) {
        scored.set(uid, Math.max(scored.get(uid) || 0, sc));
      }
    }
  }

  const topIds = [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([id]) => id);

  const results = [];
  for (const uid of topIds) {
    const member = guild.members.cache.get(uid) || (await guild.members.fetch(uid).catch(() => null));
    const doc = directory.userById.get(uid) || null;
    const mem = directory.memById.get(uid) || null;
    if (member || doc || mem) {
      results.push({ uid, member, doc, mem });
    }
  }
  return results;
}

function buildCompactRoster(guild, directory, speakerId, referencedIds) {
  const rows = [];
  const added = new Set();
  const botId = guild?.client?.user?.id;

  const pushEntry = (uid) => {
    if (!uid || uid === botId || added.has(uid)) return;
    const member = guild?.members?.cache?.get(uid) || null;
    if (member?.user?.bot) return;
    const doc = directory.userById.get(uid) || null;
    const mem = directory.memById.get(uid) || null;
    const info = getPreferredNameInfo(member, doc, member?.user);

    const refHints = [];
    if (info.hasDbNickname && info.discordClean && info.discordClean !== info.callName) {
      refHints.push(`ดิส:${info.discordClean}`);
    }
    if (Array.isArray(mem?.aliases) && mem.aliases.length > 0) {
      refHints.push(`ย่อ:${mem.aliases.slice(0, 3).join('/')}`);
    }
    const hintText = refHints.length > 0 ? ` (${refHints.join(', ')})` : '';
    const roleTag = uid === speakerId ? ' [ผู้พูดคนนี้]' : '';
    rows.push(`- ${info.callName}${roleTag} => แท็ก: <@${uid}>${hintText}`);
    added.add(uid);
  };

  // เรียงลำดับความสำคัญ: ผู้พูด -> คนที่ถูกเอ่ยถึง -> คนในห้องเสียง -> สมาชิกที่มีข้อมูลใน DB
  pushEntry(speakerId);
  for (const id of referencedIds) pushEntry(id);

  if (guild) {
    for (const m of guild.members.cache.values()) {
      if (rows.length >= 45) break;
      if (!m.user?.bot && m.voice?.channel) pushEntry(m.id);
    }
  }

  for (const u of directory.users) {
    if (rows.length >= 45) break;
    pushEntry(u.discordId);
  }

  return rows;
}

function buildVoiceSnapshot(message, directory, receiptMap) {
  const guild = message.guild;
  if (!guild) return { cafeLines: [], otherVoiceLines: [], speakerVoiceText: 'ไม่ได้อยู่ในห้องเสียง' };

  const requesterMember = message.member;
  const voiceChannels = guild.channels.cache.filter(
    (ch) =>
      ch &&
      (ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice) &&
      ch.members?.size > 0
  );

  const cafeLines = [];
  const otherVoiceLines = [];
  let speakerVoiceText = 'ไม่ได้อยู่ในห้องเสียง';

  const speakerVoice = requesterMember?.voice;
  if (speakerVoice?.channel) {
    const flags = describeVoiceFlags(speakerVoice);
    const chLabel =
      speakerVoice.channel.id === CAFE_CHANNEL_ID ? 'ห้องเสียงคาเฟ่' : `ห้องเสียง "${speakerVoice.channel.name}"`;
    speakerVoiceText = `${chLabel}${flags.length ? ` (${flags.join(', ')})` : ''}`;
  }

  for (const ch of voiceChannels.values()) {
    const isCafe = ch.id === CAFE_CHANNEL_ID;
    if (!isCafe && requesterMember) {
      const perms = ch.permissionsFor(requesterMember);
      if (!perms || !perms.has(PermissionFlagsBits.ViewChannel)) continue;
    }

    const humans = [...ch.members.values()].filter((m) => !m.user?.bot);
    if (humans.length === 0) continue;

    const memberTexts = humans.slice(0, 15).map((m) => {
      const doc = directory.userById.get(m.id);
      const info = getPreferredNameInfo(m, doc, m.user);
      const details = [];
      const vFlags = describeVoiceFlags(m.voice);
      if (vFlags.length) details.push(vFlags.join(', '));
      const act = describeActivity(m);
      if (act) details.push(act);
      if (isCafe) {
        const rec = receiptMap.get(m.id);
        if (rec?.drinkName) details.push(`สั่ง ${rec.drinkName}`);
      }
      const label = `${info.callName} (<@${m.id}>)`;
      return details.length > 0 ? `${label} [${details.join(' · ')}]` : label;
    });

    if (isCafe) cafeLines.push(`ห้องเสียงคาเฟ่ (${humans.length} คน): ${memberTexts.join(', ')}`);
    else otherVoiceLines.push(`ห้อง "${ch.name}" (${humans.length} คน): ${memberTexts.join(', ')}`);
  }

  return { cafeLines, otherVoiceLines, speakerVoiceText };
}

function buildLiveBoardStateLines() {
  if (typeof liveBoardHub.getAllDecksState !== 'function') return [];
  const decks = liveBoardHub.getAllDecksState();
  const lines = [];

  const v = decks?.video;
  if (v?.current) {
    lines.push(
      `จอกำลังดูบนเว็บไลฟ์: "${v.current.title}" ช่อง ${v.current.channelName} (${v.isPlaying ? 'กำลังเล่น' : 'หยุดชั่วคราว'}, คิวรอ ${v.queue?.length || 0})`
    );
  }
  const m = decks?.music;
  if (m?.current) {
    lines.push(
      `เพลงที่เปิดคลอในร้าน: "${m.current.title}" ช่อง ${m.current.channelName} (${m.isPlaying ? 'กำลังเล่น' : 'พักเพลง'}, คิวรอ ${m.queue?.length || 0})`
    );
  }
  return lines;
}

async function buildAlestiaLiveContext(message, promptText, includeCafeContext = false) {
  const thaiNow = getThaiDateParts();
  await ensureGuildMembersCached(message.guild);

  const [directory, activeSession] = await Promise.all([
    getDirectory(),
    CafeSession.findOne({ channelId: CAFE_CHANNEL_ID, isActive: { $ne: false } })
      .sort({ createdAt: -1 })
      .select('totalRevenue receipts startTimeText')
      .lean()
      .catch(() => null)
  ]);

  const receiptMap = new Map();
  if (Array.isArray(activeSession?.receipts)) {
    for (const r of activeSession.receipts) {
      if (r?.userId) receiptMap.set(r.userId, r);
    }
  }

  const speakerId = message.author.id;
  const speakerDoc = directory.userById.get(speakerId) || null;
  const speakerMem = directory.memById.get(speakerId) || null;
  const speakerInfo = getPreferredNameInfo(message.member, speakerDoc, message.author);
  const voiceSnap = buildVoiceSnapshot(message, directory, receiptMap);
  const referencedMembers = await resolveReferencedMembers(message, promptText, directory);

  // เก็บ ID สมาชิกทั้งหมดที่อนุญาตให้บอทแท็กได้จริง + แผนที่ชื่อสำหรับแสดงบนเว็บ Live Feed
  const allowedMentionIds = new Set([speakerId]);
  const nameById = new Map();
  nameById.set(speakerId, speakerInfo.callName);

  for (const u of directory.users) {
    if (!u?.discordId) continue;
    allowedMentionIds.add(u.discordId);
    const gm = message.guild?.members?.cache?.get(u.discordId) || null;
    nameById.set(u.discordId, getPreferredNameInfo(gm, u, gm?.user).callName);
  }
  if (message.guild) {
    for (const m of message.guild.members.cache.values()) {
      if (m.user?.bot) continue;
      allowedMentionIds.add(m.id);
      if (!nameById.has(m.id)) {
        nameById.set(m.id, getPreferredNameInfo(m, directory.userById.get(m.id), m.user).callName);
      }
    }
  }

  const todayBirthdays = directory.users
    .filter((d) => isBirthdayToday(d, thaiNow))
    .slice(0, 5)
    .map((d) => {
      const m = message.guild?.members?.cache?.get(d.discordId);
      return `${getPreferredNameInfo(m, d, m?.user).callName} (<@${d.discordId}>)`;
    });

  const sections = [];
  sections.push(
    `เวลาปัจจุบัน (ไทย): ${thaiNow.weekdayTh}ที่ ${thaiNow.day}/${thaiNow.month}/${thaiNow.year} เวลา ${thaiNow.timeText}`
  );

  // 1. ข้อมูลผู้พูด (คนที่กำลังพิมพ์สั่ง/คุยอยู่ตอนนี้)
  const speakerExtras = [
    `ชื่อที่ต้องใช้เรียกผู้พูด: "${speakerInfo.callName}"`,
    `แท็กผู้พูด: <@${speakerId}>`,
    `ตำแหน่งเสียงผู้พูดตอนนี้: ${voiceSnap.speakerVoiceText}`
  ];
  if (Array.isArray(speakerMem?.aliases) && speakerMem.aliases.length > 0) {
    speakerExtras.push(`ชื่อเรียกย่อของผู้พูด: ${speakerMem.aliases.join(', ')}`);
  }
  if (speakerDoc?.inviter) speakerExtras.push(`คนชวนเข้าเซิร์ฟ: ${speakerDoc.inviter}`);
  if (speakerDoc?.birthdayText) {
    speakerExtras.push(
      isBirthdayToday(speakerDoc, thaiNow)
        ? `วันนี้เป็นวันเกิดของผู้พูด! (${speakerDoc.birthdayText})`
        : `วันเกิดผู้พูด: ${speakerDoc.birthdayText}`
    );
  }
  const speakerAct = describeActivity(message.member);
  if (speakerAct) speakerExtras.push(`กิจกรรมตอนนี้: ${speakerAct}`);
  const speakerReceipt = receiptMap.get(speakerId);
  if (speakerReceipt?.drinkName) {
    speakerExtras.push(
      `ออเดอร์ในรอบนี้: ${speakerReceipt.drinkName}${speakerReceipt.sweetness ? ' ' + speakerReceipt.sweetness : ''}${speakerReceipt.dessertName ? ' + ' + speakerReceipt.dessertName : ''}`
    );
  }
  if (Array.isArray(speakerMem?.notes) && speakerMem.notes.length > 0) {
    speakerExtras.push(`ความจำระยะยาวเกี่ยวกับผู้พูด: ${speakerMem.notes.join(' ; ')}`);
  }
  sections.push(`ข้อมูลผู้พูด (คนที่กำลังพิมพ์ข้อความนี้):\n- ${speakerExtras.join('\n- ')}`);

  // 2. ข้อมูลบุคคลที่ถูกพูดถึงหรือถูกสั่งให้แท็กในข้อความนี้
  if (referencedMembers.length > 0) {
    const refLines = referencedMembers.map(({ uid, member, doc, mem }) =>
      formatDetailedMemberLine(uid, member, doc, mem, receiptMap, thaiNow, includeCafeContext)
    );
    sections.push(`บุคคลที่ถูกพูดถึง/เป้าหมายในข้อความนี้ (แยกคนละคนกับผู้พูด):\n${refLines.join('\n')}`);
  }

  // 3. สถานการณ์ห้องเสียงสด
  const voiceLines = [];
  if (voiceSnap.cafeLines.length > 0) voiceLines.push(...voiceSnap.cafeLines);
  else voiceLines.push('ห้องเสียงคาเฟ่: ตอนนี้ยังไม่มีใครนั่งอยู่ในห้องเสียงคาเฟ่');
  if (voiceSnap.otherVoiceLines.length > 0) voiceLines.push(...voiceSnap.otherVoiceLines.slice(0, 6));
  sections.push(`สถานการณ์ห้องเสียงในเซิร์ฟเวอร์ตอนนี้:\n- ${voiceLines.join('\n- ')}`);

  // 4. ทำเนียบสมาชิกย่อ (ช่วยให้ AI แยกทุกคนออกจากกันได้แม่นยำและแท็กถูกคนเสมอ)
  const roster = buildCompactRoster(
    message.guild,
    directory,
    speakerId,
    referencedMembers.map((r) => r.uid)
  );
  if (roster.length > 0) {
    sections.push(
      `ทำเนียบสมาชิกในเซิร์ฟเวอร์ (ใช้ชื่อหน้าลูกศรเพื่อเรียก และใช้ <@ID> เพื่อแท็กจริง ส่วนในวงเล็บไว้อ้างอิงเท่านั้นห้ามเอาไปเรียก):\n${roster.join('\n')}`
    );
  }

  // 5. บรรยากาศหน้าร้านสด
  const cafeStateLines = [...buildLiveBoardStateLines()];
  if (activeSession) {
    const orderCount = Array.isArray(activeSession.receipts) ? activeSession.receipts.length : 0;
    const rev = Number(activeSession.totalRevenue || 0).toLocaleString('en-US');
    cafeStateLines.push(`ยอดรอบคาเฟ่ปัจจุบัน: ${orderCount} แก้ว (${rev} เหรียญทอง)`);
  }
  if (todayBirthdays.length > 0) {
    cafeStateLines.push(`สมาชิกที่เกิดวันนี้: ${todayBirthdays.join(', ')}`);
  }
  if (cafeStateLines.length > 0) {
    sections.push(`บรรยากาศร้านตอนนี้:\n- ${cafeStateLines.join('\n- ')}`);
  }

  return {
    speakerDoc,
    speakerName: speakerInfo.callName,
    allowedMentionIds,
    nameById,
    contextBlock: sections.join('\n\n')
  };
}

module.exports = {
  buildAlestiaLiveContext,
  invalidateMemoryCache
};