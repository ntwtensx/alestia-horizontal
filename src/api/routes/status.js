const router = require('express').Router();
const mongoose = require('mongoose');
const theme = require('../../config/theme');

router.get('/', (req, res) => {
  const bot = req.app.get('bot');
  const isOnline = Boolean(bot && typeof bot.isReady === 'function' && bot.isReady());

  res.json({
    botName: theme.botName,
    serverName: theme.serverName,
    roleTitle: theme.roleTitle,
    palette: theme.webPalette,
    isOnline,
    dbConnected: mongoose.connection.readyState === 1,
    botTag: bot?.user ? bot.user.tag : 'กำลังเตรียมเปิดร้าน...',
    avatarUrl: bot?.user ? bot.user.displayAvatarURL({ size: 256 }) : null,
    guildsCount: bot?.guilds?.cache?.size || 0,
    ping: bot?.ws?.ping || 0
  });
});

module.exports = {
  basePath: '/api/status',
  router
};