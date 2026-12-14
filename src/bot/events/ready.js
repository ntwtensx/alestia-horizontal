const { Events, ActivityType, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const theme = require('../../config/theme');
const memory = require('../../utils/sharedMemory');
const menuCatalog = require('../../utils/menuPriceCatalog');
const voiceManager = require('../modules/voiceManager');

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    console.log(`🌸 [Alestia] ${client.user.tag} ออนไลน์แล้ว!`);
    client.user.setActivity('กำลังดริปกาแฟที่ Horizontal ☕', {
      type: ActivityType.Custom,
      state: '☕ กำลังชงเครื่องดื่มต้อนรับสมาชิก Horizontal'
    });

    await menuCatalog.syncPricesToDatabase();

    // 1. ส่งบอทเข้าประจำการในห้องเสียงคาเฟ่ทันที + เช็กซ้ำทุก 30 วินาที
    await voiceManager.connectToCafeVoice(client);
    const guardInterval = setInterval(() => {
      const guild = client.guilds.cache.get(theme.discordConfig.guildId) || client.guilds.cache.first();
      const botVoiceChannelId = guild?.members?.me?.voice?.channelId;
      if (botVoiceChannelId !== theme.discordConfig.cafeVoiceChannelId) {
        voiceManager.connectToCafeVoice(client, true).catch(() => null);
      }
    }, 30000);
    if (typeof guardInterval.unref === 'function') guardInterval.unref();

    // 2. กู้คืนสิทธิ์ผ่านด่านคาเฟ่ให้สมาชิกที่นั่งอยู่ในห้องเสียงอื่นอยู่แล้วตอนบอทรีสตาร์ท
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

    // 3. ซิงก์คำสั่ง Slash Commands
    try {
      const commandsData = client.commands.map((cmd) => cmd.data.toJSON());
      const existing = await client.application.commands.fetch();
      const entryPoints = existing.filter((cmd) => cmd.type === 4);

      if (entryPoints.size > 0) {
        try {
          await client.application.commands.set([
            ...commandsData,
            ...entryPoints.map((c) => ({ name: c.name, description: c.description || '', type: c.type }))
          ]);
        } catch (e) {
          if (e.code === 50240) {
            for (const [id] of entryPoints) await client.application.commands.delete(id);
            await client.application.commands.set(commandsData);
          } else throw e;
        }
      } else {
        await client.application.commands.set(commandsData);
      }
    } catch (err) {
      console.error('❌ [Slash Error]:', err.message);
    }

    // 4. ตรวจและคงชุดปุ่มลงทะเบียนสมาชิก 2 ปุ่มให้ตรงกับ /setup-register
    try {
      const { registerChannelId, registerMessageId, registerButtonEmoji, registerButtonLabel } =
        theme.discordConfig;

      const channel = await client.channels.fetch(registerChannelId).catch(() => null);
      if (channel?.isTextBased()) {
        const targetMsg = await channel.messages.fetch(registerMessageId).catch(() => null);
        if (targetMsg && targetMsg.author.id === client.user.id) {
          const directLinkBtn = new ButtonBuilder()
            .setLabel(registerButtonLabel)
            .setEmoji(registerButtonEmoji)
            .setStyle(ButtonStyle.Link)
            .setURL(`${theme.publicUrl}/register`);

          const autoIdBtn = new ButtonBuilder()
            .setCustomId('alestia_open_register')
            .setLabel('รับลิงก์กรอก ID อัตโนมัติ')
            .setStyle(ButtonStyle.Secondary);

          await targetMsg.edit({
            components: [new ActionRowBuilder().addComponents(directLinkBtn, autoIdBtn)]
          });
        }
      }
    } catch (err) {
      console.warn('⚠️ [Init Button]:', err.message);
    }
  }
};