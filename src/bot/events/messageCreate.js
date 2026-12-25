const { PermissionFlagsBits } = require('discord.js');
const priceCatalog = require('../../utils/menuPriceCatalog');
const memory = require('../../utils/sharedMemory');
const voiceTracker = require('../modules/voiceTracker');
const aiBarista = require('../modules/aiBarista');
const liveBoardHub = require('../../utils/liveBoardHub');
const UserDB = require('../../models/User');
const theme = require('../../config/theme');

const CAFE_CHANNEL_ID = theme.discordConfig?.cafeVoiceChannelId || '995629374722297946';
const ALESTIA_TRIGGER_REGEX = /^อเลสเทีย(?:[\s,!?:;~…]*([\s\S]*))?$/i;

function hasCafeStaffPermission(message) {
  const perms = message?.member?.permissions;
  if (!perms) return false;
  return perms.has(PermissionFlagsBits.ManageGuild) || perms.has(PermissionFlagsBits.Administrator);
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

    // ==========================================
    // 🍯 1. รับระดับความหวานจากสมาชิกที่กำลังรอปลดไมค์ในห้องเสียงคาเฟ่ (ลำดับสูงสุด)
    // ==========================================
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

    // ==========================================
    // 🌈 2. คำสั่งจัดการเมนูพิเศษ (!cafe add / !cafe remove — เฉพาะผู้ดูแลระบบ)
    // ==========================================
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

    // ==========================================
    // 💬 3. ส่งข้อความแชทสดจากห้องคาเฟ่ (995629374722297946) ขึ้น Live Board
    // ==========================================
    if (message.channel.id === CAFE_CHANNEL_ID) {
      const userDoc = await UserDB.findOne({ discordId: message.author.id })
        .select('nickname')
        .lean()
        .catch(() => null);
      const cleanNick = (userDoc?.nickname || '').trim().replace(/^คุณ\s*/, '');
      const liveDisplayName = cleanNick
        ? `คุณ${cleanNick}`
        : message.member?.displayName || message.author.displayName || message.author.username;

      liveBoardHub.pushChatMessage(message, liveDisplayName);
    }

    // ==========================================
    // ✨ 4. ระบบ AI บาริสต้าอเลสเทีย (ทำงานเฉพาะข้อความที่ขึ้นต้นด้วย "อเลสเทีย")
    // ==========================================
    if (content) {
      const aiMatch = content.match(ALESTIA_TRIGGER_REGEX);
      if (aiMatch) {
        const prompt = (aiMatch[1] || '').trim();
        await aiBarista.handleAlestiaChat(message, prompt);
      }
    }
  }
};