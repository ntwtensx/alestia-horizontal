const { PermissionFlagsBits } = require('discord.js');
const priceCatalog = require('../../utils/menuPriceCatalog');
const memory = require('../../utils/sharedMemory');
const voiceTracker = require('../modules/voiceTracker');
const aiBarista = require('../modules/aiBarista');
const hny2027Event = require('../modules/hny2027Event');
const { invalidateMemoryCache } = require('../modules/alestiaContext');
const liveBoardHub = require('../../utils/liveBoardHub');
const { fetchYouTubeMeta } = require('../../utils/youtubeMeta');
const UserDB = require('../../models/User');
const AlestiaMemory = require('../../models/AlestiaMemory');
const theme = require('../../config/theme');

const CAFE_CHANNEL_ID = theme.discordConfig?.cafeVoiceChannelId || '995629374722297946';
function extractAlestiaPrompt(content, botId) {
  const raw = String(content || '').trim();
  if (!raw || raw.startsWith('!')) return null;

  const hasBotMention = Boolean(botId && new RegExp(`<@!?${botId}>`).test(raw));
  const startsWithName = /^(?:อเลสเทีย|alestia)/i.test(raw);
  if (!startsWithName && !hasBotMention) return null;

  // แปลง @แท็กบอท และ Alestia เป็น "อเลสเทีย" เพื่อให้ AI เห็นประธานของประโยคครบถ้วน
  let normalized = raw;
  if (hasBotMention) {
    normalized = normalized.replace(new RegExp(`<@!?${botId}>`, 'g'), 'อเลสเทีย');
  }
  normalized = normalized
    .replace(/^alestia/i, 'อเลสเทีย')
    .replace(/\balestia\b/gi, 'อเลสเทีย')
    .replace(/\s+/g, ' ')
    .trim();

  // เช็กว่าพิมพ์เรียกชื่อเฉยๆ หรือมีข้อความต่อท้าย
  const remainder = normalized
    .replace(/อเลสเทีย/gi, '')
    .replace(/[\s,!?:;~….]+/g, '')
    .trim();

  // เรียกชื่อเฉยๆ -> ส่งค่าว่างให้ aiBarista ใช้โหมดทักกลับกวนๆ (หรือดูรูปแนบ)
  if (!remainder) return '';

  // ส่งข้อความเต็มทั้งประโยคโดยไม่ตัดคำว่า "อเลสเทีย" ออก
  return normalized;
}

function hasCafeStaffPermission(message) {
  const perms = message?.member?.permissions;
  if (!perms) return false;
  return perms.has(PermissionFlagsBits.ManageGuild) || perms.has(PermissionFlagsBits.Administrator);
}

async function resolveRequesterName(message) {
  const userDoc = await UserDB.findOne({ discordId: message.author.id })
    .select('nickname')
    .lean()
    .catch(() => null);
  const cleanNick = (userDoc?.nickname || '').trim().replace(/^คุณ\s*/, '');
  return cleanNick
    ? `คุณ${cleanNick}`
    : message.member?.displayName || message.author.displayName || message.author.username;
}

