const fs = require('fs');
const path = require('path');
const {
  SlashCommandBuilder,
  AttachmentBuilder,
  ContainerBuilder,
  ButtonStyle,
  SeparatorSpacingSize,
  PermissionFlagsBits,
  MessageFlags
} = require('discord.js');
const theme = require('../../config/theme');

const FALLBACK_THUMBNAIL_URL = 'https://i.ibb.co/mrM7T7Cd/1.gif';
const LOCAL_THUMBNAIL_PATHS = [
  path.join(__dirname, '../../assets/images/download_1.gif'),
  path.join(__dirname, '../../assets/download_1.gif'),
  path.join(process.cwd(), 'download_1.gif')
];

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

function buildComponentsV2(thumbnailUrl) {
  return [
    new ContainerBuilder()
      .addMediaGalleryComponents((gallery) =>
        gallery.addItems((mediaGalleryItem) =>
          mediaGalleryItem.setURL('https://i.ibb.co/mrM7T7Cd/1.gif')
        )
      )
      .addSeparatorComponents((separator) =>
        separator.setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      )
      .addSectionComponents((section) =>
        section
          .addTextDisplayComponents((textDisplay) =>
            textDisplay.setContent(
              '## <a:m_rosewhite:1285463497051738183>ଓ <:a1:1513574918762004751><:a2:1513574921215803439><:a3:1513574922897854464><:a4:1513574925749719121><:a5:1513574934583050281><a:spkran:1513650594546712706>୨\n' +
                'ยินดีต้อนรับสู่ชุมชนของเรา! ไม่ชิล ไม่สะบาย สไตล์บ้านนอก ที่นี่พูดคุย จัดปาร์ตี้เล่นเกมในเวลาที่อื่นแม่งหลับไปแล้ว และแน่นอนว่าคุณสามารถแบ่งปันโพสต์หรือสิ่งที่น่าสนใจให้กับเพื่อนร่วมโลกได้ มาร่วมสร้างชิปหายในความทรงจำ ไปด้วยกัน!'
            )
          )
          .setThumbnailAccessory((thumbnail) => thumbnail.setURL(thumbnailUrl))
      )
      .addTextDisplayComponents((textDisplay) =>
        textDisplay.setContent(
          '**Discord - Complementary**\nอย่าลืมเช็ค <id:customize> และตามดู <id:guide> ด้วยนะ'
        )
      ),
    new ContainerBuilder()
      .addTextDisplayComponents((textDisplay) =>
        textDisplay.setContent(
          '## <a:m_rosewhite:1285463497051738183>ଓ <:r5:1513577164396564561><:r1:1513577162584625354><:r2:1513577152627478648><:r3:1513577156012146779><:r4:1513577160583938088><a:spkran:1513650594546712706>୨'
        )
      )
      .addTextDisplayComponents((textDisplay) =>
        textDisplay.setContent(
          'สอบถามมารยาทและความประพฤติที่พึงกระทำ ติดต่อ <@466602605024378901>\n' +
            'ทำตัวมีปัญหาแล้วอยากดัดนิสัยนิดหน่อย ติดต่อ <@419661308359606276>\n' +
            'ไม่อยากคุยกับสองตัวก่อนหน้า ติดต่อ <@724228329867182080>\n' +
            '-# - Mirosalva & Friends'
        )
      )
      .addSeparatorComponents((separator) => separator.setDivider(true))
      .addMediaGalleryComponents((gallery) =>
        gallery.addItems((mediaGalleryItem) =>
          mediaGalleryItem
            .setURL('https://i.ibb.co/Zzh6kh46/2.gif')
            .setSpoiler(true)
        )
      )
      .addSectionComponents((section) =>
        section
          .addTextDisplayComponents((textDisplay) =>
            textDisplay.setContent(
              '- บัตรสมาชิกสำหรับเก็บข้อมูล เช่น ชื่อเล่นและวันเกิดของคุณ เพื่อที่คุณจะได้รับสิทธิ์การเข้าใช้งานแบบสมบูรณ์'
            )
          )
          .setButtonAccessory((button) =>
            button
              .setStyle(ButtonStyle.Secondary)
              .setCustomId('p_379468692615860226')
              .setLabel('รับบัตรสมาชิก')
              .setEmoji({ id: '1513650594546712706', name: 'unknown', animated: true })
          )
      )
  ];
}

