const router = require('express').Router();
const provinces = require('../../data/thailandProvinces');
const liveBoardHub = require('../../utils/liveBoardHub');
const { fetchYouTubeMeta } = require('../../utils/youtubeMeta');
const CafeSession = require('../../models/CafeSession');
const UserDB = require('../../models/User');
const theme = require('../../config/theme');

const { guildId: TARGET_GUILD_ID, cafeVoiceChannelId: CAFE_CHANNEL_ID } = theme.discordConfig;

const ENV_CACHE_TTL_MS = 15 * 60 * 1000;
let envCache = { data: null, updatedAt: 0 };
let envInFlight = null;

function describeWeatherCode(code) {
  const c = Number(code);
  if (c === 0) return { label: 'ท้องฟ้าแจ่มใส', icon: '☀️' };
  if (c === 1) return { label: 'โปร่งใสเป็นส่วนใหญ่', icon: '🌤️' };
  if (c === 2) return { label: 'มีเมฆบางส่วน', icon: '⛅' };
  if (c === 3) return { label: 'เมฆมาก', icon: '☁️' };
  if (c === 45 || c === 48) return { label: 'มีหมอกบาง', icon: '🌫️' };
  if ([51, 53, 55, 56, 57].includes(c)) return { label: 'ฝนปรอยๆ', icon: '🌦️' };
  if ([61, 63, 65, 80, 81, 82].includes(c)) return { label: 'มีฝนตก', icon: '🌧️' };
  if ([95, 96, 99].includes(c)) return { label: 'ฝนฟ้าคะนอง', icon: '⛈️' };
  return { label: 'อากาศสบายๆ', icon: '🌤️' };
}

function classifyAqi(aqi) {
  const v = Number(aqi || 0);
  if (v <= 50) return { level: 'ดีมาก', badge: 'good', color: '#5eead4' };
  if (v <= 100) return { level: 'ปานกลาง', badge: 'moderate', color: '#fcd34d' };
  if (v <= 150) return { level: 'เริ่มมีผลกระทบ', badge: 'sensitive', color: '#fb923c' };
  if (v <= 200) return { level: 'มีผลต่อสุขภาพ', badge: 'unhealthy', color: '#f87171' };
  return { level: 'อันตราย', badge: 'hazardous', color: '#c084fc' };
}

