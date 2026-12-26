const { ChannelType, PermissionFlagsBits, ActivityType } = require('discord.js');
const UserDB = require('../../models/User');
const CafeSession = require('../../models/CafeSession');
const liveBoardHub = require('../../utils/liveBoardHub');
const theme = require('../../config/theme');

const CAFE_CHANNEL_ID = theme.discordConfig?.cafeVoiceChannelId || '995629374722297946';
const SAFE_USER_FIELDS =
  'discordId name username nickname inviter birthdayDay birthdayMonth birthdayText favoriteMenu likedMenu1 likedMenu2 likedMenus walletBalance isRegistered registeredAt';

const USER_CACHE_TTL_MS = 60 * 1000;
let userDirectoryCache = { list: [], byId: new Map(), updatedAt: 0 };

function cleanNick(raw) {
  return String(raw || '').trim().replace(/^คุณ\s*/, '');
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

async function getUserDirectory() {
  const now = Date.now();
  if (userDirectoryCache.list.length > 0 && now - userDirectoryCache.updatedAt < USER_CACHE_TTL_MS) {
    return userDirectoryCache;
  }

  const docs = await UserDB.find({})
    .select(SAFE_USER_FIELDS)
    .lean()
    .catch(() => []);

  const byId = new Map();
  for (const d of docs) {
    if (d?.discordId) byId.set(d.discordId, d);
  }
  userDirectoryCache = { list: docs, byId, updatedAt: now };
  return userDirectoryCache;
}

function formatDisplayName(member, userDoc, fallbackUser = null) {
  const nick = cleanNick(userDoc?.nickname);
  if (nick) return `คุณ${nick}`;
  return (
    member?.displayName ||
    userDoc?.name ||
    fallbackUser?.globalName ||
    fallbackUser?.displayName ||
    fallbackUser?.username ||
    userDoc?.username ||
    'สมาชิก'
  );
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
    (a) =>
      a &&
      a.type !== ActivityType.Custom &&
      a.name &&
      !/^custom status$/i.test(a.name)
  );
  if (!picked) return '';

  if (picked.type === ActivityType.Listening) {
    return `ฟัง ${picked.details || picked.name}`;
  }
  if (picked.type === ActivityType.Playing) {
    return `เล่น ${picked.name}`;
  }
  if (picked.type === ActivityType.Watching) {
    return `ดู ${picked.name}`;
  }
  if (picked.type === ActivityType.Streaming) {
    return `สตรีม ${picked.name}`;
  }
  return '';
}

function isBirthdayToday(userDoc, thaiNow) {
  if (!userDoc) return false;
  return Number(userDoc.birthdayDay) === thaiNow.day && Number(userDoc.birthdayMonth) === thaiNow.month;
}

function formatMemberSummary(member, userDoc, receiptMap, thaiNow, includeCafeDetails = false) {
  const uid = member?.id || userDoc?.discordId || '';
  const name = formatDisplayName(member, userDoc, member?.user);
  const parts = [];

  if (member?.voice?.channel) {
    const ch = member.voice.channel;
    const isCafe = ch.id === CAFE_CHANNEL_ID;
    const vFlags = describeVoiceFlags(member.voice);
    const vTxt = `อยู่ในห้องเสียง ${isCafe ? 'คาเฟ่' : `"${ch.name}"`}${vFlags.length ? ` (${vFlags.join(', ')})` : ''}`;
    parts.push(vTxt);
  } else if (member) {
    const statusMap = { online: 'ออนไลน์', idle: 'ไม่อยู่ (Idle)', dnd: 'ห้ามรบกวน (DND)', offline: 'ออฟไลน์' };
    const st = statusMap[member.presence?.status] || 'ไม่ได้อยู่ในห้องเสียง';
    parts.push(st);
  }

  const act = describeActivity(member);
  if (act) parts.push(act);

  if (userDoc?.isRegistered) {
    if (userDoc.inviter) parts.push(`คนชวนเข้าเซิร์ฟ: ${userDoc.inviter}`);
    if (userDoc.birthdayText) {
      parts.push(isBirthdayToday(userDoc, thaiNow) ? `วันนี้เป็นวันเกิด! (${userDoc.birthdayText})` : `วันเกิด: ${userDoc.birthdayText}`);
    }
  } else {
    parts.push('ยังไม่ได้ลงทะเบียนบัตรสมาชิก');
  }

  const receipt = receiptMap.get(uid);
  if (receipt && receipt.drinkName) {
    const orderTxt = `${receipt.drinkName}${receipt.sweetness ? ' ' + receipt.sweetness : ''}${receipt.dessertName ? ' + ' + receipt.dessertName : ''}`;
    parts.push(`เพิ่งสั่งในรอบนี้: ${orderTxt}`);
  } else if (includeCafeDetails && userDoc?.favoriteMenu && userDoc.favoriteMenu !== 'ขอคิดดูก่อน') {
    parts.push(`เมนูโปรด: ${userDoc.favoriteMenu}`);
  }

  return `- ${name}: ${parts.join(' | ')}`;
}

