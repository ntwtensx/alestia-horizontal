const parseCsvIds = (raw) =>
  String(raw || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

module.exports = {
  botName: 'Alestia',
  serverName: 'Horizontal',
  roleTitle: 'Barista & Server Concierge ☕',

  // โดเมนหน้าเว็บจริงบน Koyeb ของโปรเจกต์
  publicUrl: (
    process.env.PUBLIC_URL || 'https://cheerful-sande-ntwtensx-49047ca7.apps.mistral.run'
  ).replace(/\/+$/, ''),

  // ตั้งค่าระบบลงทะเบียน ยศ และห้องประจำคาเฟ่ Horizontal
  discordConfig: {
    guildId: process.env.GUILD_ID || '995310629562875984',
    registerChannelId: process.env.REGISTER_CHANNEL_ID || '995314291043479602',
    registerMessageId: process.env.REGISTER_MESSAGE_ID || '1524654022475120716',
    cafeVoiceChannelId: process.env.CAFE_CHANNEL_ID || '995629374722297946',
    sleepVoiceChannelId: process.env.SLEEP_VOICE_CHANNEL_ID || '',
    exemptVoiceChannelIds: parseCsvIds(process.env.EXEMPT_VOICE_CHANNEL_IDS),
    memberRoleId: process.env.MEMBER_ROLE_ID || '995343114854211654',
    pinRoleId: process.env.PIN_ROLE_ID || '1565847680893063278',
    registerButtonEmoji: {
      id: '1513650594546712706',
      name: 'spkran',
      animated: true
    },
    registerButtonLabel: 'รับบัตรสมาชิก'
  },

  // โทนสี Aesthetic Warm Oat (ใช้สำหรับ Discord Embed)
  colors: {
    latteCream: 0xFAF6F0,
    pastelPink: 0xFFD1DC,
    matchaGreen: 0xC1E1C1,
    caramelWarm: 0xC89670,
    lavenderMist: 0xE2D1F9,
    berryAlert: 0xB56576
  },

  // โทนสีหลัก Warm Oat & Espresso Ink สำหรับหน้าเว็บ
  webPalette: {
    background: '#FAF6F0',
    cardBg: '#FFFDF9',
    primaryAccent: '#B56576',
    secondaryAccent: '#D48A27',
    textMain: '#3A231E'
  },

  // ข้อความมาตรฐานท้ายกล่องข้อความของ Alestia
  footerText: '☕ Alestia Barista • Horizontal Chill & Aesthetic Cafe'
};