const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  MessageFlags
} = require('discord.js');
const theme = require('../../config/theme');

function parseMessageTarget(rawTarget, defaultChannelId, defaultMessageId) {
  const input = String(rawTarget || '').trim();
  if (!input) {
    return { channelId: defaultChannelId, messageId: defaultMessageId };
  }

  const linkMatch = input.match(/discord(?:app)?\.com\/channels\/\d+\/(\d{15,21})\/(\d{15,21})/i);
  if (linkMatch) {
    return { channelId: linkMatch[1], messageId: linkMatch[2] };
  }

  if (/^\d{15,21}$/.test(input)) {
    return { channelId: defaultChannelId, messageId: input };
  }

  return null;
}

function buildSingleRegisterRow() {
  const { registerButtonEmoji, registerButtonLabel } = theme.discordConfig;
  const registerBtn = new ButtonBuilder()
    .setCustomId('alestia_open_register')
    .setLabel(registerButtonLabel || 'รับบัตรสมาชิก')
    .setEmoji(registerButtonEmoji)
    .setStyle(ButtonStyle.Primary);

  return new ActionRowBuilder().addComponents(registerBtn);
}

function buildRegisterCardEmbed() {
  const { registerButtonLabel, memberRoleId, pinRoleId } = theme.discordConfig;
  return new EmbedBuilder()
    .setColor(theme.colors.pastelPink)
    .setTitle(`🪪 จุดทำบัตรสมาชิกคาเฟ่ ${theme.serverName}`)
    .setDescription(
      `ยินดีต้อนรับสู่ **${theme.serverName} Cafe** ค่ะ! ☕\n` +
        `กดที่ปุ่ม **${registerButtonLabel}** ด้านล่างเพื่อรับลิงก์ส่วนตัวสำหรับลงทะเบียนในนามของคุณเองได้เลยค่ะ\n\n` +
        `🎁 **เมื่อลงทะเบียนสำเร็จจะได้รับ:**\n` +
        `• ยศสมาชิกประจำร้าน <@&${memberRoleId}>\n` +
        `• ยศยืนยันรหัส PIN <@&${pinRoleId}>\n` +
        `• เหรียญขวัญถุงเริ่มต้นสำหรับสั่งเครื่องดื่มในคาเฟ่`
    )
    .setFooter({ text: theme.footerText })
    .setTimestamp();
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('setup-register')
    .setDescription('ติดตั้งหรือแก้ไขปุ่ม "รับบัตรสมาชิก" (ปุ่มเดียวสร้างลิงก์ส่วนตัว)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((opt) =>
      opt
        .setName('mode')
        .setDescription('เลือกรูปแบบการติดตั้งหรือแก้ไขข้อความ')
        .setRequired(true)
        .addChoices(
          { name: 'แก้ไขเฉพาะปุ่มบนข้อความเดิม (คงเนื้อหาเดิมไว้)', value: 'edit_button' },
          { name: 'เขียนทับทั้งเนื้อหา Embed และปุ่มบนข้อความเดิม', value: 'overwrite_all' },
          { name: 'ส่งการ์ดพร้อมปุ่มใบใหม่ในห้องลงทะเบียน (995314291043479602)', value: 'send_new' }
        )
    )
    .addStringOption((opt) =>
      opt
        .setName('target')
        .setDescription('ระบุ Message ID หรือวางลิงก์ข้อความ Discord (ว่างไว้ = ใช้ข้อความ 1524654022475120716)')
        .setRequired(false)
    ),

  async execute(interaction, client) {
    const mode = interaction.options.getString('mode');
    const rawTarget = interaction.options.getString('target');
    const { registerChannelId, registerMessageId, registerButtonLabel } = theme.discordConfig;

    const row = buildSingleRegisterRow();
    const embed = buildRegisterCardEmbed();

    if (mode === 'edit_button' || mode === 'overwrite_all') {
      const parsed = parseMessageTarget(rawTarget, registerChannelId, registerMessageId);
      if (!parsed) {
        return interaction.reply({
          content:
            '⚠️ รูปแบบ `target` ไม่ถูกต้องค่ะ กรุณาใส่เป็น **Message ID** (ตัวเลข 15–21 หลัก) หรือ **ลิงก์ข้อความ Discord เต็ม** นะคะ',
          flags: MessageFlags.Ephemeral
        });
      }

      try {
        const channel = await client.channels.fetch(parsed.channelId);
        if (!channel || !channel.isTextBased()) {
          return interaction.reply({
            content: `⚠️ ไม่พบห้องแชท \`${parsed.channelId}\` หรือห้องนี้ไม่รองรับข้อความค่ะ`,
            flags: MessageFlags.Ephemeral
          });
        }

        const msg = await channel.messages.fetch(parsed.messageId);

        if (msg.author.id !== client.user.id) {
          return interaction.reply({
            content:
              `⚠️ ข้อความ \`${parsed.messageId}\` ถูกส่งโดย **${msg.author.tag}** (ไม่ใช่บอท Alestia)\n` +
              `Discord ไม่อนุญาตให้บอทแก้ไขข้อความของบัญชีอื่น กรุณาใช้โหมด **"ส่งการ์ดพร้อมปุ่มใบใหม่ในห้องลงทะเบียน"** แทนนะคะ`,
            flags: MessageFlags.Ephemeral
          });
        }

        if (mode === 'overwrite_all') {
          await msg.edit({ content: '', embeds: [embed], components: [row] });
        } else {
          await msg.edit({ components: [row] });
        }

        return interaction.reply({
          content:
            `✅ ${mode === 'overwrite_all' ? 'เขียนทับการ์ดและปุ่ม' : 'อัปเดตปุ่ม'} **${registerButtonLabel}** (ปุ่มเดียว) บนข้อความเรียบร้อยแล้วค่ะ!\n` +
            `🔗 ${msg.url}`,
          flags: MessageFlags.Ephemeral
        });
      } catch (err) {
        return interaction.reply({
          content: `⚠️ ไม่สามารถแก้ไขข้อความ \`${parsed.messageId}\` ในห้อง \`${parsed.channelId}\` ได้ (${err.message})`,
          flags: MessageFlags.Ephemeral
        });
      }
    }

    const targetChannel =
      (await client.channels.fetch(registerChannelId).catch(() => null)) || interaction.channel;

    const sentMsg = await targetChannel.send({ embeds: [embed], components: [row] });

    return interaction.reply({
      content:
        `🌸 ส่งการ์ดรับบัตรสมาชิก (ปุ่มเดียว) ไปยังห้อง <#${targetChannel.id}> เรียบร้อยแล้วค่ะ!\n` +
        `🆔 Message ID ใหม่: \`${sentMsg.id}\`\n` +
        `🔗 ${sentMsg.url}`,
      flags: MessageFlags.Ephemeral
    });
  }
};