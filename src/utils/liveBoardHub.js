const crypto = require('crypto');
const theme = require('../config/theme');

const CAFE_CHANNEL_ID = theme.discordConfig?.cafeVoiceChannelId || '995629374722297946';
const MAX_EVENTS = 50;
const MAX_AGE_MS = 3 * 60 * 60 * 1000;

const events = [];
const sseClients = new Set();
let activeMedia = null;

function formatThaiTime(ts) {
  return new Date(ts).toLocaleTimeString('th-TH', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
}

function extractYouTubeVideoId(rawInput) {
  const input = String(rawInput || '').trim();
  if (!input) return '';
  if (/^[a-zA-Z0-9_-]{11}$/.test(input)) return input;

  try {
    const parsed = new URL(input.startsWith('http') ? input : `https://${input}`);
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();

    if (host === 'youtu.be') {
      const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
      return /^[a-zA-Z0-9_-]{11}$/.test(seg) ? seg : '';
    }

    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
      const vParam = parsed.searchParams.get('v') || '';
      if (/^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;

      const pathMatch = parsed.pathname.match(/^\/(?:embed|shorts|live|v)\/([a-zA-Z0-9_-]{11})/i);
      if (pathMatch) return pathMatch[1];
    }
  } catch (_) {}

  const fallback = input.match(/(?:v=|youtu\.be\/|shorts\/|live\/|embed\/)([a-zA-Z0-9_-]{11})/i);
  return fallback ? fallback[1] : '';
}

function pruneOldEvents() {
  const cutoff = Date.now() - MAX_AGE_MS;
  while (events.length > 0 && events[0].timestamp < cutoff) {
    events.shift();
  }
  if (events.length > MAX_EVENTS) {
    events.splice(0, events.length - MAX_EVENTS);
  }
}

function broadcast(eventName, payload) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch (_) {
      sseClients.delete(res);
    }
  }
}

function pushEvent(entry) {
  if (String(entry.channelId || CAFE_CHANNEL_ID) !== CAFE_CHANNEL_ID) return null;

  const ts = entry.timestamp || Date.now();
  const normalized = {
    id: entry.id || `${ts}-${crypto.randomBytes(3).toString('hex')}`,
    type: entry.type || 'chat',
    channelId: CAFE_CHANNEL_ID,
    timestamp: ts,
    timeText: formatThaiTime(ts),
    userId: String(entry.userId || ''),
    userName: String(entry.userName || 'สมาชิกคาเฟ่').slice(0, 60),
    avatarUrl: String(entry.avatarUrl || 'https://cdn.discordapp.com/embed/avatars/0.png'),
    roleColor: String(entry.roleColor || '#f5c79e'),
    content: String(entry.content || '').slice(0, 1200),
    replyToName: String(entry.replyToName || '').slice(0, 60),
    meta: entry.meta || null
  };

  events.push(normalized);
  pruneOldEvents();
  broadcast('feed', normalized);
  return normalized;
}

function pushChatMessage(message, displayName = '') {
  if (!message || message.channel?.id !== CAFE_CHANNEL_ID) return null;
  const content = String(message.content || '').trim();
  const attachments = [];
  if (message.attachments?.size) {
    for (const att of message.attachments.values()) {
      if (attachments.length >= 2) break;
      const mime = String(att.contentType || '').toLowerCase();
      if (mime.startsWith('image/')) {
        attachments.push({ url: att.url, name: att.name || 'image' });
      }
    }
  }
  if (!content && attachments.length === 0) return null;

  const topRole = message.member?.roles?.highest;
  const roleColor = topRole?.hexColor && topRole.hexColor !== '#000000' ? topRole.hexColor : '#f5c79e';

  return pushEvent({
    id: message.id,
    type: 'chat',
    channelId: message.channel.id,
    timestamp: message.createdTimestamp || Date.now(),
    userId: message.author?.id || '',
    userName: displayName || message.member?.displayName || message.author?.displayName || message.author?.username || 'สมาชิก',
    avatarUrl: message.author?.displayAvatarURL?.({ extension: 'png', size: 128 }),
    roleColor,
    content: content || (attachments.length > 0 ? '[ส่งรูปภาพ]' : ''),
    meta: attachments.length > 0 ? { attachments } : null
  });
}

