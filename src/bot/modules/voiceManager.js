const path = require('path');
const fs = require('fs');
const ffmpegPath = require('ffmpeg-static');
const sodium = require('libsodium-wrappers');

if (ffmpegPath) {
  process.env.FFMPEG_PATH = ffmpegPath;
}

const {
  joinVoiceChannel,
  getVoiceConnection,
  createAudioPlayer,
  createAudioResource,
  StreamType,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
  AudioPlayerStatus,
  entersState
} = require('@discordjs/voice');

const theme = require('../../config/theme');
const memory = require('../../utils/sharedMemory');

const TARGET_GUILD_ID = theme.discordConfig?.guildId || '995310629562875984';
const CAFE_CHANNEL_ID = theme.discordConfig?.cafeVoiceChannelId || '995629374722297946';

let activeConnectPromise = null;
let reconnectTimer = null;
const guardedNetworking = new WeakSet();
const guardedConnections = new WeakSet();

function attachNetworkingGuard(networking) {
  if (!networking || typeof networking.on !== 'function' || guardedNetworking.has(networking)) return;
  guardedNetworking.add(networking);

  networking.on('error', (err) => {
    const msg = err?.message || String(err);
    if (msg.includes('IP discovery') || msg.includes('socket closed')) {
      console.warn(`⚠️ [Voice Networking] UDP Socket ปิดระหว่างสลับสัญญาณเสียง (${msg}) — กำลังรอระบบกู้การเชื่อมต่อ`);
    } else {
      console.warn('⚠️ [Voice Networking Error]:', msg);
    }
  });
}

function scheduleReconnect(client, delayMs = 3000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToCafeVoice(client, true).catch(() => null);
  }, delayMs);
  if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
}

function attachConnectionGuards(connection, client) {
  if (!connection || guardedConnections.has(connection)) return;
  guardedConnections.add(connection);

  if (connection.state?.networking) {
    attachNetworkingGuard(connection.state.networking);
  }

  connection.on('stateChange', (oldState, newState) => {
    if (newState?.networking) {
      attachNetworkingGuard(newState.networking);
    }

    // ป้องกัน KeepAlive UDP ของ Networking ตัวเก่าค้างและปิด Socket ตัวใหม่
    const oldNetworking = oldState?.networking;
    const newNetworking = newState?.networking;
    if (oldNetworking && oldNetworking !== newNetworking) {
      const oldUdp = oldNetworking.state?.udp;
      if (oldUdp?.keepAliveInterval) {
        clearInterval(oldUdp.keepAliveInterval);
      }
    }
  });

  connection.on('error', (err) => {
    console.warn('⚠️ [Voice Connection Error]:', err?.message || err);
  });

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5000)
      ]);
    } catch (_) {
      console.log('🔄 [Voice Manager] บอทหลุดจากห้องเสียง กำลังล้างการเชื่อมต่อเก่าและกลับเข้าห้องคาเฟ่...');
      try {
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
          connection.destroy();
        }
      } catch (__) {}
      scheduleReconnect(client, 2500);
    }
  });
}

function ensureAudioPlayer() {
  if (!memory.cafeAudioPlayer) {
    memory.cafeAudioPlayer = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Play
      }
    });

    memory.cafeAudioPlayer.on(AudioPlayerStatus.Playing, () => {
      console.log('🔊 [Voice Manager] กำลังเล่นเสียงต้อนรับ welcome.mp3...');
    });

    memory.cafeAudioPlayer.on('error', (err) => {
      console.error('❌ [Audio Player Error]:', err.message);
    });
  }
  return memory.cafeAudioPlayer;
}

