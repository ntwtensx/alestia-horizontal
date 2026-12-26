const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const memory = require('../utils/sharedMemory');

let theme = {};
try {
  theme = require('../config/theme');
} catch (_) {}

function joinUrlPath(base, sub) {
  const cleanBase = String(base || '').replace(/\/+$/, '');
  const cleanSub = String(sub || '').replace(/^\/+/, '');
  if (!cleanSub) return cleanBase || '/';
  return `${cleanBase}/${cleanSub}`;
}

function resolveBaseUrl(port = process.env.PORT || 8000) {
  let raw = process.env.PUBLIC_URL || '';
  if (!raw && process.env.KOYEB_PUBLIC_DOMAIN) {
    raw = process.env.KOYEB_PUBLIC_DOMAIN.startsWith('http')
      ? process.env.KOYEB_PUBLIC_DOMAIN
      : `https://${process.env.KOYEB_PUBLIC_DOMAIN}`;
  }
  if (!raw && theme?.publicUrl) {
    raw = theme.publicUrl;
  }
  if (!raw) {
    raw = `http://localhost:${port}`;
  }
  return String(raw).replace(/\/+$/, '');
}

function buildAllowedOrigins() {
  const allowed = new Set();
  const baseUrl = resolveBaseUrl();
  if (baseUrl) allowed.add(baseUrl);

  String(process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean)
    .forEach((o) => allowed.add(o));

  return allowed;
}

function extractRouterEndpoints(basePath, router) {
  const endpoints = [];
  if (!router || !Array.isArray(router.stack)) return endpoints;

  for (const layer of router.stack) {
    if (!layer.route) continue;
    const methods = Object.keys(layer.route.methods || {})
      .filter((m) => layer.route.methods[m])
      .map((m) => m.toUpperCase());

    const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
    for (const subPath of paths) {
      const fullPath = joinUrlPath(basePath, subPath);
      for (const method of methods) {
        endpoints.push({ method, path: fullPath });
      }
    }
  }
  return endpoints;
}

function isDiscordActivityRequest(req) {
  return Boolean(
    req.query?.frame_id ||
      req.query?.instance_id ||
      /discordsays\.com/i.test(String(req.get('origin') || req.get('referer') || ''))
  );
}

