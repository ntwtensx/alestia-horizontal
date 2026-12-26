const crypto = require('crypto');
const theme = require('../config/theme');
const { extractYouTubeVideoId } = require('./youtubeMeta');

const CAFE_CHANNEL_ID = theme.discordConfig?.cafeVoiceChannelId || '995629374722297946';
const MAX_EVENTS = 50;
const MAX_AGE_MS = 3 * 60 * 60 * 1000;
const MAX_QUEUE_SIZE = 50;

const events = [];
const sseClients = new Set();
const deckChangeListeners = new Set();

function createDeckState(defaultVolume) {
  return {
    current: null,
    queue: [],
    isPlaying: false,
    loop: false,
    volume: defaultVolume,
    startedAt: 0,
    elapsedBeforeStartSec: 0,
    playbackRev: 0,
    updatedAt: Date.now()
  };
}

const decks = {
  video: createDeckState(80),
  music: createDeckState(55)
};

const boardSettings = {
  tempProvince: '',
  aqiProvince: '',
  rotateIntervalSec: 15,
  updatedAt: Date.now()
};

function formatThaiTime(ts) {
  return new Date(ts).toLocaleTimeString('th-TH', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
}

function normalizeDeckName(name) {
  const n = String(name || '').trim().toLowerCase();
  return n === 'music' ? 'music' : 'video';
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

function getDeckElapsedSec(deck, now = Date.now()) {
  if (!deck.current) return 0;
  let elapsed = Number(deck.elapsedBeforeStartSec || 0);
  if (deck.isPlaying && deck.startedAt > 0) {
    elapsed += Math.max(0, (now - deck.startedAt) / 1000);
  }
  if (deck.current.durationSec > 0 && !deck.current.isLive) {
    elapsed = Math.min(elapsed, deck.current.durationSec);
  }
  return Math.max(0, Math.floor(elapsed));
}

function serializeDeck(deckName) {
  const key = normalizeDeckName(deckName);
  const d = decks[key];
  const now = Date.now();
  return {
    deck: key,
    current: d.current ? { ...d.current } : null,
    queue: d.queue.map((item) => ({ ...item })),
    isPlaying: d.isPlaying,
    loop: d.loop,
    volume: d.volume,
    startedAt: d.startedAt,
    elapsedBeforeStartSec: d.elapsedBeforeStartSec,
    elapsedSec: getDeckElapsedSec(d, now),
    playbackRev: d.playbackRev,
    updatedAt: d.updatedAt,
    serverNow: now
  };
}

function getAllDecksState() {
  return {
    video: serializeDeck('video'),
    music: serializeDeck('music')
  };
}

function broadcastDecksState() {
  const state = getAllDecksState();
  broadcast('deck_state', state);
  for (const cb of deckChangeListeners) {
    try { cb(state); } catch (_) {}
  }
}

function onDecksChange(cb) {
  if (typeof cb !== 'function') return () => {};
  deckChangeListeners.add(cb);
  return () => deckChangeListeners.delete(cb);
}

function enqueueItem(deckName, itemInput) {
  const key = normalizeDeckName(deckName);
  const d = decks[key];
  const videoId = extractYouTubeVideoId(itemInput?.videoId || itemInput?.url || '');
  if (!videoId) return null;

  const now = Date.now();
  const item = {
    id: `${now}-${crypto.randomBytes(3).toString('hex')}`,
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    thumbnailUrl: String(itemInput?.thumbnailUrl || '').trim() || `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`,
    title: String(itemInput?.title || 'วิดีโอ YouTube').slice(0, 140),
    channelName: String(itemInput?.channelName || 'YouTube').slice(0, 90),
    requestedBy: String(itemInput?.requestedBy || 'สมาชิกคาเฟ่').slice(0, 60),
    requestedById: String(itemInput?.requestedById || '').trim().slice(0, 30),
    durationSec: Number(itemInput?.durationSec || 0) > 0 ? Math.round(Number(itemInput.durationSec)) : 0,
    isLive: Boolean(itemInput?.isLive),
    addedAt: now
  };

  let status = 'queued';
  let position = 0;

  if (!d.current) {
    d.current = item;
    d.isPlaying = true;
    d.startedAt = now;
    d.elapsedBeforeStartSec = 0;
    d.playbackRev += 1;
    d.updatedAt = now;
    status = 'playing';
  } else {
    if (d.queue.length >= MAX_QUEUE_SIZE) {
      d.queue.shift();
    }
    d.queue.push(item);
    d.updatedAt = now;
    position = d.queue.length;
  }

  broadcastDecksState();
  return {
    status,
    position,
    item,
    decks: getAllDecksState()
  };
}

function advanceDeck(d, { fromEnded = false } = {}) {
  const now = Date.now();

  if (fromEnded && d.loop && d.current) {
    d.elapsedBeforeStartSec = 0;
    d.startedAt = now;
    d.isPlaying = true;
    d.playbackRev += 1;
    d.updatedAt = now;
    return;
  }

  if (d.queue.length > 0) {
    d.current = d.queue.shift();
    d.elapsedBeforeStartSec = 0;
    d.startedAt = now;
    d.isPlaying = true;
    d.playbackRev += 1;
    d.updatedAt = now;
  } else {
    d.current = null;
    d.elapsedBeforeStartSec = 0;
    d.startedAt = 0;
    d.isPlaying = false;
    d.playbackRev += 1;
    d.updatedAt = now;
  }
}

function controlDeck(deckName, action, payload = {}) {
  const key = normalizeDeckName(deckName);
  const d = decks[key];
  const now = Date.now();
  const act = String(action || '').trim().toLowerCase();

  switch (act) {
    case 'pause': {
      if (d.current && d.isPlaying) {
        d.elapsedBeforeStartSec = getDeckElapsedSec(d, now);
        d.isPlaying = false;
        d.startedAt = 0;
        d.updatedAt = now;
      }
      break;
    }
    case 'play':
    case 'resume': {
      if (d.current && !d.isPlaying) {
        d.isPlaying = true;
        d.startedAt = now;
        d.updatedAt = now;
      } else if (!d.current && d.queue.length > 0) {
        advanceDeck(d, { fromEnded: false });
      }
      break;
    }
    case 'toggle': {
      if (d.current) {
        if (d.isPlaying) {
          d.elapsedBeforeStartSec = getDeckElapsedSec(d, now);
          d.isPlaying = false;
          d.startedAt = 0;
        } else {
          d.isPlaying = true;
          d.startedAt = now;
        }
        d.updatedAt = now;
      } else if (d.queue.length > 0) {
        advanceDeck(d, { fromEnded: false });
      }
      break;
    }
    case 'skip':
    case 'next': {
      advanceDeck(d, { fromEnded: false });
      break;
    }
    case 'ended': {
      const endedItemId = String(payload?.itemId || '').trim();
      // ป้องกันการส่งสัญญาณจบคลิปซ้ำจากหลายหน้าจอพร้อมกัน (Double-Skip Guard)
      if (!d.current || !endedItemId || d.current.id !== endedItemId) {
        return getAllDecksState();
      }
      if (d.startedAt > 0 && now - d.startedAt < 1800) {
        return getAllDecksState();
      }
      advanceDeck(d, { fromEnded: true });
      break;
    }
    case 'loop': {
      d.loop = typeof payload?.value === 'boolean' ? payload.value : !d.loop;
      d.updatedAt = now;
      break;
    }
    case 'volume': {
      const vol = Number(payload?.value);
      if (Number.isFinite(vol)) {
        d.volume = Math.max(0, Math.min(100, Math.round(vol)));
        d.updatedAt = now;
      }
      break;
    }
    case 'stop': {
      d.current = null;
      d.isPlaying = false;
      d.startedAt = 0;
      d.elapsedBeforeStartSec = 0;
      d.playbackRev += 1;
      d.updatedAt = now;
      break;
    }
    case 'remove': {
      const itemId = String(payload?.itemId || '').trim();
      if (itemId) {
        const before = d.queue.length;
        d.queue = d.queue.filter((q) => q.id !== itemId);
        if (d.queue.length !== before) d.updatedAt = now;
      }
      break;
    }
    case 'play_now': {
      const itemId = String(payload?.itemId || '').trim();
      const idx = d.queue.findIndex((q) => q.id === itemId);
      if (idx !== -1) {
        const [picked] = d.queue.splice(idx, 1);
        d.current = picked;
        d.elapsedBeforeStartSec = 0;
        d.startedAt = now;
        d.isPlaying = true;
        d.playbackRev += 1;
        d.updatedAt = now;
      }
      break;
    }
    case 'clear_queue': {
      d.queue = [];
      d.updatedAt = now;
      break;
    }
    case 'duration': {
      const itemId = String(payload?.itemId || '').trim();
      const dur = Number(payload?.durationSec || 0);
      const liveFlag = Boolean(payload?.isLive);
      if (d.current && d.current.id === itemId) {
        const cleanDur = Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 0;
        const changed = d.current.durationSec !== cleanDur || d.current.isLive !== liveFlag;
        if (changed) {
          d.current.durationSec = cleanDur;
          d.current.isLive = liveFlag;
          d.updatedAt = now;
        } else {
          return getAllDecksState();
        }
      } else {
        return getAllDecksState();
      }
      break;
    }
    default:
      return getAllDecksState();
  }

  broadcastDecksState();
  return getAllDecksState();
}

function getBoardSettings() {
  return { ...boardSettings };
}

function setBoardSettings(patch = {}) {
  const now = Date.now();
  if (typeof patch.tempProvince === 'string') {
    boardSettings.tempProvince = patch.tempProvince.trim().slice(0, 60);
  }
  if (typeof patch.aqiProvince === 'string') {
    boardSettings.aqiProvince = patch.aqiProvince.trim().slice(0, 60);
  }
  if (patch.rotateIntervalSec !== undefined) {
    const sec = Number(patch.rotateIntervalSec);
    if (Number.isFinite(sec)) {
      boardSettings.rotateIntervalSec = Math.max(6, Math.min(60, Math.round(sec)));
    }
  }
  boardSettings.updatedAt = now;
  const snap = getBoardSettings();
  broadcast('settings_update', snap);
  return snap;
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

// คงฟังก์ชันเดิมไว้เพื่อความเข้ากันได้ย้อนหลัง
function setSharedYouTube({ url, requestedBy = 'สมาชิกคาเฟ่', title = '', channelName = '', durationSec = 0, isLive = false }) {
  const res = enqueueItem('video', { url, requestedBy, title, channelName, durationSec, isLive });
  return res ? res.item : null;
}

function clearSharedMedia() {
  controlDeck('video', 'stop');
  return true;
}

function getSharedMedia() {
  return decks.video.current ? { ...decks.video.current } : null;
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
  enqueueItem,
  controlDeck,
  getAllDecksState,
  onDecksChange,
  getBoardSettings,
  setBoardSettings,
  setSharedYouTube,
  clearSharedMedia,
  getSharedMedia,
  broadcastPresenceUpdate,
  getRecentEvents,
  addSseClient
};