async function fetchJsonTimeout(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBatchOpenMeteo(chunk) {
  const lats = chunk.map((p) => p.lat).join(',');
  const lons = chunk.map((p) => p.lon).join(',');

  const weatherUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&timezone=Asia%2FBangkok`;

  const aqiUrl =
    `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats}&longitude=${lons}` +
    `&current=pm2_5,pm10,us_aqi&timezone=Asia%2FBangkok`;

  const [weatherRaw, aqiRaw] = await Promise.all([
    fetchJsonTimeout(weatherUrl),
    fetchJsonTimeout(aqiUrl)
  ]);

  const weatherArr = Array.isArray(weatherRaw) ? weatherRaw : [weatherRaw];
  const aqiArr = Array.isArray(aqiRaw) ? aqiRaw : [aqiRaw];

  return chunk.map((prov, idx) => {
    const wCur = weatherArr[idx]?.current || {};
    const aCur = aqiArr[idx]?.current || {};
    const wDesc = describeWeatherCode(wCur.weather_code);
    const usAqi = typeof aCur.us_aqi === 'number' ? Math.round(aCur.us_aqi) : 0;
    const pm25 = typeof aCur.pm2_5 === 'number' ? Number(aCur.pm2_5.toFixed(1)) : 0;
    const pm10 = typeof aCur.pm10 === 'number' ? Number(aCur.pm10.toFixed(1)) : 0;
    const temp = typeof wCur.temperature_2m === 'number' ? Number(wCur.temperature_2m.toFixed(1)) : null;
    const feelsLike =
      typeof wCur.apparent_temperature === 'number' ? Number(wCur.apparent_temperature.toFixed(1)) : temp;

    return {
      id: prov.id,
      th: prov.th,
      en: prov.en,
      region: prov.region,
      temp,
      feelsLike,
      humidity: typeof wCur.relative_humidity_2m === 'number' ? Math.round(wCur.relative_humidity_2m) : null,
      windSpeed: typeof wCur.wind_speed_10m === 'number' ? Number(wCur.wind_speed_10m.toFixed(1)) : null,
      weatherLabel: wDesc.label,
      weatherIcon: wDesc.icon,
      usAqi,
      pm25,
      pm10,
      aqiInfo: classifyAqi(usAqi)
    };
  });
}

async function getThailandEnvironmentData() {
  const now = Date.now();
  if (envCache.data && now - envCache.updatedAt < ENV_CACHE_TTL_MS) {
    return envCache.data;
  }

  if (envInFlight) return envInFlight;

  envInFlight = (async () => {
    try {
      const mid = Math.ceil(provinces.length / 2);
      const [part1, part2] = await Promise.all([
        fetchBatchOpenMeteo(provinces.slice(0, mid)),
        fetchBatchOpenMeteo(provinces.slice(mid))
      ]);

      const all = [...part1, ...part2];

      const rankedHigh = [...all].sort((a, b) => (b.usAqi - a.usAqi) || (b.pm25 - a.pm25));
      rankedHigh.forEach((p, idx) => {
        p.aqiRankHigh = idx + 1;
      });

      const rankedClean = [...all].sort((a, b) => (a.usAqi - b.usAqi) || (a.pm25 - b.pm25));
      rankedClean.forEach((p, idx) => {
        p.aqiRankClean = idx + 1;
      });

      const validTemps = all.filter((p) => typeof p.temp === 'number');
      const avgTemp =
        validTemps.length > 0
          ? Number((validTemps.reduce((sum, p) => sum + p.temp, 0) / validTemps.length).toFixed(1))
          : 26.0;

      const sortedTempAsc = [...validTemps].sort((a, b) => a.temp - b.temp);
      const coldest = sortedTempAsc[0] || null;
      const hottest = sortedTempAsc[sortedTempAsc.length - 1] || null;

      const validAqi = all.filter((p) => p.usAqi > 0);
      const avgAqi =
        validAqi.length > 0
          ? Math.round(validAqi.reduce((sum, p) => sum + p.usAqi, 0) / validAqi.length)
          : 0;
      const avgPm25 =
        validAqi.length > 0
          ? Number((validAqi.reduce((sum, p) => sum + p.pm25, 0) / validAqi.length).toFixed(1))
          : 0;

      const regionNames = ['เหนือ', 'อีสาน', 'กลาง', 'ตะวันออก', 'ตะวันตก', 'ใต้'];
      const regionalSummary = regionNames.map((reg) => {
        const items = validTemps.filter((p) => p.region === reg);
        const regAvgTemp =
          items.length > 0 ? Number((items.reduce((s, p) => s + p.temp, 0) / items.length).toFixed(1)) : null;
        const regAvgAqi =
          items.length > 0 ? Math.round(items.reduce((s, p) => s + p.usAqi, 0) / items.length) : 0;
        return { region: reg, avgTemp: regAvgTemp, avgAqi: regAvgAqi };
      });

      const payload = {
        ok: true,
        updatedAt: Date.now(),
        totalProvinces: all.length,
        thailandOverview: {
          avgTemp,
          avgAqi,
          avgPm25,
          avgAqiInfo: classifyAqi(avgAqi),
          coldest: coldest ? { th: coldest.th, temp: coldest.temp, region: coldest.region } : null,
          hottest: hottest ? { th: hottest.th, temp: hottest.temp, region: hottest.region } : null,
          regionalSummary
        },
        topHighAqi: rankedHigh.slice(0, 8),
        topCleanAqi: rankedClean.slice(0, 8),
        provinces: all
      };

      envCache = { data: payload, updatedAt: Date.now() };
      return payload;
    } catch (err) {
      console.error('⚠️ [LiveBoard Env Error]:', err?.message || err);
      if (envCache.data) return envCache.data;
      throw err;
    } finally {
      envInFlight = null;
    }
  })();

  return envInFlight;
}

async function buildVoiceAndSessionSnapshot(client) {
  const guild = client?.guilds?.cache?.get(TARGET_GUILD_ID) || client?.guilds?.cache?.first();
  const cafeChannel = guild?.channels?.cache?.get(CAFE_CHANNEL_ID);
  const voiceMembers = [];

  if (cafeChannel?.members?.size) {
    const humanIds = [];
    for (const [mId, member] of cafeChannel.members.entries()) {
      if (!member.user?.bot) humanIds.push(mId);
    }

    const dbUsers =
      humanIds.length > 0
        ? await UserDB.find({ discordId: { $in: humanIds } })
            .select('discordId nickname')
            .lean()
            .catch(() => [])
        : [];
    const nickMap = new Map(dbUsers.map((u) => [u.discordId, (u.nickname || '').trim().replace(/^คุณ\s*/, '')]));

    for (const [mId, member] of cafeChannel.members.entries()) {
      if (member.user?.bot) continue;
      const nick = nickMap.get(mId);
      voiceMembers.push({
        userId: mId,
        displayName: nick ? `คุณ${nick}` : member.displayName || member.user.username,
        avatarUrl: member.displayAvatarURL({ extension: 'png', size: 128 })
      });
    }
  }

  const activeSession = await CafeSession.findOne({ channelId: CAFE_CHANNEL_ID, isActive: { $ne: false } })
    .sort({ createdAt: -1 })
    .select('totalRevenue receipts startTimeText dateKey')
    .lean()
    .catch(() => null);

  return {
    channelId: CAFE_CHANNEL_ID,
    channelName: cafeChannel?.name || '☕⟆﹕ᴄᴀꜰᴇ・',
    voiceCount: voiceMembers.length,
    voiceMembers,
    activeSession: activeSession
      ? {
          totalRevenue: Number(activeSession.totalRevenue || 0),
          orderCount: Array.isArray(activeSession.receipts) ? activeSession.receipts.length : 0,
          startTimeText: activeSession.startTimeText || ''
        }
      : { totalRevenue: 0, orderCount: 0, startTimeText: '' }
  };
}

// 1. สภาพอากาศและ AQI 77 จังหวัด
router.get('/environment', async (req, res) => {
  try {
    const data = await getThailandEnvironmentData();
    res.set('Cache-Control', 'public, max-age=120');
    res.json(data);
  } catch (err) {
    res.status(503).json({ ok: false, error: 'ไม่สามารถดึงข้อมูลสภาพอากาศและคุณภาพอากาศได้ชั่วคราว' });
  }
});

// 2. Snapshot รวมทั้งหมด (แชท + ห้องเสียง + คิว 2 ฝั่ง + การตั้งค่าจังหวัด)
router.get('/snapshot', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const client = req.app.get('bot');
    const cafeLive = await buildVoiceAndSessionSnapshot(client);
    res.json({
      ok: true,
      serverTime: Date.now(),
      channelId: CAFE_CHANNEL_ID,
      retention: {
        maxEvents: liveBoardHub.MAX_EVENTS,
        maxHours: Math.round(liveBoardHub.MAX_AGE_MS / (60 * 60 * 1000))
      },
      cafeLive,
      decks: liveBoardHub.getAllDecksState(),
      settings: liveBoardHub.getBoardSettings(),
      activeMedia: liveBoardHub.getSharedMedia(),
      events: liveBoardHub.getRecentEvents()
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'โหลดข้อมูล Live Board ไม่สำเร็จ' });
  }
});

// 3. เพิ่มคลิป YouTube เข้าคิวฝั่ง video หรือ music
router.post('/deck/:deck/add', async (req, res) => {
  const deckName = req.params.deck === 'music' ? 'music' : 'video';
  const url = String(req.body?.url || '').trim();
  const requestedBy = String(req.body?.requestedBy || 'สมาชิกคาเฟ่').trim().slice(0, 60);

  const meta = await fetchYouTubeMeta(url);
  if (!meta) {
    return res.status(400).json({ ok: false, error: 'กรุณาวางลิงก์ YouTube ที่ถูกต้องค่ะ' });
  }

  const result = liveBoardHub.enqueueItem(deckName, { ...meta, requestedBy });
  return res.json({ ok: true, ...result });
});

// 4. ควบคุมฝั่ง video หรือ music (play / pause / toggle / skip / loop / volume / stop / remove / play_now / clear_queue / ended / duration)
router.post('/deck/:deck/control', (req, res) => {
  const deckName = req.params.deck === 'music' ? 'music' : 'video';
  const action = String(req.body?.action || '').trim();
  if (!action) {
    return res.status(400).json({ ok: false, error: 'ไม่พบคำสั่งควบคุม' });
  }

  const decksState = liveBoardHub.controlDeck(deckName, action, req.body || {});
  return res.json({ ok: true, decks: decksState });
});

// 5. ตั้งค่าจังหวัดปักหมุดและรอบการสลับการ์ดอุณหภูมิ/AQI (ควบคุมจาก /page/liveset)
router.post('/settings/provinces', (req, res) => {
  const updated = liveBoardHub.setBoardSettings({
    tempProvince: req.body?.tempProvince,
    aqiProvince: req.body?.aqiProvince,
    rotateIntervalSec: req.body?.rotateIntervalSec
  });
  return res.json({ ok: true, settings: updated });
});

// 6. คง Endpoint เดิมไว้เผื่อสคริปต์อื่นเรียกใช้
router.post('/media', async (req, res) => {
  const url = String(req.body?.url || '').trim();
  const requestedBy = String(req.body?.requestedBy || 'สมาชิกหน้าเว็บ').trim().slice(0, 60);
  const meta = await fetchYouTubeMeta(url);
  if (!meta) return res.status(400).json({ ok: false, error: 'กรุณาวางลิงก์ YouTube ที่ถูกต้องค่ะ' });
  const result = liveBoardHub.enqueueItem('video', { ...meta, requestedBy });
  return res.json({ ok: true, activeMedia: result.item, decks: result.decks });
});

router.delete('/media', (req, res) => {
  const decksState = liveBoardHub.controlDeck('video', 'stop');
  return res.json({ ok: true, activeMedia: null, decks: decksState });
});

// 7. สตรีมเหตุการณ์สดผ่าน SSE
router.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, channelId: CAFE_CHANNEL_ID, ts: Date.now() })}\n\n`);

  const removeClient = liveBoardHub.addSseClient(res);
  const heartbeat = setInterval(() => {
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    } catch (_) {
      clearInterval(heartbeat);
      removeClient();
    }
  }, 20000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  req.on('close', () => {
    clearInterval(heartbeat);
    removeClient();
  });
});

module.exports = {
  basePath: '/api/liveboard',
  router
};