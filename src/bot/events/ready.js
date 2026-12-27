const { Events, ActivityType } = require('discord.js');
const theme = require('../../config/theme');
const memory = require('../../utils/sharedMemory');
const menuCatalog = require('../../utils/menuPriceCatalog');
const voiceManager = require('../modules/voiceManager');

async function syncSlashCommands(client) {
  const commandsData = [...client.commands.values()].map((cmd) => cmd.data.toJSON());
  const commandNames = commandsData.map((c) => `/${c.name}`).join(', ');

  const targetGuildId = theme.discordConfig?.guildId;
  const guild =
    (targetGuildId && (client.guilds.cache.get(targetGuildId) || (await client.guilds.fetch(targetGuildId).catch(() => null)))) ||
    client.guilds.cache.first();

  if (guild) {
    // 1. ซิงก์เข้าเซิร์ฟเวอร์โดยตรง (ขึ้นใน Discord ทันที และไม่ชนกับ Global Activity Entry Point type 4)
    await guild.commands.set(commandsData);
    console.log(
      `✅ [Slash Sync] ซิงก์คำสั่งเข้าเซิร์ฟเวอร์ "${guild.name}" สำเร็จ (${commandsData.length} คำสั่ง): ${commandNames}`
    );

    // 2. ลบคำสั่ง Global เก่าที่ไม่ใช่ Activity Entry Point (type !== 4) เพื่อไม่ให้คำสั่งขึ้นซ้ำในเซิร์ฟเวอร์
    try {
      const existingGlobal = await client.application.commands.fetch();
      const staleGlobal = existingGlobal.filter((cmd) => cmd.type !== 4);
      for (const [id, cmd] of staleGlobal) {
        await client.application.commands.delete(id).catch(() => null);
        console.log(`🧹 [Slash Sync] ล้างคำสั่ง Global ซ้ำซ้อน: /${cmd.name}`);
      }
    } catch (cleanErr) {
      console.warn('⚠️ [Slash Sync Cleanup]:', cleanErr?.message || cleanErr);
    }
    return;
  }

  // สำรองกรณีไม่พบ Guild: อัปเดต Global ทีละคำสั่งโดยไม่แตะ Entry Point (type === 4)
  const existing = await client.application.commands.fetch();
  const nonEntry = existing.filter((cmd) => cmd.type !== 4);
  const desiredNames = new Set(commandsData.map((c) => c.name));

  for (const data of commandsData) {
    const found = nonEntry.find((c) => c.name === data.name);
    if (found) {
      await client.application.commands.edit(found.id, data);
    } else {
      await client.application.commands.create(data);
    }
  }
  for (const [id, cmd] of nonEntry) {
    if (!desiredNames.has(cmd.name)) {
      await client.application.commands.delete(id).catch(() => null);
    }
  }
  console.log(`✅ [Slash Sync] ซิงก์คำสั่งแบบ Global สำเร็จ (${commandsData.length} คำสั่ง): ${commandNames}`);
}

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    console.log(`🌸 [Alestia] ${client.user.tag} ออนไลน์แล้ว!`);
    client.user.setActivity('กำลังดริปกาแฟที่ Horizontal ☕', {
      type: ActivityType.Custom,
      state: '☕ กำลังชงเครื่องดื่มต้อนรับสมาชิก Horizontal'
    });

    // 1. ซิงก์คำสั่ง Slash Commands ก่อนทันที เพื่อไม่ให้โดนขั้นตอนห้องเสียงขวาง
    try {
      await syncSlashCommands(client);
    } catch (err) {
      console.error('❌ [Slash Error]:', err?.message || err);
    }

    await menuCatalog.syncPricesToDatabase().catch((err) => {
      console.warn('⚠️ [Menu Sync]:', err?.message || err);
    });

    // 2. ส่งบอทเข้าประจำการในห้องเสียงคาเฟ่ทันที + เช็กซ้ำทุก 30 วินาที
    await voiceManager.connectToCafeVoice(client).catch((err) => {
      console.warn('⚠️ [Cafe Voice Connect]:', err?.message || err);
    });

    const guardInterval = setInterval(() => {
      const guild = client.guilds.cache.get(theme.discordConfig.guildId) || client.guilds.cache.first();
      const botVoiceChannelId = guild?.members?.me?.voice?.channelId;
      if (botVoiceChannelId !== theme.discordConfig.cafeVoiceChannelId) {
        voiceManager.connectToCafeVoice(client, true).catch(() => null);
      }
    }, 30000);
    if (typeof guardInterval.unref === 'function') guardInterval.unref();

    // 3. กู้คืนสิทธิ์ผ่านด่านคาเฟ่ให้สมาชิกที่นั่งอยู่ในห้องเสียงอื่นอยู่แล้วตอนบอทรีสตาร์ท
    try {
      const { guildId, cafeVoiceChannelId } = theme.discordConfig;
      const guild = client.guilds.cache.get(guildId) || client.guilds.cache.first();
      if (guild) {
        await guild.members.fetch().catch(() => null);
        let restoredCount = 0;
        guild.voiceStates.cache.forEach((vs) => {
          const member = vs.member;
          if (!member || member.user?.bot) return;
          if (vs.channelId && vs.channelId !== cafeVoiceChannelId) {
            memory.cafeVerifiedUsers.add(member.id);
            restoredCount += 1;
          }
        });
        if (restoredCount > 0) {
          console.log(`🎟️ [Voice Gatekeeper] กู้คืนสิทธิ์ห้องเสียงให้สมาชิกที่ออนไลน์อยู่แล้ว ${restoredCount} ท่าน`);
        }
      }
    } catch (err) {
      console.warn('⚠️ [Restore Gatekeeper]:', err.message);
    }
  }
};