async function handleDeckCommand(message, deckName, arg) {
  const isMusic = deckName === 'music';
  const label = isMusic ? 'เพลง' : 'จอภาพ (กำลังดู)';
  const cmdHint = isMusic ? '!music' : '!yt';

  if (!arg) {
    return message.reply(
      `📺 พิมพ์ \`${cmdHint} <ลิงก์ YouTube>\` เพื่อเพิ่มคิว${label} หรือใช้ \`${cmdHint} skip / pause / play / stop\``
    );
  }

  const lower = arg.toLowerCase();
  if (/^(?:stop|off|clear|ปิด)$/i.test(lower)) {
    liveBoardHub.controlDeck(deckName, 'stop');
    const msg = await message.reply(`⏹️ หยุด${label}บน Live Board แล้วค่ะ`).catch(() => null);
    if (msg) setTimeout(() => msg.delete().catch(() => null), 6000);
    return;
  }
  if (/^(?:skip|next|ข้าม)$/i.test(lower)) {
    liveBoardHub.controlDeck(deckName, 'skip');
    const msg = await message.reply(`⏭️ ข้ามคิว${label}ไปรายการถัดไปแล้วค่ะ`).catch(() => null);
    if (msg) setTimeout(() => msg.delete().catch(() => null), 6000);
    return;
  }
  if (/^(?:pause|หยุดชั่วคราว)$/i.test(lower)) {
    liveBoardHub.controlDeck(deckName, 'pause');
    const msg = await message.reply(`⏸️ พัก${label}ชั่วคราวแล้วค่ะ`).catch(() => null);
    if (msg) setTimeout(() => msg.delete().catch(() => null), 6000);
    return;
  }
  if (/^(?:play|resume|เล่นต่อ)$/i.test(lower)) {
    liveBoardHub.controlDeck(deckName, 'play');
    const msg = await message.reply(`▶️ เล่น${label}ต่อแล้วค่ะ`).catch(() => null);
    if (msg) setTimeout(() => msg.delete().catch(() => null), 6000);
    return;
  }

  const meta = await fetchYouTubeMeta(arg);
  if (!meta) {
    return message.reply('⚠️ ไม่พบรหัสวิดีโอในลิงก์ YouTube นี้ค่ะ ลองส่งลิงก์เต็มจาก YouTube อีกครั้งนะคะ');
  }

  const requester = await resolveRequesterName(message);
  const res = liveBoardHub.enqueueItem(deckName, {
    ...meta,
    requestedBy: requester,
    requestedById: message.author.id
  });
  const icon = isMusic ? '🎵' : '📺';
  const statusLine =
    res.status === 'playing'
      ? `${icon} เปิด **${meta.title}** (${meta.channelName}) ในช่อง${label} โดย ${requester} เรียบร้อยค่ะ~✦`
      : `${icon} เพิ่ม **${meta.title}** (${meta.channelName}) เข้าคิว${label} ลำดับที่ #${res.position} โดย ${requester} ค่ะ~✦`;

  const okMsg = await message
    .reply({
      content: statusLine,
      allowedMentions: { repliedUser: true, parse: [] }
    })
    .catch(() => null);
  if (okMsg) setTimeout(() => okMsg.delete().catch(() => null), 7500);
}

