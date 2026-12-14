const router = require('express').Router();
const crypto = require('crypto');
const CafeSession = require('../../models/CafeSession');
const UserDB = require('../../models/User');
const theme = require('../../config/theme');
const menuCatalog = require('../../utils/menuPriceCatalog');

const {
  guildId: TARGET_GUILD_ID,
  cafeVoiceChannelId: CAFE_CHANNEL_ID,
  memberRoleId: MEMBER_ROLE_ID
} = theme.discordConfig;

const THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
];

function pinsMatch(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractMemberPresence(member) {
  if (!member || !member.presence) {
    return { status: 'offline', customStatus: '', activityText: '', activityType: '' };
  }
  const status = member.presence.status || 'offline';
  const activities = member.presence.activities || [];
  let customStatus = '';
  let activityText = '';
  let activityType = '';

  for (const act of activities) {
    if (act.type === 4 && act.state) {
      const emojiStr = act.emoji?.name ? `${act.emoji.name} ` : '';
      customStatus = `${emojiStr}${act.state}`.trim();
    } else if (!activityText && act.name) {
      if (act.type === 2) {
        activityType = 'LISTENING';
        activityText = `🎵 ฟังเพลง ${act.details || act.name}${act.state ? ` - ${act.state}` : ''}`;
      } else if (act.type === 0) {
        activityType = 'PLAYING';
        activityText = `🎮 เล่น ${act.name}${act.details ? ` (${act.details})` : ''}`;
      } else if (act.type === 3) {
        activityType = 'WATCHING';
        activityText = `📺 รับชม ${act.name}`;
      } else if (act.type === 1) {
        activityType = 'STREAMING';
        activityText = `🔴 กำลังสตรีม ${act.name}`;
      }
    }
  }

  return { status, customStatus, activityText, activityType };
}

function decorateReceiptItem(r) {
  const drinkPrice = Number(r.drinkPrice || 0);
  const tier = menuCatalog.getItemTier
    ? menuCatalog.getItemTier(drinkPrice, 'drink', r.drinkName || '')
    : { code: drinkPrice >= 300 ? 'SSR' : drinkPrice >= 200 ? 'SR' : 'C', label: 'Signature' };

  return {
    ...r,
    tierCode: tier?.code || 'C',
    tierLabel: tier?.label || 'Classic'
  };
}

router.get('/overview', async (req, res) => {
  try {
    const client = req.app.get('bot');
    const requestedDate = String(req.query.date || '').trim();
    const validSessionMatch = { 'receipts.0': { $exists: true } };
    const sessionListQuery = requestedDate
      ? { ...validSessionMatch, dateKey: requestedDate }
      : validSessionMatch;

    const [lifetimeAgg, calendarAgg, userSpendAgg, recentSessions, dbUsers] = await Promise.all([
      CafeSession.aggregate([
        { $match: validSessionMatch },
        {
          $group: {
            _id: null,
            grandTotalRevenue: { $sum: { $ifNull: ['$totalRevenue', 0] } },
            grandTotalOrders: { $sum: { $size: { $ifNull: ['$receipts', []] } } },
            totalSessions: { $sum: 1 }
          }
        }
      ]).catch(() => []),
      CafeSession.aggregate([
        { $match: validSessionMatch },
        {
          $group: {
            _id: '$dateKey',
            revenue: { $sum: { $ifNull: ['$totalRevenue', 0] } },
            orders: { $sum: { $size: { $ifNull: ['$receipts', []] } } },
            sessions: { $sum: 1 },
            hasActive: { $max: { $cond: [{ $eq: ['$isActive', true] }, 1, 0] } }
          }
        },
        { $sort: { _id: -1 } },
        { $limit: 60 }
      ]).catch(() => []),
      CafeSession.aggregate([
        { $match: validSessionMatch },
        { $unwind: '$receipts' },
        { $match: { 'receipts.userId': { $exists: true, $ne: '' } } },
        {
          $group: {
            _id: '$receipts.userId',
            spent: { $sum: { $ifNull: ['$receipts.totalPrice', 0] } },
            visits: { $sum: 1 }
          }
        }
      ]).catch(() => []),
      CafeSession.find(sessionListQuery).sort({ createdAt: -1 }).limit(35).lean().catch(() => []),
      UserDB.find({}).lean().catch(() => [])
    ]);

    const totals = lifetimeAgg[0] || { grandTotalRevenue: 0, grandTotalOrders: 0, totalSessions: 0 };
    const userSpendMap = new Map(
      userSpendAgg.map((u) => [String(u._id), { spent: Number(u.spent || 0), visits: Number(u.visits || 0) }])
    );

    const calendarDates = calendarAgg
      .filter((d) => d._id)
      .map((d) => ({
        dateKey: String(d._id),
        revenue: Number(d.revenue || 0),
        orders: Number(d.orders || 0),
        sessions: Number(d.sessions || 0),
        hasActive: Boolean(d.hasActive)
      }));

    const activeDateKey =
      requestedDate ||
      calendarDates[0]?.dateKey ||
      new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });

    const filteredSessions = recentSessions.map((s) => ({
      _id: String(s._id),
      dateKey: s.dateKey,
      isActive: Boolean(s.isActive),
      startTimeText: s.startTimeText || '',
      endTimeText: s.endTimeText || '',
      createdAt: s.createdAt,
      endedAt: s.endedAt,
      authorName: s.authorName || 'ลูกค้าคาเฟ่',
      authorAvatar: s.authorAvatar || 'https://cdn.discordapp.com/embed/avatars/0.png',
      totalRevenue: Number(s.totalRevenue || 0),
      logLines: Array.isArray(s.logLines) ? s.logLines : [],
      receipts: (Array.isArray(s.receipts) ? s.receipts : []).map(decorateReceiptItem)
    }));

    // 2. ข้อมูลสมาชิกและห้องเสียงสดจาก Discord
    const guild = client?.guilds?.cache?.get(TARGET_GUILD_ID) || client?.guilds?.cache?.first();
    if (guild && guild.members.cache.size <= 2) {
      await guild.members.fetch().catch(() => null);
    }

    const cafeChannel = guild?.channels?.cache?.get(CAFE_CHANNEL_ID);
    const liveVoiceMembers = [];
    const dbUserMap = new Map(dbUsers.filter((u) => u.discordId).map((u) => [u.discordId, u]));
    const directoryMembers = [];
    let unregisteredCount = 0;

    if (guild?.members?.cache) {
      for (const [memberId, member] of guild.members.cache.entries()) {
        const inCafeVoice = Boolean(cafeChannel?.members?.has(memberId) || member.voice?.channelId === CAFE_CHANNEL_ID);

        if (member.user?.bot) {
          if (memberId === client?.user?.id && inCafeVoice) {
            liveVoiceMembers.unshift({
              discordId: memberId,
              displayName: member.displayName || 'Alestia Barista',
              nickname: 'บาริสต้าอเลสเทีย',
              avatarUrl: member.displayAvatarURL({ extension: 'png', size: 256 }),
              isBotBarista: true
            });
          }
          continue;
        }

        const hasMemberRole = Boolean(member.roles?.cache?.has(MEMBER_ROLE_ID));
        if (!hasMemberRole) unregisteredCount += 1;

        const dbDoc = dbUserMap.get(memberId) || {};
        const spendStat = userSpendMap.get(memberId) || { spent: 0, visits: 0 };
        const topRole = member.roles?.highest;
        const roleColor = topRole?.hexColor && topRole.hexColor !== '#000000' ? topRole.hexColor : '#D48A9E';
        const presence = extractMemberPresence(member);
        const cleanNick = (dbDoc.nickname || '').trim().replace(/^คุณ\s*/, '');

        const memberObj = {
          discordId: memberId,
          username: member.user.username,
          displayName: member.displayName || member.user.username,
          nickname: cleanNick,
          inviter: (dbDoc.inviter || '').trim(),
          birthdayDay: dbDoc.birthdayDay || null,
          birthdayMonth: dbDoc.birthdayMonth || null,
          birthdayText:
            dbDoc.birthdayText ||
            (dbDoc.birthdayDay && dbDoc.birthdayMonth
              ? `${dbDoc.birthdayDay} ${THAI_MONTHS[dbDoc.birthdayMonth - 1]}`
              : ''),
          favoriteMenu: dbDoc.favoriteMenu && dbDoc.favoriteMenu !== 'ขอคิดดูก่อน' ? dbDoc.favoriteMenu : '',
          likedMenu1: dbDoc.likedMenu1 && dbDoc.likedMenu1 !== 'ขอคิดดูก่อน' ? dbDoc.likedMenu1 : '',
          likedMenu2: dbDoc.likedMenu2 && dbDoc.likedMenu2 !== 'ขอคิดดูก่อน' ? dbDoc.likedMenu2 : '',
          walletBalance: typeof dbDoc.walletBalance === 'number' ? dbDoc.walletBalance : 0,
          totalSpent: spendStat.spent,
          visitCount: spendStat.visits,
          avatarUrl: member.displayAvatarURL({ extension: 'png', size: 256 }),
          roleName: topRole && topRole.name !== '@everyone' ? topRole.name : 'ชาวคาเฟ่',
          roleColor,
          hasMemberRole,
          hasPin: Boolean((dbDoc.pin || dbDoc.casinoPin || '').trim()),
          inCafeVoice,
          ...presence
        };

        if (inCafeVoice) {
          liveVoiceMembers.push({
            discordId: memberId,
            displayName: memberObj.displayName,
            nickname: cleanNick ? `คุณ${cleanNick}` : memberObj.displayName,
            avatarUrl: memberObj.avatarUrl,
            isBotBarista: false
          });
        }

        if (hasMemberRole || cleanNick || spendStat.visits > 0) {
          directoryMembers.push(memberObj);
        }
      }
    }

    // นับเฉพาะสมาชิกจริง (ไม่รวมบอทบาริสต้า) สำหรับการ์ด KPI
    const humanLiveVoiceCount = liveVoiceMembers.filter((v) => !v.isBotBarista).length;

    const rankedByWealth = [...directoryMembers].sort(
      (a, b) => b.totalSpent + b.walletBalance - (a.totalSpent + a.walletBalance)
    );
    const sultanTopIds = rankedByWealth
      .slice(0, 3)
      .filter((m) => m.totalSpent + m.walletBalance > 0)
      .map((m) => m.discordId);

    directoryMembers.forEach((m) => {
      const sIdx = sultanTopIds.indexOf(m.discordId);
      m.sultanRank = sIdx !== -1 ? sIdx + 1 : null;
    });

    directoryMembers.sort((a, b) => {
      if (a.inCafeVoice !== b.inCafeVoice) return a.inCafeVoice ? -1 : 1;
      if ((a.sultanRank || 99) !== (b.sultanRank || 99)) return (a.sultanRank || 99) - (b.sultanRank || 99);
      return a.displayName.localeCompare(b.displayName, 'th');
    });

    res.json({
      ok: true,
      activeDateKey,
      stats: {
        grandTotalRevenue: Number(totals.grandTotalRevenue || 0),
        grandTotalOrders: Number(totals.grandTotalOrders || 0),
        totalSessions: Number(totals.totalSessions || 0),
        registeredCount: directoryMembers.length,
        unregisteredCount,
        liveVoiceCount: humanLiveVoiceCount
      },
      liveVoiceStage: {
        channelName: cafeChannel?.name || 'Horizontal Cafe Voice',
        members: liveVoiceMembers
      },
      calendarDates,
      sessions: filteredSessions,
      members: directoryMembers
    });
  } catch (err) {
    console.error('❌ [Ledger Overview Error]:', err.message);
    res.status(500).json({ ok: false, error: 'ไม่สามารถดึงข้อมูลบอร์ดคาเฟ่ได้ค่ะ' });
  }
});

