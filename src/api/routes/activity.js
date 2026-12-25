const router = require('express').Router();
const theme = require('../../config/theme');

const ALLOWED_MEDIA_HOSTS = new Set([
  'cdn.discordapp.com',
  'media.discordapp.net',
  'i.ibb.co'
]);

function resolveClientId(req) {
  const bot = req.app.get('bot');
  return String(
    process.env.DISCORD_CLIENT_ID ||
      bot?.application?.id ||
      bot?.user?.id ||
      ''
  ).trim();
}

// 1. ส่ง Client ID และสถานะ SDK ให้หน้า Activity
router.get('/config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const clientId = resolveClientId(req);
  res.json({
    ok: Boolean(clientId),
    clientId,
    publicUrl: process.env.PUBLIC_URL || theme.publicUrl || '',
    oauthEnabled: Boolean(clientId && process.env.DISCORD_CLIENT_SECRET)
  });
});

// 2. แลก OAuth2 Authorization Code -> Access Token (สำหรับฟีเจอร์ที่ต้องการ Authenticate)
router.post('/token', async (req, res) => {
  const clientId = resolveClientId(req);
  const clientSecret = String(process.env.DISCORD_CLIENT_SECRET || '').trim();
  const code = String(req.body?.code || '').trim();

  if (!clientId || !clientSecret) {
    return res.status(200).json({
      ok: false,
      skipped: true,
      error: 'ยังไม่ได้ตั้งค่า DISCORD_CLIENT_SECRET (โหมดแสดงผล Live Board ทำงานได้ปกติโดยไม่ต้องล็อกอิน)'
    });
  }

  if (!code) {
    return res.status(400).json({ ok: false, error: 'ไม่พบ authorization code' });
  }

  try {
    const response = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code
      })
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      return res.status(response.status || 502).json({
        ok: false,
        error: data?.error_description || data?.error || 'แลก Token กับ Discord ไม่สำเร็จ'
      });
    }

    return res.json({ ok: true, access_token: data.access_token });
  } catch (err) {
    console.error('❌ [Activity Token Error]:', err?.message || err);
    return res.status(500).json({ ok: false, error: 'เชื่อมต่อ Discord OAuth2 ไม่สำเร็จ' });
  }
});

// 3. Same-Origin Media Proxy (กัน CSP ของ *.discordsays.com บล็อกอวตารและอิโมจิ)
router.get('/media', async (req, res) => {
  const rawUrl = String(req.query?.url || '').trim();
  if (!rawUrl || rawUrl.length > 1000) {
    return res.status(400).end();
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    return res.status(400).end();
  }

  if (parsed.protocol !== 'https:' || !ALLOWED_MEDIA_HOSTS.has(parsed.hostname.toLowerCase())) {
    return res.status(403).end();
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);

  try {
    const upstream = await fetch(parsed.toString(), {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Alestia-Activity-Proxy/1.0' }
    });
    if (!upstream.ok) {
      return res.status(upstream.status).end();
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    if (!contentType.toLowerCase().startsWith('image/')) {
      return res.status(415).end();
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length > 6 * 1024 * 1024) {
      return res.status(413).end();
    }

    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    return res.send(buf);
  } catch (_) {
    return res.status(504).end();
  } finally {
    clearTimeout(timer);
  }
});

module.exports = {
  basePath: '/api/activity',
  router
};