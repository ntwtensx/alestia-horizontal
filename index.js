require('dotenv').config();
const ffmpegPath = require('ffmpeg-static');
if (ffmpegPath) {
  process.env.FFMPEG_PATH = ffmpegPath;
}

const mongoose = require('mongoose');
const { Events, PermissionFlagsBits } = require('discord.js');
const { getVoiceConnection } = require('@discordjs/voice');
const connectDB = require('./src/config/db');
const botModule = require('./src/bot/botClient');
const createWebServer = require('./src/api/server');
const theme = require('./src/config/theme');

const PORT = Number(process.env.PORT) || 8000;

const REQUIRED_BOT_PERMISSIONS = (
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.ManageMessages |
  PermissionFlagsBits.EmbedLinks |
  PermissionFlagsBits.ReadMessageHistory |
  PermissionFlagsBits.AddReactions |
  PermissionFlagsBits.UseExternalEmojis |
  PermissionFlagsBits.Connect |
  PermissionFlagsBits.Speak |
  PermissionFlagsBits.MuteMembers |
  PermissionFlagsBits.MoveMembers |
  PermissionFlagsBits.ManageRoles
).toString();

let httpServer = null;
let discordClient = null;
let isShuttingDown = false;
let hasPrintedIdentity = false;

function printBotIdentityUrls(client, baseUrl) {
  if (!client?.user || hasPrintedIdentity) return;
  hasPrintedIdentity = true;

  const botId = client.user.id;
  const botTag = client.user.tag || client.user.username;
  const inviteUrl = `https://discord.com/oauth2/authorize?client_id=${botId}&permissions=${REQUIRED_BOT_PERMISSIONS}&scope=bot%20applications.commands`;
  const avatarUrl = client.user.displayAvatarURL({ extension: 'png', size: 256 });
  const guildCount = client.guilds?.cache?.size || 0;

  console.log(`\n🤖 ═══════════════ ALESTIA DISCORD BOT ONLINE ═══════════════`);
  console.log(`   ✨ ชื่อบอท:       ${botTag} (ID: ${botId})`);
  console.log(`   🏰 เซิร์ฟเวอร์:    ${guildCount} เซิร์ฟเวอร์`);
  console.log(`   🌐 Web Portal:   ${baseUrl}`);
  console.log(`   💓 Health Check: ${baseUrl}/health`);
  console.log(`   🔗 Bot Invite:   ${inviteUrl}`);
  console.log(`   🖼️  Bot Avatar:   ${avatarUrl}`);
  console.log(`════════════════════════════════════════════════════════════════\n`);
}

async function gracefulShutdown(signal, exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n🛑 [Shutdown] ได้รับสัญญาณ ${signal} กำลังปิดระบบอย่างปลอดภัย...`);

  const forceTimer = setTimeout(() => {
    console.warn('⚠️ [Shutdown] ปิดระบบเกินเวลาที่กำหนด บังคับปิดโปรเซสทันที');
    process.exit(exitCode || 1);
  }, 5000);
  if (typeof forceTimer.unref === 'function') forceTimer.unref();

  try {
    const targetGuildId = theme.discordConfig?.guildId;
    const voiceConn = targetGuildId ? getVoiceConnection(targetGuildId) : null;
    if (voiceConn) {
      voiceConn.destroy();
    }
  } catch (_) {}

  try {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  } catch (_) {}

  try {
    if (discordClient) {
      await discordClient.destroy();
    }
  } catch (_) {}

  try {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close(false);
    }
  } catch (_) {}

  clearTimeout(forceTimer);
  console.log('✅ [Shutdown] ปิดการเชื่อมต่อทั้งหมดเรียบร้อยแล้ว');
  process.exit(exitCode);
}

async function startHorizontalCafe() {
  try {
    console.log('☕ กำลังเปิดร้านคาเฟ่ Horizontal และปลุกบาริสต้า Alestia...');

    // 1. เชื่อมต่อฐานข้อมูล MongoDB
    if (typeof connectDB === 'function') {
      await connectDB();
    } else if (connectDB && typeof connectDB.connectDB === 'function') {
      await connectDB.connectDB();
    }

    // 2. เตรียมตัวบอท Alestia
    discordClient =
      typeof botModule === 'function'
        ? await botModule()
        : botModule.createBotClient
        ? await botModule.createBotClient()
        : botModule.client || botModule;

    // 3. เปิดระบบ Web Server
    const app = createWebServer(discordClient);
    const baseUrl = typeof app.getBaseUrl === 'function' ? app.getBaseUrl(PORT) : `http://localhost:${PORT}`;

    httpServer = app.listen(PORT, '0.0.0.0', () => {
      console.log(`🌐 [Web Server] เปิดให้บริการที่พอร์ต ${PORT} เรียบร้อยแล้ว!`);
      if (typeof app.printStartupSummary === 'function') {
        app.printStartupSummary(PORT);
      }
    });

    // 4. แสดง URL ของบอทครั้งเดียวเมื่อเชื่อมต่อ Discord สำเร็จ
    discordClient.once(Events.ClientReady, (readyClient) => {
      printBotIdentityUrls(readyClient, baseUrl);
    });

    // 5. ล็อกอินบอทเข้าสู่ Discord
    const token = process.env.DISCORD_TOKEN || process.env.TOKEN;
    if (!token) {
      console.error('❌ [Bot Error] ไม่พบค่า DISCORD_TOKEN ใน Environment Variables!');
    } else {
      await discordClient.login(token);
    }
  } catch (err) {
    console.error('❌ [Startup Error]:', err);
    process.exit(1);
  }
}

process.on('SIGINT', () => gracefulShutdown('SIGINT', 0));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM', 0));

process.on('unhandledRejection', (err) => {
  const msg = err?.message || String(err);
  if (msg.includes('Cannot perform IP discovery - socket closed')) {
    console.warn('⚠️ [Voice UDP] ซ็อกเก็ตปิดระหว่างทำ IP discovery (ระบบกำลังจัดการเชื่อมต่อใหม่อัตโนมัติ)');
    return;
  }
  console.error('⚠️ [Unhandled Rejection]:', err?.stack || msg);
});

process.on('uncaughtException', (err) => {
  console.error('💥 [Uncaught Exception]:', err?.stack || err?.message || err);
  gracefulShutdown('uncaughtException', 1);
});

startHorizontalCafe();