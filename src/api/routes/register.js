const router = require('express').Router();
const UserDB = require('../../models/User');
const theme = require('../../config/theme');
const menuCatalog = require('../../utils/menuPriceCatalog');

const {
  guildId: TARGET_GUILD_ID,
  cafeVoiceChannelId: CAFE_CHANNEL_ID,
  memberRoleId: MEMBER_ROLE_ID,
  pinRoleId: PIN_ROLE_ID
} = theme.discordConfig;

const STARTER_COINS_GRANT = 300;
const THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
];

// ล็อกป้องกันการยิงส่งฟอร์มพร้อมกัน 2 ครั้งติดกันเพื่อรับเหรียญขวัญถุงเบิ้ล
const inFlightRegistrations = new Set();

function formatMemberPayload(discordId, member, dbDoc, inCafeVoice = false) {
  const topRole = member?.roles?.highest;
  const roleColor = topRole?.hexColor && topRole.hexColor !== '#000000' ? topRole.hexColor : '#D48A9E';
  const storedPin = String(dbDoc?.pin || dbDoc?.casinoPin || '').trim();
  const hasMemberRole = Boolean(member?.roles?.cache?.has(MEMBER_ROLE_ID));

  return {
    discordId,
    username: member?.user?.username || dbDoc?.username || dbDoc?.name || `User-${discordId.slice(-4)}`,
    displayName: member?.displayName || dbDoc?.name || `User-${discordId.slice(-4)}`,
    nickname: (dbDoc?.nickname || '').trim().replace(/^คุณ\s*/, ''),
    inviter: (dbDoc?.inviter || '').trim(),
    birthdayDay: dbDoc?.birthdayDay || null,
    birthdayMonth: dbDoc?.birthdayMonth || null,
    birthdayText: (dbDoc?.birthdayText || '').trim(),
    favoriteMenu: (dbDoc?.favoriteMenu || '').trim(),
    likedMenu1: (dbDoc?.likedMenu1 || '').trim(),
    likedMenu2: (dbDoc?.likedMenu2 || '').trim(),
    walletBalance: typeof dbDoc?.walletBalance === 'number' ? dbDoc.walletBalance : 0,
    avatarUrl: member
      ? member.displayAvatarURL({ extension: 'png', size: 256 })
      : dbDoc?.avatarUrl || 'https://cdn.discordapp.com/embed/avatars/0.png',
    roleName: topRole && topRole.name !== '@everyone' ? topRole.name : 'ผู้มาเยือนคาเฟ่',
    roleColor,
    inCafeVoice,
    hasMemberRole,
    hasPin: Boolean(storedPin !== ''),
    isRegistered:
      hasMemberRole ||
      Boolean(dbDoc?.isRegistered) ||
      Boolean(dbDoc?.nickname && String(dbDoc.nickname).trim() !== '')
  };
}

async function buildPortalLists(client) {
  const guild = client?.guilds?.cache?.get(TARGET_GUILD_ID) || client?.guilds?.cache?.first();
  if (guild && guild.members.cache.size <= 2) await guild.members.fetch().catch(() => null);

  const dbUsers = await UserDB.find({}).lean().catch(() => []);
  const dbMap = new Map(dbUsers.filter((u) => u.discordId).map((u) => [u.discordId, u]));

  const unregistered = [];
  const registeredMembers = [];
  const allHumans = [];

  if (guild?.members?.cache) {
    const cafeChannel = guild.channels?.cache?.get(CAFE_CHANNEL_ID);
    for (const [memberId, member] of guild.members.cache.entries()) {
      if (member.user?.bot) continue;
      const dbDoc = dbMap.get(memberId) || {};
      const inCafeVoice = Boolean(cafeChannel?.members?.has(memberId) || member.voice?.channelId === CAFE_CHANNEL_ID);
      const payload = formatMemberPayload(memberId, member, dbDoc, inCafeVoice);

      allHumans.push(payload);
      if (!member.roles?.cache?.has(MEMBER_ROLE_ID)) {
        unregistered.push(payload);
      } else {
        registeredMembers.push(payload);
      }
    }
  }

  const sortByVoiceAndName = (a, b) => {
    if (a.inCafeVoice !== b.inCafeVoice) return a.inCafeVoice ? -1 : 1;
    return a.displayName.localeCompare(b.displayName, 'th');
  };

  unregistered.sort(sortByVoiceAndName);
  registeredMembers.sort(sortByVoiceAndName);
  allHumans.sort(sortByVoiceAndName);

  const inviterCandidates = registeredMembers.length > 0 ? registeredMembers : allHumans;
  return {
    unregistered,
    inviterCandidates,
    showcaseMembers: inviterCandidates.slice(0, 24)
  };
}

