const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { setAutoChatMode } = require('../modules/aiBarista');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('alestia-ai')
    .setDescription('เปิดหรือปิดโหมดให้อเลสเทียพูดคุยตอบกลับคุณทุกข้อความโดยไม่ต้องเรียกชื่อ')
    .addStringOption((option) =>
      option
        .setName('mode')
        .setDescription('เลือกสถานะการทำงาน (on / off)')
        .setRequired(true)
        .addChoices(
          { name: 'on', value: 'on' },
          { name: 'off', value: 'off' }
        )
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const mode = interaction.options.getString('mode', true);
    const enabled = mode === 'on';

    await setAutoChatMode(interaction.user.id, enabled);

    const replyText = enabled
      ? 'อเลสเทียจะพูดคุยตอบกลับคุณทุกข้อความที่คุณส่งมานะคะ'
      : 'อเลสเทียจะไม่ตอบกลับหรือพูดคุยทุกข้อความที่คุณส่งแล้วค่ะ';

    await interaction.editReply({ content: replyText });
  }
};