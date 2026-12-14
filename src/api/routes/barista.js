const router = require('express').Router();
const crypto = require('crypto');
const { ChannelType, EmbedBuilder } = require('discord.js');
const theme = require('../../config/theme');

function timingSafeEquals(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function requireAdminKey(req, res, next) {
  const expectedKey = String(process.env.ADMIN_API_KEY || '').trim();
  if (!expectedKey) {
    return res.status(503).json({
      ok: false,
      error: 'ปิดใช้งาน Barista Admin API ชั่วคราว (ยังไม่ได้ตั้งค่า ADMIN_API_KEY ใน Environment Variables)'
    });
  }

  const headerKey = req.get('x-admin-key') || '';
  const authHeader = req.get('authorization') || '';
  const bearerKey = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const providedKey = (headerKey || bearerKey).trim();

  if (!timingSafeEquals(providedKey, expectedKey)) {
    return res.status(401).json({ ok: false, error: 'ไม่มีสิทธิ์เข้าถึงคำสั่งผู้ดูแลระบบค่ะ 🔐' });
  }

  return next();
}

router.use(requireAdminKey);

// 1. ดึงรายชื่อเซิร์ฟเวอร์และห้องแชทที่ Alestia สามารถส่งข้อความได้
router.get('/channels', (req, res) => {
  const bot = req.app.get('bot');

  if (!bot || typeof bot.isReady !== 'function' || !bot.isReady()) {
    return res.status(503).json({ ok: false, error: 'ขณะนี้ Alestia กำลังเตรียมเปิดร้าน ยังไม่พร้อมใช้งานค่ะ' });
  }

  const channelsList = [];

  bot.guilds.cache.forEach((guild) => {
    guild.channels.cache
      .filter((ch) => ch.type === ChannelType.GuildText)
      .forEach((ch) => {
        channelsList.push({
          id: ch.id,
          name: ch.name,
          guildName: guild.name
        });
      });
  });

  res.json({ ok: true, channels: channelsList });
});

// 2. รับคำสั่งจากหน้าผู้ดูแลระบบเพื่อส่งการ์ดข้อความ (Embed) เข้าห้อง Discord
router.post('/announce', async (req, res) => {
  const bot = req.app.get('bot');
  if (!bot || typeof bot.isReady !== 'function' || !bot.isReady()) {
    return res.status(503).json({ ok: false, error: 'ขณะนี้ Alestia ยังไม่พร้อมใช้งานค่ะ' });
  }

  const channelId = String(req.body?.channelId || '').trim();
  const title = String(req.body?.title || '').trim().slice(0, 200);
  const message = String(req.body?.message || '').trim().slice(0, 3800);
  const colorKey = String(req.body?.colorKey || '').trim();

  if (!/^\d{15,21}$/.test(channelId) || !message) {
    return res.status(400).json({ ok: false, error: 'กรุณาระบุห้องแชทและพิมพ์ข้อความที่ต้องการเสิร์ฟค่ะ' });
  }

  try {
    const channel = await bot.channels.fetch(channelId);
    if (!channel || !channel.isTextBased()) {
      return res.status(404).json({ ok: false, error: 'ไม่พบห้องแชทที่ระบุ หรือห้องนี้ไม่รองรับข้อความค่ะ' });
    }

    const selectedColor = theme.colors[colorKey] || theme.colors.pastelPink;

    const embed = new EmbedBuilder()
      .setColor(selectedColor)
      .setTitle(title ? `☕ ${title}` : `🌸 ข้อความจากบาริสต้า ${theme.botName}`)
      .setDescription(message)
      .setFooter({ text: theme.footerText })
      .setTimestamp();

    await channel.send({ embeds: [embed] });

    res.json({
      ok: true,
      success: true,
      message: `เสิร์ฟข้อความไปยังห้อง #${channel.name} เรียบร้อยแล้วค่ะ! 🍰`
    });
  } catch (error) {
    console.error('❌ [Barista API Error]:', error.message);
    res.status(500).json({ ok: false, error: 'ไม่สามารถส่งข้อความเข้าห้องนั้นได้ (ตรวจสอบสิทธิ์บอทในห้องนั้นนะคะ)' });
  }
});

module.exports = {
  basePath: '/api/barista',
  router
};