function pushAiReply({ channelId, replyToName, content, botUser }) {
  if (String(channelId || '') !== CAFE_CHANNEL_ID) return null;
  return pushEvent({
    type: 'ai',
    channelId,
    timestamp: Date.now(),
    userId: botUser?.id || 'alestia',
    userName: 'อเลสเทีย AI',
    avatarUrl: botUser?.displayAvatarURL?.({ extension: 'png', size: 128 }) || 'https://i.ibb.co/nMzNwcw0/119111-softbunnyinlove.png',
    roleColor: '#ffb7c5',
    replyToName: replyToName || '',
    content: String(content || '').trim()
  });
}

function pushCafeJoinOrder({ channelId, userId, userName, avatarUrl, drinkName, sweetness, toppingName, dessertName, totalPrice }) {
  if (String(channelId || CAFE_CHANNEL_ID) !== CAFE_CHANNEL_ID) return null;
  return pushEvent({
    type: 'join_order',
    channelId: CAFE_CHANNEL_ID,
    timestamp: Date.now(),
    userId,
    userName,
    avatarUrl,
    roleColor: '#8ce0b3',
    content: 'เข้าคาเฟ่และสั่งเมนูเรียบร้อย',
    meta: {
      drinkName: drinkName || 'เมนูซิกเนเจอร์',
      sweetness: sweetness || 'หวานปกติ',
      toppingName: toppingName || '',
      dessertName: dessertName || '',
      totalPrice: Number(totalPrice || 0)
    }
  });
}

function pushCafeLeave({ channelId, userId, userName, avatarUrl, exitReason }) {
  if (String(channelId || CAFE_CHANNEL_ID) !== CAFE_CHANNEL_ID) return null;
  return pushEvent({
    type: 'leave',
    channelId: CAFE_CHANNEL_ID,
    timestamp: Date.now(),
    userId,
    userName,
    avatarUrl,
    roleColor: '#9fb4d6',
    content: exitReason || 'ออกจากคาเฟ่แล้ว',
    meta: { exitReason: exitReason || 'ออกจากคาเฟ่แล้ว' }
  });
}

function setSharedYouTube({ url, requestedBy = 'สมาชิกคาเฟ่', title = '' }) {
  const videoId = extractYouTubeVideoId(url);
  if (!videoId) return null;

  const now = Date.now();
  activeMedia = {
    type: 'youtube',
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: String(title || 'วิดีโอ YouTube ที่ส่งขึ้นจอ').slice(0, 120),
    requestedBy: String(requestedBy || 'สมาชิกคาเฟ่').slice(0, 60),
    startedAt: now,
    updatedAt: now
  };

  broadcast('media_update', activeMedia);
  return activeMedia;
}

function clearSharedMedia() {
  activeMedia = null;
  broadcast('media_update', null);
  return true;
}

function getSharedMedia() {
  return activeMedia;
}

function broadcastPresenceUpdate() {
  broadcast('presence_refresh', { ts: Date.now() });
}

function getRecentEvents() {
  pruneOldEvents();
  return events.slice();
}

function addSseClient(res) {
  sseClients.add(res);
  return () => sseClients.delete(res);
}

module.exports = {
  CAFE_CHANNEL_ID,
  MAX_EVENTS,
  MAX_AGE_MS,
  extractYouTubeVideoId,
  pushChatMessage,
  pushAiReply,
  pushCafeJoinOrder,
  pushCafeLeave,
  setSharedYouTube,
  clearSharedMedia,
  getSharedMedia,
  broadcastPresenceUpdate,
  getRecentEvents,
  addSseClient
};