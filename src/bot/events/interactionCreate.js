const crypto = require('crypto');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags
} = require('discord.js');
const theme = require('../../config/theme');
const memory = require('../../utils/sharedMemory');

// false (แนะนำ/ปลอดภัย) = ส่งแบบเห็นคนเดียว (Ephemeral) แล้วถอดปุ่มลิงก์ทิ้งทันทีที่กดเปิดเว็บ
// true = ส่งในห้องแชทแบบปกติแล้วสั่งลบข้อความหายวับทันทีที่กดเปิดเว็บ (และลบอัตโนมัติใน 45 วิ)
const DELETE_MESSAGE_COMPLETELY = false;
const LINK_EXPIRE_MS = DELETE_MESSAGE_COMPLETELY ? 45 * 1000 : 90 * 1000;

if (!memory.activeRegisterLinks) memory.activeRegisterLinks = new Map();

module.exports = {
  name: 'interactionCreate',
  once: false,
  async execute(interaction, client) {
    if (interaction.isButton()) {
      const { registerMessageId, memberRoleId, pinRoleId, registerButtonEmoji, registerButtonLabel } =
        theme.discordConfig;
      const isRegisterBtn =
        interaction.message?.id === registerMessageId ||
        interaction.customId === 'p_379468692615860226' ||
        interaction.customId === 'alestia_open_register' ||
        interaction.customId.toLowerCase().includes('register');

      if (isRegisterBtn) {
        if (interaction.member?.roles?.cache?.has(memberRoleId)) {
          return interaction.reply({
            content: `🪪 คุณมีบัตรสมาชิก <@&${memberRoleId}> อยู่แล้วค่ะ (สงวนสิทธิ์ลงทะเบียนเฉพาะผู้ที่ยังไม่มีบัตรสมาชิกนะคะ)`,
            flags: MessageFlags.Ephemeral
          });
        }

        const userId = interaction.user.id;

        const prevEntry = memory.activeRegisterLinks.get(userId);
        if (prevEntry) {
          memory.activeRegisterLinks.delete(userId);
          await prevEntry.consume('replaced').catch(() => null);
        }

        const rtoken = crypto.randomBytes(8).toString('hex');
        const personalUrl = `${theme.publicUrl}/register?id=${userId}&rtoken=${rtoken}`;

        const embed = new EmbedBuilder()
          .setColor(theme.colors.pastelPink)
          .setTitle(`🪪 ลิงก์ลงทะเบียนส่วนตัวของ ${interaction.user.displayName}`)
          .setDescription(
            `กดปุ่มด้านล่างเพื่อเข้าหน้าสมัครบัตรสมาชิกในนามของคุณได้เลยค่ะ (ระบบดึงโปรไฟล์ให้อัตโนมัติ)\n` +
              `✨ **รับทันทีเมื่อบันทึก:** <@&${memberRoleId}> และ <@&${pinRoleId}>\n` +
              `-# เมื่อกดเปิดหน้าเว็บแล้ว ข้อความลิงก์นี้จะถูกเคลียร์ทันทีค่ะ`
          )
          .setThumbnail(interaction.user.displayAvatarURL({ extension: 'png', size: 256 }))
          .setFooter({ text: theme.footerText });

        const linkBtn = new ButtonBuilder()
          .setLabel(`${registerButtonLabel} (${interaction.user.displayName})`)
          .setEmoji(registerButtonEmoji)
          .setStyle(ButtonStyle.Link)
          .setURL(personalUrl);

        const replyPayload = {
          embeds: [embed],
          components: [new ActionRowBuilder().addComponents(linkBtn)]
        };
        if (!DELETE_MESSAGE_COMPLETELY) {
          replyPayload.flags = MessageFlags.Ephemeral;
        }

        await interaction.reply(replyPayload);

        let consumed = false;
        const entry = {
          rtoken,
          timer: null,
          async consume(reason = 'opened') {
            if (consumed) return;
            consumed = true;
            if (entry.timer) clearTimeout(entry.timer);
            if (memory.activeRegisterLinks.get(userId) === entry) {
              memory.activeRegisterLinks.delete(userId);
            }

            if (DELETE_MESSAGE_COMPLETELY) {
              await interaction.deleteReply().catch(() => null);
              return;
            }

            const doneText =
              reason === 'opened'
                ? '✅ เปิดหน้าลงทะเบียนส่วนตัวเรียบร้อยแล้วค่ะ (ซ่อนลิงก์แล้ว กด *Dismiss message* เพื่อปิดได้ทันที)'
                : reason === 'replaced'
                  ? '🔄 สร้างลิงก์ลงทะเบียนใบใหม่ให้ด้านล่างแล้วค่ะ'
                  : '⏳ ลิงก์ลงทะเบียนหมดอายุแล้ว กรุณากดปุ่มรับบัตรสมาชิกใหม่อีกครั้งค่ะ';

            await interaction
              .editReply({ content: doneText, embeds: [], components: [] })
              .catch(() => null);
          }
        };

        entry.timer = setTimeout(() => {
          entry.consume('expired').catch(() => null);
        }, LINK_EXPIRE_MS);
        if (typeof entry.timer.unref === 'function') entry.timer.unref();

        memory.activeRegisterLinks.set(userId, entry);
        return;
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;
    const command = client.commands.get(interaction.commandName);
    if (!command) return;

    try {
      await command.execute(interaction, client);
    } catch (err) {
      console.error('❌ [Interaction Command Error]:', err?.message || err);
      const msg = {
        content: `🍓 ระบบขัดข้องชั่วคราว ลองใหม่อีกครั้งนะคะ`,
        flags: MessageFlags.Ephemeral
      };
      if (interaction.replied || interaction.deferred) await interaction.followUp(msg).catch(() => null);
      else await interaction.reply(msg).catch(() => null);
    }
  }
};