async function performConnect(client, forceRejoin = false) {
  if (!client || !client.isReady()) return null;

  await sodium.ready;

  const guild = client.guilds.cache.get(TARGET_GUILD_ID) || client.guilds.cache.first();
  if (!guild) return null;

  let channel = guild.channels.cache.get(CAFE_CHANNEL_ID);
  if (!channel) {
    channel = await guild.channels.fetch(CAFE_CHANNEL_ID).catch(() => null);
  }
  if (!channel || !channel.isVoiceBased()) {
    console.warn(`⚠️ [Voice Manager] ไม่พบห้องเสียงคาเฟ่ ID: ${CAFE_CHANNEL_ID}`);
    return null;
  }

  const player = ensureAudioPlayer();
  const existing = getVoiceConnection(guild.id);
  const botVoiceChannelId = guild.members?.me?.voice?.channelId;

  // หากเชื่อมต่ออยู่ห้องคาเฟ่และสถานะ Ready แล้ว ให้ใช้การเชื่อมต่อเดิม (ไม่เปิด Socket ใหม่ซ้อน)
  if (
    existing &&
    existing.state.status === VoiceConnectionStatus.Ready &&
    existing.joinConfig?.channelId === channel.id &&
    botVoiceChannelId === channel.id
  ) {
    attachConnectionGuards(existing, client);
    existing.subscribe(player);
    return existing;
  }

  // หากกำลังเชื่อมต่อห้องคาเฟ่อยู่แล้วและไม่ได้บังคับทำลาย ให้รอตัวเดิมเสร็จแทนการยิงซ้ำ
  if (
    !forceRejoin &&
    existing &&
    (existing.state.status === VoiceConnectionStatus.Signalling ||
      existing.state.status === VoiceConnectionStatus.Connecting) &&
    existing.joinConfig?.channelId === channel.id
  ) {
    attachConnectionGuards(existing, client);
    try {
      await entersState(existing, VoiceConnectionStatus.Ready, 15000);
      existing.subscribe(player);
      return existing;
    } catch (_) {}
  }

  // ทำลายการเชื่อมต่อเก่าอย่างสะอาดก่อนสร้าง Socket ใหม่ ป้องกัน Socket เก่าปิดชน IP Discovery
  if (existing && existing.state.status !== VoiceConnectionStatus.Destroyed) {
    try {
      existing.removeAllListeners(VoiceConnectionStatus.Disconnected);
      existing.destroy();
    } catch (_) {}
    await new Promise((res) => setTimeout(res, 400));
  }

  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: false
  });

  attachConnectionGuards(connection, client);
  connection.subscribe(player);

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 18000);
    console.log(`🎧 [Voice Manager] อเลสเทียเชื่อมต่อเสียงที่ห้อง "${channel.name}" พร้อมพูดต้อนรับแล้ว!`);
    return connection;
  } catch (readyErr) {
    console.warn('⚠️ [Voice Manager] รอสัญญาณเสียง Ready เกินเวลา กำลังลองเชื่อมต่อใหม่ในอีก 4 วินาที...');
    try {
      if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
        connection.removeAllListeners(VoiceConnectionStatus.Disconnected);
        connection.destroy();
      }
    } catch (_) {}
    scheduleReconnect(client, 4000);
    return null;
  }
}

async function connectToCafeVoice(client, forceRejoin = false) {
  if (!client || !client.isReady()) return null;

  // รวมคำขอเชื่อมต่อทั้งหมดให้รันทีละคิว ป้องกันการเรียก joinVoiceChannel ซ้อนทับกัน
  if (activeConnectPromise) {
    return activeConnectPromise;
  }

  activeConnectPromise = performConnect(client, forceRejoin)
    .catch((err) => {
      console.error('❌ [Voice Manager Error]:', err?.message || err);
      scheduleReconnect(client, 5000);
      return null;
    })
    .finally(() => {
      activeConnectPromise = null;
    });

  return activeConnectPromise;
}

async function playWelcomeSound(client) {
  try {
    await sodium.ready;

    const soundPath = path.join(__dirname, '../../assets/sounds/welcome.mp3');
    if (!fs.existsSync(soundPath)) {
      console.error(`❌ [Voice Manager] ไม่พบไฟล์เสียงที่: ${soundPath}`);
      return false;
    }

    const guild = client?.guilds?.cache?.get(TARGET_GUILD_ID) || client?.guilds?.cache?.first();
    let connection = guild ? getVoiceConnection(guild.id) : null;

    if (!connection || connection.state.status !== VoiceConnectionStatus.Ready) {
      if (client) {
        connection = await connectToCafeVoice(client, false);
      }
    }

    if (!connection || connection.state.status !== VoiceConnectionStatus.Ready) {
      return false;
    }

    const player = ensureAudioPlayer();
    connection.subscribe(player);

    const resource = createAudioResource(fs.createReadStream(soundPath), {
      inputType: StreamType.Arbitrary,
      inlineVolume: true
    });

    if (resource.volume) {
      resource.volume.setVolume(1.0);
    }

    player.play(resource);
    return true;
  } catch (err) {
    console.error('❌ [Play Welcome Sound Error]:', err.message);
    return false;
  }
}

module.exports = {
  connectToCafeVoice,
  playWelcomeSound
};