router.get('/catalog', async (req, res) => {
  try {
    await menuCatalog.syncMysteryMenusFromDB();
    res.json({ ok: true, starterGrant: STARTER_COINS_GRANT, categories: menuCatalog.getStructuredMenuCatalog() });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'โหลดสมุดเมนูไม่สำเร็จค่ะ' });
  }
});

router.get('/members', async (req, res) => {
  try {
    const lists = await buildPortalLists(req.app.get('bot'));
    res.json({
      ok: true,
      starterGrant: STARTER_COINS_GRANT,
      count: lists.unregistered.length,
      members: lists.unregistered,
      inviterCandidates: lists.inviterCandidates,
      showcaseMembers: lists.showcaseMembers
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'โหลดรายชื่อไม่สำเร็จค่ะ' });
  }
});

router.get('/user/:discordId', async (req, res) => {
  try {
    const client = req.app.get('bot');
    const discordId = String(req.params.discordId || '').trim();
    if (!/^\d{15,21}$/.test(discordId)) {
      return res.status(400).json({ ok: false, error: 'รหัส Discord ID ไม่ถูกต้องค่ะ' });
    }

    const guild = client?.guilds?.cache?.get(TARGET_GUILD_ID) || client?.guilds?.cache?.first();
    const member =
      guild?.members?.cache?.get(discordId) ||
      (guild ? await guild.members.fetch(discordId).catch(() => null) : null);
    const dbDoc = await UserDB.findOne({ discordId }).lean().catch(() => null);
    if (!member && !dbDoc) return res.status(404).json({ ok: false, error: 'ไม่พบข้อมูลผู้ใช้ในเซิร์ฟเวอร์ค่ะ' });

    const inCafeVoice = Boolean(member?.voice?.channelId === CAFE_CHANNEL_ID);
    return res.json({ ok: true, user: formatMemberPayload(discordId, member, dbDoc, inCafeVoice) });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'ค้นหาข้อมูลไม่สำเร็จค่ะ' });
  }
});