// รองรับการแก้ไขข้อมูลบัตรสมาชิกด้วยรหัสปลอดภัย PIN 4 หลัก (ปิดช่องโหว่บัญชีที่ยังไม่มี PIN)
router.post('/update-member', async (req, res) => {
  try {
    const { discordId, pin, nickname, birthdayDay, birthdayMonth, favoriteMenu, likedMenu1, likedMenu2 } =
      req.body || {};
    const cleanId = String(discordId || '').trim();
    const providedPin = String(pin || '').trim();

    if (!/^\d{15,21}$/.test(cleanId) || !/^\d{4}$/.test(providedPin)) {
      return res.status(400).json({ ok: false, error: 'กรุณากรอกรหัสปลอดภัย PIN 4 หลักให้ถูกต้องค่ะ 🔐' });
    }

    const userDoc = await UserDB.findOne({ discordId: cleanId }).lean();
    if (!userDoc) {
      return res.status(404).json({ ok: false, error: 'ไม่พบข้อมูลบัตรสมาชิกของคุณในระบบค่ะ' });
    }

    const savedPin = String(userDoc.pin || userDoc.casinoPin || '').trim();
    if (!savedPin) {
      return res.status(403).json({
        ok: false,
        error: 'บัญชีนี้ยังไม่ได้ตั้งรหัส PIN ประจำตัว กรุณาลงทะเบียนผ่านหน้า /register ก่อนนะคะ 🔐'
      });
    }

    if (!pinsMatch(savedPin, providedPin)) {
      return res.status(403).json({ ok: false, error: 'รหัสปลอดภัย PIN 4 หลักไม่ถูกต้องค่ะ ❌' });
    }

    const cleanNick = String(nickname || userDoc.nickname || '')
      .trim()
      .replace(/^คุณ\s*/, '')
      .slice(0, 35);
    const bDay = Math.max(1, Math.min(31, Number(birthdayDay) || userDoc.birthdayDay || 1));
    const bMonth = Math.max(1, Math.min(12, Number(birthdayMonth) || userDoc.birthdayMonth || 1));
    const birthdayText = `${bDay} ${THAI_MONTHS[bMonth - 1]}`;

    const cleanFav = String(favoriteMenu || 'ขอคิดดูก่อน').trim();
    const cleanLike1 = String(likedMenu1 || 'ขอคิดดูก่อน').trim();
    const cleanLike2 = String(likedMenu2 || 'ขอคิดดูก่อน').trim();
    const likedMenus = [cleanFav, cleanLike1, cleanLike2].filter((m) => m && m !== 'ขอคิดดูก่อน');

    await UserDB.findOneAndUpdate(
      { discordId: cleanId },
      {
        $set: {
          nickname: cleanNick,
          birthdayDay: bDay,
          birthdayMonth: bMonth,
          birthdayText,
          favoriteMenu: cleanFav,
          likedMenu1: cleanLike1,
          likedMenu2: cleanLike2,
          likedMenus
        }
      },
      { returnDocument: 'after' }
    );

    res.json({ ok: true, message: `อัปเดตบัตรสมาชิกของ "คุณ${cleanNick}" เรียบร้อยแล้วค่ะ ✨` });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'บันทึกการแก้ไขไม่สำเร็จค่ะ: ' + err.message });
  }
});

module.exports = { basePath: '/api/ledger', router };