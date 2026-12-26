const { PermissionFlagsBits } = require('discord.js');
const priceCatalog = require('../../utils/menuPriceCatalog');
const memory = require('../../utils/sharedMemory');
const voiceTracker = require('../modules/voiceTracker');
const aiBarista = require('../modules/aiBarista');
const liveBoardHub = require('../../utils/liveBoardHub');
const { fetchYouTubeMeta } = require('../../utils/youtubeMeta');
const UserDB = require('../../models/User');
const theme = require('../../config/theme');

const CAFE_CHANNEL_ID = theme.discordConfig?.cafeVoiceChannelId || '995629374722297946';
const ALESTIA_TRIGGER_REGEX = /^อเลสเทีย(?:[\s,!?:;~…]*([\s\S]*))?$/i;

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
  const res = liveBoardHub.enqueueItem(deckName, { ...meta, requestedBy: requester, requestedById: message.author.id });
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

module.exports = {
  name: 'messageCreate',
  once: false,
  async execute(message, client) {
    if (!message || message.author?.bot) return;
    const content = String(message.content || '').trim();
    const hasImageAttachment = Boolean(message.attachments?.size);
    if (!content && !hasImageAttachment) return;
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

    // 3. คำสั่งจัดการเมนูพิเศษ (!cafe add / !cafe remove — เฉพาะผู้ดูแลระบบ)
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

    // 4. ส่งข้อความแชทสดจากห้องคาเฟ่ (995629374722297946) ขึ้น Live Board
    if (message.channel.id === CAFE_CHANNEL_ID) {
      const liveDisplayName = await resolveRequesterName(message);
      liveBoardHub.pushChatMessage(message, liveDisplayName);
    }

    // 5. ระบบ AI บาริสต้าอเลสเทีย (ทำงานเฉพาะข้อความที่ขึ้นต้นด้วย "อเลสเทีย")
    if (content) {
      const aiMatch = content.match(ALESTIA_TRIGGER_REGEX);
      if (aiMatch) {
        const prompt = (aiMatch[1] || '').trim();
        await aiBarista.handleAlestiaChat(message, prompt);
      }
    }
  }
};