async function handleSetNickCommand(message, rawArgs, activeClient) {
  if (!hasCafeStaffPermission(message)) {
    return message.reply({
      content: '🔐 คำสั่ง `!setnick` สงวนไว้สำหรับผู้ดูแลเซิร์ฟเวอร์ (Manage Server) เท่านั้นค่ะ',
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }

  const text = String(rawArgs || '').trim();
  if (!text || /^help$/i.test(text)) {
    return message.reply({
      content:
        '📝 **คำสั่งบันทึกชื่อเล่นสมาชิกเก่าขึ้นระบบ (`!setnick`):**\n' +
        '• เพิ่มทีละคน: `!setnick @user ชื่อเล่น` หรือ `!setnick <DiscordID> ชื่อเล่น`\n' +
        '• เพิ่มหลายคนพร้อมกัน (ขึ้นบรรทัดใหม่):\n' +
        '```\n!setnick\n@คน1 มายด์\n@คน2 เมฆ\n```\n' +
        '• เช็กคนที่ยังไม่มีชื่อเล่นในระบบ: `!setnick missing`',
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }

  // ดูรายชื่อสมาชิกในเซิร์ฟเวอร์ที่ยังไม่มี nickname ใน UserDB
  if (/^(?:missing|list|check)$/i.test(text)) {
    if (!message.guild) return message.reply('คำสั่งนี้ใช้ได้เฉพาะในเซิร์ฟเวอร์ค่ะ');
    await message.guild.members.fetch({ time: 4000 }).catch(() => null);

    const docs = await UserDB.find({ nickname: { $nin: ['', null] } })
      .select('discordId')
      .lean()
      .catch(() => []);
    const hasNickSet = new Set(docs.map((d) => String(d.discordId)));

    const missing = [...message.guild.members.cache.values()]
      .filter((m) => !m.user?.bot && !hasNickSet.has(m.id))
      .sort((a, b) => (a.displayName || '').localeCompare(b.displayName || ''));

    if (missing.length === 0) {
      return message.reply({
        content: '✅ สมาชิกทุกคนในเซิร์ฟเวอร์มีชื่อเล่นในระบบครบแล้วค่ะ!',
        allowedMentions: { repliedUser: true, parse: [] }
      });
    }

    const preview = missing
      .slice(0, 30)
      .map((m) => `- <@${m.id}> (${m.displayName || m.user.username})`)
      .join('\n');
    const extra = missing.length > 30 ? `\n-# ...และอีก ${missing.length - 30} คน` : '';

    return message.reply({
      content: `📋 **สมาชิกที่ยังไม่มีชื่อเล่นในระบบ (${missing.length} คน):**\n${preview}${extra}`,
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const saved = [];
  const failed = [];

  for (const line of lines.slice(0, 40)) {
    const match = line.match(/^(?:<@!?(\d{15,22})>|(\d{15,22}))[\s,:-]+(.+)$/);
    if (!match) {
      failed.push(`\`${line.slice(0, 45)}\` (รูปแบบไม่ถูกต้อง)`);
      continue;
    }

    const discordId = match[1] || match[2];
    const nickname = match[3].trim().slice(0, 60);
    if (!nickname) {
      failed.push(`<@${discordId}> (ไม่ได้ระบุชื่อเล่น)`);
      continue;
    }

    try {
      const member =
        message.guild?.members?.cache?.get(discordId) ||
        (await message.guild?.members?.fetch(discordId).catch(() => null));
      const userObj = member?.user || (await activeClient?.users?.fetch(discordId).catch(() => null));

      const fallbackName = member?.displayName || userObj?.globalName || userObj?.username || '';
      const fallbackUsername = userObj?.username || '';
      const fallbackAvatar = userObj?.displayAvatarURL?.({ extension: 'png', size: 256 }) || '';

      const existing = await UserDB.findOne({ discordId });
      if (existing) {
        existing.nickname = nickname;
        if (!existing.name && fallbackName) existing.name = fallbackName;
        if (!existing.username && fallbackUsername) existing.username = fallbackUsername;
        if (!existing.avatarUrl && fallbackAvatar) existing.avatarUrl = fallbackAvatar;
        await existing.save();
        saved.push(`• <@${discordId}> → **${nickname}** (อัปเดต)`);
      } else {
        await UserDB.create({
          discordId,
          nickname,
          name: fallbackName,
          username: fallbackUsername,
          avatarUrl: fallbackAvatar,
          isRegistered: false
        });
        saved.push(`• <@${discordId}> → **${nickname}** (เพิ่มใหม่)`);
      }
    } catch (err) {
      failed.push(`<@${discordId}> (${err?.message || 'บันทึกไม่สำเร็จ'})`);
    }
  }

  if (saved.length > 0) {
    invalidateMemoryCache();
  }

  const parts = [];
  if (saved.length > 0) {
    parts.push(`✅ **บันทึกชื่อเล่นขึ้นระบบเรียบร้อย (${saved.length} คน):**\n${saved.slice(0, 25).join('\n')}`);
    if (saved.length > 25) parts.push(`-# ...และอีก ${saved.length - 25} คน`);
  }
  if (failed.length > 0) {
    parts.push(`⚠️ **ไม่สำเร็จ (${failed.length} รายการ):**\n${failed.slice(0, 10).join('\n')}`);
  }

  return message.reply({
    content: parts.join('\n\n') || '⚠️ ไม่พบข้อมูลที่บันทึกได้ค่ะ พิมพ์ `!setnick help` เพื่อดูตัวอย่าง',
    allowedMentions: { repliedUser: true, parse: [] }
  });
}

async function handleMemoryCommand(message, rawArgs) {
  const isStaff = hasCafeStaffPermission(message);
  const parts = String(rawArgs || '').trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] || 'list').toLowerCase();

  if (sub === 'help') {
    return message.reply({
      content:
        '🧠 **คำสั่งความจำและชื่อเรียกเล่นของอเลสเทีย (`!mem`):**\n' +
        '• `!mem` — ดูชื่อเรียกเล่นและความจำที่อเลสเทียจำไว้เกี่ยวกับคุณ\n' +
        '• `!mem alias <ชื่อเล่น>` — เพิ่มชื่อเรียกเล่น (คั่นหลายชื่อด้วย `,` เช่น `!mem alias เอ, A`)\n' +
        '• `!mem unalias <ชื่อเล่น>` — ลบชื่อเรียกเล่นออก\n' +
        '• `!mem add <ข้อความ>` — เพิ่มเกร็ดความจำให้อเลสเทียจำไว้\n' +
        '• `!mem del <เลขข้อ>` — ลบความจำตามลำดับ\n' +
        '• `!mem clear` — ล้างความจำทั้งหมด (แอดมินสามารถแท็ก `@user` ต่อท้ายคำสั่งเพื่อจัดการให้เพื่อนได้)',
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }

  let targetId = message.author.id;
  let valueTokens = parts.slice(1);
  if (sub === 'list' && /^<@!?(\d{15,22})>$/.test(parts[0] || '')) {
    targetId = parts[0].match(/\d+/)[0];
    valueTokens = [];
  } else if (valueTokens[0] && /^<@!?(\d{15,22})>$/.test(valueTokens[0])) {
    const mentionedId = valueTokens[0].match(/\d+/)[0];
    if (mentionedId === message.author.id || isStaff || sub === 'list') {
      targetId = mentionedId;
      valueTokens = valueTokens.slice(1);
    } else {
      return message.reply('🔐 เฉพาะผู้ดูแลระบบเท่านั้นที่แก้ไขความจำหรือชื่อเรียกเล่นของคนอื่นได้ค่ะ');
    }
  }

  const valueText = valueTokens.join(' ').trim();

  if (sub === 'list' || /^<@!?(\d{15,22})>$/.test(sub)) {
    const doc = await AlestiaMemory.findOne({ discordId: targetId }).lean().catch(() => null);
    const aliases = Array.isArray(doc?.aliases) && doc.aliases.length > 0 ? doc.aliases.join(', ') : 'ยังไม่มี';
    const notes =
      Array.isArray(doc?.notes) && doc.notes.length > 0
        ? doc.notes.map((n, i) => `${i + 1}. ${n}`).join('\n')
        : '- ยังไม่มีความจำที่บันทึกไว้';

    return message.reply({
      content: `🧠 **ความจำของอเลสเทียเกี่ยวกับ <@${targetId}>**\n**ชื่อเรียกเล่น:** ${aliases}\n**สิ่งที่จำได้:**\n${notes}`,
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }

  if (sub === 'alias') {
    const list = valueText
      .split(',')
      .map((s) => s.trim().replace(/^คุณ\s*/, '').slice(0, 32))
      .filter(Boolean);
    if (list.length === 0) return message.reply('⚠️ พิมพ์ชื่อเรียกเล่นที่ต้องการเพิ่ม เช่น `!mem alias เอ`');

    const doc = (await AlestiaMemory.findOne({ discordId: targetId })) || new AlestiaMemory({ discordId: targetId });
    for (const a of list) {
      if (!doc.aliases.some((old) => old.toLowerCase() === a.toLowerCase())) {
        doc.aliases.push(a);
      }
    }
    doc.aliases = doc.aliases.slice(-8);
    await doc.save();
    invalidateMemoryCache();

    return message.reply({
      content: `✅ บันทึกชื่อเรียกเล่นของ <@${targetId}> แล้วค่ะ: **${doc.aliases.join(', ')}**`,
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }

  if (sub === 'unalias') {
    const clean = valueText.replace(/^คุณ\s*/, '').trim().toLowerCase();
    if (!clean) return message.reply('⚠️ พิมพ์ชื่อเรียกเล่นที่ต้องการลบ เช่น `!mem unalias เอ`');

    const doc = await AlestiaMemory.findOne({ discordId: targetId });
    if (!doc) return message.reply('ยังไม่มีชื่อเรียกเล่นบันทึกไว้ค่ะ');
    doc.aliases = doc.aliases.filter((a) => a.toLowerCase() !== clean);
    await doc.save();
    invalidateMemoryCache();
    return message.reply({
      content: `🗑️ ลบชื่อเรียกเล่นเรียบร้อยแล้วค่ะ (คงเหลือ: ${doc.aliases.join(', ') || 'ไม่มี'})`,
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }

  if (sub === 'add') {
    if (valueText.length < 2) return message.reply('⚠️ พิมพ์ข้อความที่อยากให้อเลสเทียจำ เช่น `!mem add ชอบกินชาเขียวไม่หวาน`');
    const doc = (await AlestiaMemory.findOne({ discordId: targetId })) || new AlestiaMemory({ discordId: targetId });
    const cleanNote = valueText.slice(0, 120);
    if (!doc.notes.some((n) => n.toLowerCase() === cleanNote.toLowerCase())) {
      doc.notes.push(cleanNote);
    }
    doc.notes = doc.notes.slice(-10);
    await doc.save();
    invalidateMemoryCache();
    return message.reply({
      content: `✅ อเลสเทียจำไว้ให้ <@${targetId}> แล้วค่ะ: "${cleanNote}"`,
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }

  if (sub === 'del' || sub === 'remove') {
    const idx = Number(valueText) - 1;
    const doc = await AlestiaMemory.findOne({ discordId: targetId });
    if (!doc || !Number.isInteger(idx) || idx < 0 || idx >= doc.notes.length) {
      return message.reply('⚠️ ระบุเลขข้อที่ถูกต้องจากคำสั่ง `!mem` ค่ะ');
    }
    const [removed] = doc.notes.splice(idx, 1);
    await doc.save();
    invalidateMemoryCache();
    return message.reply({
      content: `🗑️ ลบความจำข้อที่ ${idx + 1} ("${removed}") เรียบร้อยแล้วค่ะ`,
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }

  if (sub === 'clear') {
    await AlestiaMemory.findOneAndUpdate({ discordId: targetId }, { $set: { notes: [] } });
    invalidateMemoryCache();
    return message.reply({
      content: `🧹 ล้างโน้ตความจำทั้งหมดของ <@${targetId}> เรียบร้อยแล้วค่ะ (ยังคงชื่อเรียกเล่นไว้)`,
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }

  return message.reply('❓ ไม่พบคำสั่งย่อยนี้ พิมพ์ `!mem help` เพื่อดูวิธีใช้งานค่ะ');
}

module.exports = {
  name: 'messageCreate',
  once: false,
  async execute(message, client) {
    if (!message || message.author?.bot) return;
    const content = String(message.content || '').trim();
    const hasAttachment = Boolean(message.attachments?.size);
    const hasSticker = Boolean(message.stickers?.size);
    if (!content && !hasAttachment && !hasSticker) return;
    const activeClient = client || message.client;

    // 1. รับระดับความหวานจากสมาชิกที่กำลังรอปลดไมค์ในห้องเสียงคาเฟ่
    if (
      message.channel.id === CAFE_CHANNEL_ID &&
      memory.pendingOrders &&
      memory.pendingOrders.has(message.author.id) &&
      content &&
      !content.startsWith('!')
    ) {
      await voiceTracker.confirmMemberSweetness(message.author.id, content, activeClient, message);
      return;
    }

    // 2. คำสั่งส่ง YouTube ขึ้นจอภาพ (!yt / !watch) และคิวเพลง (!music / !song)
    if (message.channel.id === CAFE_CHANNEL_ID && /^!(?:yt|watch)(?:\s+|$)/i.test(content)) {
      const arg = content.replace(/^!(?:yt|watch)/i, '').trim();
      return handleDeckCommand(message, 'video', arg);
    }

    if (message.channel.id === CAFE_CHANNEL_ID && /^!(?:music|song|bgm)(?:\s+|$)/i.test(content)) {
      const arg = content.replace(/^!(?:music|song|bgm)/i, '').trim();
      return handleDeckCommand(message, 'music', arg);
    }

    // 3. คำสั่งบันทึกชื่อเล่นสมาชิกเก่าขึ้นระบบ (!setnick / !addnick / !nick — Admin)
    if (/^!(?:setnick|addnick|nick)(?:\s+|$)/i.test(content)) {
      const args = content.replace(/^!(?:setnick|addnick|nick)/i, '').trim();
      return handleSetNickCommand(message, args, activeClient);
    }

    // 4. คำสั่งจัดการเมนูพิเศษ (!cafe add / !cafe remove — เฉพาะผู้ดูแลระบบ)
    if (/^!cafe(?:\s+|$)/i.test(content)) {
      if (!hasCafeStaffPermission(message)) {
        return message.reply('🔐 คำสั่ง `!cafe` สงวนไว้สำหรับผู้ดูแลเซิร์ฟเวอร์ (Manage Server) เท่านั้นค่ะ');
      }

      const args = content.replace(/^!cafe/i, '').trim();
      const [subCmd, ...rest] = args.split(/\s+/);
      const menuName = rest.join(' ').trim();

      if (!subCmd || subCmd.toLowerCase() === 'help') {
        return message.reply(
          '🌈 **คำสั่งจัดการเมนูพิเศษ (Admin):**\n`!cafe add {ชื่อเมนู}` — เพิ่มเมนูระดับ **? • Create one**\n`!cafe remove {ชื่อเมนู}` — ลบเมนูระดับ **? • Create one**'
        );
      }

      if (subCmd.toLowerCase() === 'add') {
        const res = await priceCatalog.addMysteryMenuToCatalog(menuName);
        if (!res.ok) return message.reply(`⚠️ ${res.error}`);
        return message.reply(
          `🌈 เพิ่มเมนูพิเศษ **"${res.name}"** เข้าสู่หมวด **[ ? • Create one ]** (สุ่มราคา 199 - 999 เหรียญทอง) เรียบร้อยแล้วค่ะ!`
        );
      }

      if (subCmd.toLowerCase() === 'remove' || subCmd.toLowerCase() === 'del') {
        const res = await priceCatalog.removeMysteryMenuFromCatalog(menuName);
        if (!res.ok) return message.reply(`⚠️ ${res.error}`);
        return message.reply(`🗑️ ลบเมนู **"${res.name}"** ออกจากหมวด **[ ? • Create one ]** เรียบร้อยแล้วค่ะ!`);
      }
      return;
    }

    // 5. คำสั่งจัดการความจำและชื่อเรียกเล่นของอเลสเทีย (!mem)
    if (/^!mem(?:ory)?(?:\s+|$)/i.test(content)) {
      const args = content.replace(/^!mem(?:ory)?/i, '').trim();
      return handleMemoryCommand(message, args);
    }

    // 6. ส่งข้อความแชทสดจากห้องคาเฟ่ (995629374722297946) ขึ้น Live Board
    if (message.channel.id === CAFE_CHANNEL_ID) {
      const liveDisplayName = await resolveRequesterName(message);
      liveBoardHub.pushChatMessage(message, liveDisplayName);
    }

    // 6.5 คำสั่งกรณีพิเศษ: สวัสดีปีใหม่ 2027 (ส่งคำอวยพรด้านบวกครั้งเดียวทั้งเซิร์ฟเวอร์ ไม่ผ่าน AI กวน)
    if (content && (await hny2027Event.tryHandleHny2027Greeting(message, content))) {
      return;
    }
    // 7. ระบบ AI บาริสต้าอเลสเทีย (เรียกชื่อ/@แท็ก หรือเปิดโหมด /alestia-ai on ไว้)
    const directPrompt = content ? extractAlestiaPrompt(content, activeClient?.user?.id) : null;
    if (directPrompt !== null) {
      await aiBarista.handleAlestiaChat(message, directPrompt, { isAutoChat: false });
    } else if (!content.startsWith('!')) {
      const autoEnabled = await aiBarista.isAutoChatEnabled(message.author.id);
      if (autoEnabled) {
        await aiBarista.handleAlestiaChat(message, content, { isAutoChat: true });
      }
    }
  }
};