function createWebServer(botClient) {
  const app = express();
  const allowedOrigins = buildAllowedOrigins();

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        const cleanOrigin = origin.replace(/\/+$/, '');
        if (
          allowedOrigins.has(cleanOrigin) ||
          /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(cleanOrigin) ||
          /^https:\/\/([a-z0-9-]+\.)?discordsays\.com$/i.test(cleanOrigin) ||
          /^https:\/\/([a-z0-9-]+\.)?discord\.com$/i.test(cleanOrigin)
        ) {
          return callback(null, true);
        }
        return callback(null, false);
      }
    })
  );

  app.use((req, res, next) => {
    res.removeHeader('X-Frame-Options');
    res.setHeader(
      'Content-Security-Policy',
      "frame-ancestors 'self' https://discord.com https://*.discord.com https://*.discordsays.com;"
    );
    next();
  });

  app.use(express.json({ limit: '256kb' }));
  app.set('bot', botClient);
  if (botClient) {
    try {
      require('../bot/modules/liveBoardPanel').attach(botClient);
    } catch (err) {
      console.error('⚠️ [LiveBoardPanel] เชื่อมต่อไม่สำเร็จ:', err?.message || err);
    }
  }

  const registeredSystemLinks = [];
  const registeredWebLinks = [];
  const registeredApiLinks = [];
  const failedRouteFiles = [];

  app.get('/health', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.status(200).json({
      status: 'AWAKE',
      botReady: Boolean(botClient && typeof botClient.isReady === 'function' && botClient.isReady()),
      wsPing: botClient?.ws?.ping || 0,
      dbReady: mongoose.connection.readyState === 1,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: Date.now()
    });
  });
  registeredSystemLinks.push({
    method: 'GET',
    path: '/health',
    label: 'Keep-Alive / Cron-job'
  });

  const routesPath = path.join(__dirname, 'routes');
  if (fs.existsSync(routesPath)) {
    const routeFiles = fs.readdirSync(routesPath).filter((file) => file.endsWith('.js'));
    for (const file of routeFiles) {
      try {
        const routeModule = require(path.join(routesPath, file));
        if (routeModule.basePath && routeModule.router) {
          app.use(routeModule.basePath, routeModule.router);
          const endpoints = extractRouterEndpoints(routeModule.basePath, routeModule.router);
          endpoints.forEach((ep) => {
            registeredApiLinks.push({ ...ep, sourceFile: file });
          });
          console.log(`🌐 [Loader] โหลด Web API: ${routeModule.basePath} (${endpoints.length} endpoints)`);
        }
      } catch (err) {
        failedRouteFiles.push({ file, error: err.message });
        console.error(`❌ [Loader] โหลดไฟล์ ${file} ไม่สำเร็จ:`, err.message);
      }
    }
  }

  const publicPath = path.join(__dirname, '../public');
  const registerHtmlFile = path.join(publicPath, 'register.html');
  const dashboardHtmlFile = path.join(publicPath, 'dashboard.html');
  const menuHtmlFile = path.join(publicPath, 'menu.html');
  const liveboardHtmlFile = path.join(publicPath, 'liveboard.html');
  const livesetHtmlFile = path.join(publicPath, 'liveset.html');

  if (fs.existsSync(publicPath)) {
    app.use(express.static(publicPath));
  }

  // จอฉายหลัก (/page/liveboard)
  app.get(['/page/liveboard', '/page/liveboard/*splat', '/liveboard', '/liveboard/*splat'], (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (fs.existsSync(liveboardHtmlFile)) return res.sendFile(liveboardHtmlFile);
    res.status(404).send('⚠️ ไม่พบไฟล์ src/public/liveboard.html');
  });

  if (fs.existsSync(liveboardHtmlFile)) {
    registeredWebLinks.push({ path: '/page/liveboard', label: 'หน้าจอฉาย Winter Live Board (Display Only)' });
  }

  // หน้าควบคุมรีโมตสำหรับ Discord Activity SDK (/page/liveset และ /activity)
  app.get(
    ['/page/liveset', '/page/liveset/*splat', '/liveset', '/liveset/*splat', '/activity', '/activity/*splat'],
    (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (fs.existsSync(livesetHtmlFile)) return res.sendFile(livesetHtmlFile);
      res.status(404).send('⏳ กำลังรอติดตั้ง Part 3: src/public/liveset.html');
    }
  );

  registeredWebLinks.push(
    { path: '/page/liveset', label: 'หน้าควบคุมคิววิดีโอ-เพลง & จังหวัด (Discord Activity Remote)' },
    { path: '/activity', label: 'ทางเข้า Discord Embedded App SDK' }
  );

  app.get(['/menu', '/menu/*splat'], (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (fs.existsSync(menuHtmlFile)) return res.sendFile(menuHtmlFile);
    res.status(404).send('⚠️ ไม่พบไฟล์ src/public/menu.html');
  });

  if (fs.existsSync(menuHtmlFile)) {
    registeredWebLinks.push({ path: '/menu', label: 'หน้าสมุดเมนูพิเศษ & คัดลอกออเดอร์ด่วน' });
  }

  app.get(['/register', '/register/*splat'], (req, res) => {
    res.set('Cache-Control', 'no-store');

    const uid = String(req.query?.id || '').trim();
    const rtoken = String(req.query?.rtoken || '').trim();
    const ua = String(req.get('user-agent') || '');
    const isPreviewBot = /Discordbot|Twitterbot|facebookexternalhit|Slackbot/i.test(ua);

    if (uid && rtoken && !isPreviewBot && memory.activeRegisterLinks) {
      const pendingLink = memory.activeRegisterLinks.get(uid);
      if (pendingLink && pendingLink.rtoken === rtoken) {
        pendingLink.consume('opened').catch(() => null);
      }
    }

    if (fs.existsSync(registerHtmlFile)) return res.sendFile(registerHtmlFile);
    res.status(404).send('⚠️ ไม่พบไฟล์ src/public/register.html');
  });

  if (fs.existsSync(registerHtmlFile)) {
    registeredWebLinks.push({ path: '/register', label: 'หน้าลงทะเบียนบัตรสมาชิกโฮโลแกรม' });
  }

  app.get(['/', '/members'], (req, res) => {
    res.set('Cache-Control', 'no-store');

    // เมื่อเปิดจาก Discord Activity ให้เข้าหน้าควบคุม /page/liveset อัตโนมัติ (ไม่มีภาพ/เสียงซ้อน)
    if (req.path === '/' && isDiscordActivityRequest(req)) {
      if (fs.existsSync(livesetHtmlFile)) return res.sendFile(livesetHtmlFile);
      if (fs.existsSync(liveboardHtmlFile)) return res.sendFile(liveboardHtmlFile);
    }

    if (fs.existsSync(dashboardHtmlFile)) return res.sendFile(dashboardHtmlFile);
    if (fs.existsSync(registerHtmlFile)) return res.sendFile(registerHtmlFile);
    res.status(200).send('☕ Horizontal Cafe Server is running!');
  });

  if (fs.existsSync(dashboardHtmlFile)) {
    registeredWebLinks.push(
      { path: '/', label: 'หน้าหลัก บอร์ดใบเสร็จคาเฟ่ (และ Activity Auto-Route -> /page/liveset)' },
      { path: '/members', label: 'หน้าทำเนียบสมาชิกโฮโลแกรม' }
    );
  }

  app.use((err, req, res, next) => {
    console.error('❌ [Express Error]:', err?.message || err);
    if (res.headersSent) return next(err);
    const status = err?.status || err?.statusCode || 500;
    return res.status(status).json({
      ok: false,
      error: status === 400 ? 'รูปแบบข้อมูลคำขอไม่ถูกต้องค่ะ' : 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์ค่ะ'
    });
  });

  app.getBaseUrl = resolveBaseUrl;
  app.printStartupSummary = (port = process.env.PORT || 8000) => {
    const baseUrl = resolveBaseUrl(port);
    const localUrl = `http://localhost:${port}`;
    const line = '═'.repeat(62);

    console.log(`\n╔${line}╗`);
    console.log(`║ ☕ HORIZONTAL CAFE — ACTIVE LINKS & ENDPOINTS SUMMARY        ║`);
    console.log(`╚${line}╝`);
    console.log(`🌐 Base URL (โดเมนหลัก): ${baseUrl}`);
    if (!baseUrl.includes('localhost')) {
      console.log(`🏠 Local URL (ภายใน):    ${localUrl}`);
    }

    console.log(`\n💓 [System & Keep-Alive]`);
    registeredSystemLinks.forEach((item) => {
      console.log(`   ✅ [${item.method.padEnd(4)}] ${baseUrl}${item.path}  (${item.label})`);
    });

    console.log(`\n🖥️  [Web Pages] (${registeredWebLinks.length} หน้าพร้อมใช้งาน)`);
    registeredWebLinks.forEach((item) => {
      console.log(`   ✅ [PAGE] ${baseUrl}${item.path}  — ${item.label}`);
    });

    console.log(`\n🔌 [API Endpoints] (${registeredApiLinks.length} เส้นทางที่โหลดสำเร็จ)`);
    registeredApiLinks.forEach((item) => {
      console.log(`   ✅ [${item.method.padEnd(4)}] ${baseUrl}${item.path}  (${item.sourceFile})`);
    });

    if (failedRouteFiles.length > 0) {
      console.log(`\n⚠️ [Failed Routes] (${failedRouteFiles.length} ไฟล์โหลดไม่สำเร็จ)`);
      failedRouteFiles.forEach((f) => {
        console.log(`   ❌ ${f.file}: ${f.error}`);
      });
    }

    console.log(`${'─'.repeat(64)}\n`);
  };

  return app;
}

module.exports = createWebServer;