async function resolveReferencedMembers(message, promptText, directory) {
  const guild = message.guild;
  if (!guild) return [];

  const speakerId = message.author.id;
  const botId = message.client?.user?.id;
  const foundIds = new Set();

  // 1. สมาชิกที่ถูก @mention โดยตรงในข้อความ
  if (message.mentions?.users?.size) {
    for (const u of message.mentions.users.values()) {
      if (u.id !== speakerId && u.id !== botId && !u.bot) {
        foundIds.add(u.id);
      }
    }
  }

  // 2. เจ้าของข้อความที่ผู้พูดกด Reply ตอบกลับ
  if (message.reference?.messageId) {
    const refMsg = await message.fetchReference().catch(() => null);
    if (refMsg?.author && refMsg.author.id !== speakerId && refMsg.author.id !== botId && !refMsg.author.bot) {
      foundIds.add(refMsg.author.id);
    }
  }

  // 3. สแกนชื่อเล่น/ชื่อในข้อความเทียบกับฐานข้อมูลสมาชิกและคนในห้องเสียง
  const lowerPrompt = String(promptText || '').toLowerCase();
  if (lowerPrompt.length >= 2) {
    for (const doc of directory.list) {
      if (foundIds.size >= 4) break;
      if (!doc.discordId || doc.discordId === speakerId || foundIds.has(doc.discordId)) continue;

      const candidates = [cleanNick(doc.nickname), doc.name, doc.username]
        .map((s) => String(s || '').trim().toLowerCase())
        .filter((s) => s.length >= 2);

      if (candidates.some((c) => lowerPrompt.includes(c))) {
        foundIds.add(doc.discordId);
      }
    }

    if (foundIds.size < 4) {
      for (const m of guild.members.cache.values()) {
        if (foundIds.size >= 4) break;
        if (m.user?.bot || m.id === speakerId || foundIds.has(m.id)) continue;
        const dn = String(m.displayName || '').trim().toLowerCase();
        const un = String(m.user?.username || '').trim().toLowerCase();
        if ((dn.length >= 2 && lowerPrompt.includes(dn)) || (un.length >= 2 && lowerPrompt.includes(un))) {
          foundIds.add(m.id);
        }
      }
    }
  }

  const results = [];
  for (const uid of [...foundIds].slice(0, 4)) {
    const member =
      guild.members.cache.get(uid) || (await guild.members.fetch(uid).catch(() => null));
    const doc = directory.byId.get(uid) || null;
    if (member || doc) {
      results.push({ member, doc });
    }
  }
  return results;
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
    const chLabel = speakerVoice.channel.id === CAFE_CHANNEL_ID ? 'ห้องเสียงคาเฟ่' : `ห้องเสียง "${speakerVoice.channel.name}"`;
    speakerVoiceText = `${chLabel}${flags.length ? ` (${flags.join(', ')})` : ''}`;
  }

  for (const ch of voiceChannels.values()) {
    const isCafe = ch.id === CAFE_CHANNEL_ID;
    // ป้องกันการหลุดรายชื่อจากห้องเสียงลับที่ผู้ถามไม่มีสิทธิ์มองเห็น
    if (!isCafe && requesterMember) {
      const perms = ch.permissionsFor(requesterMember);
      if (!perms || !perms.has(PermissionFlagsBits.ViewChannel)) continue;
    }

    const humans = [...ch.members.values()].filter((m) => !m.user?.bot);
    if (humans.length === 0) continue;

    const memberTexts = humans.slice(0, 15).map((m) => {
      const doc = directory.byId.get(m.id);
      const name = formatDisplayName(m, doc, m.user);
      const details = [];
      const vFlags = describeVoiceFlags(m.voice);
      if (vFlags.length) details.push(vFlags.join(', '));
      const act = describeActivity(m);
      if (act) details.push(act);
      if (isCafe) {
        const rec = receiptMap.get(m.id);
        if (rec?.drinkName) details.push(`สั่ง ${rec.drinkName}`);
      }
      return details.length > 0 ? `${name} (${details.join(' · ')})` : name;
    });

    if (isCafe) {
      cafeLines.push(`ห้องเสียงคาเฟ่ (${humans.length} คน): ${memberTexts.join(', ')}`);
    } else {
      otherVoiceLines.push(`ห้อง "${ch.name}" (${humans.length} คน): ${memberTexts.join(', ')}`);
    }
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
  const [directory, activeSession] = await Promise.all([
    getUserDirectory(),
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

  const speakerDoc = directory.byId.get(message.author.id) || null;
  const speakerName = formatDisplayName(message.member, speakerDoc, message.author);
  const voiceSnap = buildVoiceSnapshot(message, directory, receiptMap);
  const mentionedMembers = await resolveReferencedMembers(message, promptText, directory);

  const todayBirthdays = directory.list
    .filter((d) => isBirthdayToday(d, thaiNow))
    .slice(0, 5)
    .map((d) => {
      const m = message.guild?.members?.cache?.get(d.discordId);
      return formatDisplayName(m, d, m?.user);
    });

  const sections = [];
  sections.push(
    `เวลาปัจจุบัน (ไทย): ${thaiNow.weekdayTh}ที่ ${thaiNow.day}/${thaiNow.month}/${thaiNow.year} เวลา ${thaiNow.timeText}`
  );

  // ข้อมูลผู้พูด
  const speakerExtras = [
    `ตำแหน่งเสียงผู้พูดตอนนี้: ${voiceSnap.speakerVoiceText}`,
    speakerDoc?.isRegistered ? 'สถานะสมาชิก: ลงทะเบียนบัตรสมาชิกแล้ว' : 'สถานะสมาชิก: ยังไม่ได้ลงทะเบียนบัตรสมาชิก'
  ];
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
  const speakerReceipt = receiptMap.get(message.author.id);
  if (speakerReceipt?.drinkName) {
    speakerExtras.push(
      `ออเดอร์ในรอบนี้: ${speakerReceipt.drinkName}${speakerReceipt.sweetness ? ' ' + speakerReceipt.sweetness : ''}${speakerReceipt.dessertName ? ' + ' + speakerReceipt.dessertName : ''}`
    );
  }
  sections.push(`ข้อมูลผู้พูด (${speakerName}):\n- ${speakerExtras.join('\n- ')}`);

  // สถานะห้องเสียงทั้งหมดในเซิร์ฟเวอร์ (เฉพาะห้องที่ผู้พูดมองเห็นได้)
  const voiceLines = [];
  if (voiceSnap.cafeLines.length > 0) {
    voiceLines.push(...voiceSnap.cafeLines);
  } else {
    voiceLines.push('ห้องเสียงคาเฟ่: ตอนนี้ยังไม่มีใครนั่งอยู่ในห้องเสียงคาเฟ่');
  }
  if (voiceSnap.otherVoiceLines.length > 0) {
    voiceLines.push(...voiceSnap.otherVoiceLines.slice(0, 6));
  }
  sections.push(`สถานการณ์ห้องเสียงในเซิร์ฟเวอร์ตอนนี้:\n- ${voiceLines.join('\n- ')}`);

  // รายละเอียดคนที่ถูกแท็กหรือถูกเอ่ยชื่อถึง
  if (mentionedMembers.length > 0) {
    const refLines = mentionedMembers.map(({ member, doc }) =>
      formatMemberSummary(member, doc, receiptMap, thaiNow, includeCafeContext)
    );
    sections.push(`ข้อมูลสมาชิกที่ถูกพูดถึงในข้อความนี้:\n${refLines.join('\n')}`);
  }

  // บรรยากาศหน้าร้านสด (คลิป/เพลงบนเว็บไลฟ์ + ยอดรอบนี้ + วันเกิดวันนี้)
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
    speakerName,
    contextBlock: sections.join('\n\n')
  };
}

module.exports = {
  buildAlestiaLiveContext
};