async function handleRegistrationSubmit(req, res) {
  const discordId = String(req.body?.discordId || req.body?.userId || '').trim();
  if (!/^\d{15,21}$/.test(discordId)) {
    return res.status(400).json({ ok: false, error: 'ไม่พบรหัสผู้ใช้งาน Discord ค่ะ' });
  }

  if (inFlightRegistrations.has(discordId)) {
    return res.status(429).json({ ok: false, error: 'ระบบกำลังดำเนินการลงทะเบียนให้คุณอยู่ กรุณารอสักครู่ค่ะ' });
  }

  inFlightRegistrations.add(discordId);
  try {
    const client = req.app.get('bot');
    const inviter = String(req.body?.inviter || '').trim().slice(0, 64);
    const nickname = String(req.body?.nickname || '').trim().replace(/^คุณ\s*/, '').slice(0, 35);
    const birthdayDay = Number(req.body?.birthdayDay || 0);
    const birthdayMonth = Number(req.body?.birthdayMonth || 0);
    const favoriteMenu = String(req.body?.favoriteMenu || 'ขอคิดดูก่อน').trim() || 'ขอคิดดูก่อน';
    const likedMenu1 = String(req.body?.likedMenu1 || 'ขอคิดดูก่อน').trim() || 'ขอคิดดูก่อน';
    const likedMenu2 = String(req.body?.likedMenu2 || 'ขอคิดดูก่อน').trim() || 'ขอคิดดูก่อน';
    const pin = String(req.body?.newPin || req.body?.pin || '').trim();
    const confirmPin = String(req.body?.confirmPin ?? pin).trim();

    if (!inviter) return res.status(400).json({ ok: false, error: 'กรุณาระบุว่าใครเป็นคนชวนคุณมาค่ะ 💌' });
    if (!nickname) return res.status(400).json({ ok: false, error: 'กรุณาตั้งชื่อเล่น 1–35 ตัวอักษรค่ะ' });
    if (birthdayDay < 1 || birthdayDay > 31 || birthdayMonth < 1 || birthdayMonth > 12) {
      return res.status(400).json({ ok: false, error: 'กรุณาเลือกวันและเดือนเกิดจากปฏิทินค่ะ 🎂' });
    }
    if (!/^\d{4}$/.test(pin) || pin !== confirmPin) {
      return res.status(400).json({ ok: false, error: 'กรุณาตั้งรหัส PIN ตัวเลข 4 หลักให้ตรงกันทั้ง 2 รอบค่ะ 🔐' });
    }

    const guild = client?.guilds?.cache?.get(TARGET_GUILD_ID) || client?.guilds?.cache?.first();
    const member =
      guild?.members?.cache?.get(discordId) ||
      (guild ? await guild.members.fetch(discordId).catch(() => null) : null);

    if (!member) return res.status(404).json({ ok: false, error: 'ไม่พบคุณในเซิร์ฟเวอร์ Horizontal ค่ะ' });
    if (member.roles.cache.has(MEMBER_ROLE_ID)) {
      return res.status(403).json({ ok: false, error: 'บัญชีนี้มียศสมาชิกอยู่แล้ว ไม่อนุญาตให้ลงทะเบียนซ้ำค่ะ' });
    }

    const existingDoc = await UserDB.findOne({ discordId }).lean().catch(() => null);
    const alreadyRegisteredInDb = Boolean(
      existingDoc?.isRegistered || String(existingDoc?.pin || existingDoc?.casinoPin || '').trim()
    );
    if (alreadyRegisteredInDb) {
      if (MEMBER_ROLE_ID) await member.roles.add(MEMBER_ROLE_ID).catch(() => null);
      if (PIN_ROLE_ID) await member.roles.add(PIN_ROLE_ID).catch(() => null);
      return res.status(403).json({
        ok: false,
        error: 'บัญชีนี้เคยลงทะเบียนรับขวัญถุงไปแล้วค่ะ (ระบบคืนยศสมาชิกให้แล้วนะคะ)'
      });
    }

    const currentBalance = typeof existingDoc?.walletBalance === 'number' ? existingDoc.walletBalance : 0;
    const newWalletBalance = currentBalance + STARTER_COINS_GRANT;

    const birthdayText = `${birthdayDay} ${THAI_MONTHS[birthdayMonth - 1]}`;
    const likedMenus = [favoriteMenu, likedMenu1, likedMenu2].filter((m) => m && m !== 'ขอคิดดูก่อน');

    const updatedDoc = await UserDB.findOneAndUpdate(
      { discordId },
      {
        $set: {
          discordId,
          name: member.displayName || member.user.username,
          username: member.user.username,
          avatarUrl: member.displayAvatarURL({ extension: 'png', size: 256 }),
          nickname,
          inviter,
          birthdayDay,
          birthdayMonth,
          birthdayText,
          favoriteMenu,
          likedMenu1,
          likedMenu2,
          likedMenus,
          walletBalance: newWalletBalance,
          pin,
          casinoPin: pin,
          isRegistered: true,
          registeredAt: new Date()
        }
      },
      { upsert: true, returnDocument: 'after' }
    );

    if (MEMBER_ROLE_ID) await member.roles.add(MEMBER_ROLE_ID).catch(() => null);
    if (PIN_ROLE_ID) await member.roles.add(PIN_ROLE_ID).catch(() => null);

    return res.json({
      ok: true,
      starterGrant: STARTER_COINS_GRANT,
      message: `ลงทะเบียนบัตรสมาชิกของ "คุณ${nickname}" สำเร็จ! รับขวัญถุง +${STARTER_COINS_GRANT} เหรียญทอง 🎉`,
      user: formatMemberPayload(discordId, member, updatedDoc, Boolean(member.voice?.channelId === CAFE_CHANNEL_ID))
    });
  } catch (err) {
    console.error('❌ [Register Submit Error]:', err.message);
    return res.status(500).json({ ok: false, error: 'บันทึกข้อมูลไม่สำเร็จค่ะ' });
  } finally {
    inFlightRegistrations.delete(discordId);
  }
}

router.post('/submit', handleRegistrationSubmit);
router.post('/', handleRegistrationSubmit);

module.exports = { basePath: '/api/register', router };