function resolveThumbnailSource(uploadedAttachment, existingMsg = null) {
  // 1. หากแนบไฟล์มาพร้อมคำสั่ง /setup-register
  if (uploadedAttachment?.url) {
    return {
      thumbnailUrl: 'attachment://download_1.gif',
      files: [new AttachmentBuilder(uploadedAttachment.url, { name: 'download_1.gif' })],
      keepAttachments: null,
      usedFallback: false
    };
  }

  // 2. หากมีไฟล์ download_1.gif อยู่ในเครื่อง/โปรเจกต์
  const localFile = LOCAL_THUMBNAIL_PATHS.find((p) => fs.existsSync(p));
  if (localFile) {
    return {
      thumbnailUrl: 'attachment://download_1.gif',
      files: [new AttachmentBuilder(localFile, { name: 'download_1.gif' })],
      keepAttachments: null,
      usedFallback: false
    };
  }

  // 3. หากแก้ไขข้อความเดิมที่มีไฟล์แนบ download_1.gif อยู่แล้ว
  const existingAtt = existingMsg?.attachments?.find((a) => a.name === 'download_1.gif');
  if (existingAtt) {
    return {
      thumbnailUrl: 'attachment://download_1.gif',
      files: [],
      keepAttachments: [existingAtt],
      usedFallback: false
    };
  }

  // 4. ไม่มีไฟล์แนบ -> ใช้รูปสำรองเพื่อให้ส่งผ่านโดยไม่ Error
  return {
    thumbnailUrl: FALLBACK_THUMBNAIL_URL,
    files: [],
    keepAttachments: null,
    usedFallback: true
  };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('setup-register')
    .setDescription('ส่งหรือแก้ไขการ์ดรับบัตรสมาชิกแบบ Components V2')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((opt) =>
      opt
        .setName('mode')
        .setDescription('เลือกรูปแบบการทำงาน')
        .setRequired(true)
        .addChoices(
          { name: 'แก้ไขเขียนทับข้อความเดิม (ID: 1524654022475120716 หรือลิงก์ที่ระบุ)', value: 'edit_target' },
          { name: 'ส่งข้อความการ์ดใบใหม่ในห้องลงทะเบียน (995314291043479602)', value: 'send_new' }
        )
    )
    .addStringOption((opt) =>
      opt
        .setName('target')
        .setDescription('ระบุ Message ID หรือวางลิงก์ข้อความ Discord (ว่างไว้ = ใช้ 1524654022475120716)')
        .setRequired(false)
    )
    .addAttachmentOption((opt) =>
      opt
        .setName('thumbnail')
        .setDescription('แนบไฟล์รูป download_1.gif สำหรับ Thumbnail มุมขวาของข้อความ (ไม่บังคับ)')
        .setRequired(false)
    ),

  async execute(interaction, client) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const mode = interaction.options.getString('mode');
    const rawTarget = interaction.options.getString('target');
    const uploadedThumb = interaction.options.getAttachment('thumbnail');
    const { registerChannelId, registerMessageId } = theme.discordConfig;

    if (mode === 'edit_target') {
      const parsed = parseMessageTarget(rawTarget, registerChannelId, registerMessageId);
      if (!parsed) {
        return interaction.editReply(
          '⚠️ รูปแบบ `target` ไม่ถูกต้องค่ะ กรุณาใส่เป็น **Message ID** หรือ **ลิงก์ข้อความ Discord เต็ม** นะคะ'
        );
      }

      try {
        const channel = await client.channels.fetch(parsed.channelId);
        if (!channel || !channel.isTextBased()) {
          return interaction.editReply(`⚠️ ไม่พบห้องแชท \`${parsed.channelId}\` หรือห้องนี้ไม่รองรับข้อความค่ะ`);
        }

        const msg = await channel.messages.fetch(parsed.messageId);
        if (msg.author.id !== client.user.id) {
          return interaction.editReply(
            `⚠️ ข้อความ \`${parsed.messageId}\` ถูกส่งโดย **${msg.author.tag}** (ไม่ใช่บอท Alestia)\n` +
              `Discord ไม่อนุญาตให้บอทแก้ไขข้อความของบัญชีอื่น กรุณาใช้โหมด **"ส่งข้อความการ์ดใบใหม่ในห้องลงทะเบียน"** แทนนะคะ`
          );
        }

        const thumb = resolveThumbnailSource(uploadedThumb, msg);
        const components = buildComponentsV2(thumb.thumbnailUrl);

        const editPayload = {
          components,
          flags: MessageFlags.IsComponentsV2
        };
        if (thumb.files.length > 0) editPayload.files = thumb.files;
        if (thumb.keepAttachments) editPayload.attachments = thumb.keepAttachments;

        // หากข้อความเดิมยังไม่เป็น Components V2 ต้องล้าง content และ embeds ออกก่อนอัปเกรด
        if (!msg.flags?.has(MessageFlags.IsComponentsV2)) {
          editPayload.content = null;
          editPayload.embeds = [];
        }

        await msg.edit(editPayload);

        const thumbNote = thumb.usedFallback
          ? '\n-# หมายเหตุ: ไม่พบไฟล์ `download_1.gif` จึงใช้รูปสำรองแทน (สามารถรันคำสั่งซ้ำพร้อมแนบไฟล์ในช่อง `thumbnail` เพื่อเปลี่ยนรูปได้ทันที)'
          : '';

        return interaction.editReply(
          `✅ แก้ไขเขียนทับข้อความการ์ด Components V2 เรียบร้อยแล้วค่ะ!\n🔗 ${msg.url}${thumbNote}`
        );
      } catch (err) {
        return interaction.editReply(
          `⚠️ ไม่สามารถแก้ไขข้อความ \`${parsed.messageId}\` ได้ (${err.message})`
        );
      }
    }

    // โหมด send_new
    try {
      const targetChannel =
        (await client.channels.fetch(registerChannelId).catch(() => null)) || interaction.channel;

      const thumb = resolveThumbnailSource(uploadedThumb, null);
      const components = buildComponentsV2(thumb.thumbnailUrl);

      const sendPayload = {
        components,
        flags: MessageFlags.IsComponentsV2
      };
      if (thumb.files.length > 0) sendPayload.files = thumb.files;

      const sentMsg = await targetChannel.send(sendPayload);

      const thumbNote = thumb.usedFallback
        ? '\n-# หมายเหตุ: ไม่พบไฟล์ `download_1.gif` จึงใช้รูปสำรองแทน (รันโหมดแก้ไขพร้อมแนบช่อง `thumbnail` เพื่อเปลี่ยนได้ทันที)'
        : '';

      return interaction.editReply(
        `🌸 ส่งการ์ดรับบัตรสมาชิก Components V2 ไปยังห้อง <#${targetChannel.id}> เรียบร้อยแล้วค่ะ!\n` +
          `🆔 Message ID ใหม่: \`${sentMsg.id}\`\n` +
          `🔗 ${sentMsg.url}${thumbNote}`
      );
    } catch (err) {
      return interaction.editReply(`❌ ส่งการ์ดไม่สำเร็จ: ${err.message}`);
    }
  }
};