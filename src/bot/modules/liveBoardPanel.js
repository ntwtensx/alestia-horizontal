const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  Events,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require('discord.js');
const mongoose = require('mongoose');
const LiveBoardPanel = require('../../models/LiveBoardPanel');
const UserDB = require('../../models/User');
const liveBoardHub = require('../../utils/liveBoardHub');
const { fetchYouTubeMeta } = require('../../utils/youtubeMeta');

const PANEL_CHANNEL_ID = process.env.LIVEBOARD_PANEL_CHANNEL_ID || '1101181986770538557';
const PANEL_DB_KEY = 'liveboard_queue_panel';
const DEFAULT_THUMBNAIL =
  'https://cdn.discordapp.com/attachments/1101849246338142228/1586366186503938169/4ORne1Iio.png?ex=6b310a24&is=6b2fb8a4&hm=35a0d568f657e5ae71a0620a63bab0fc97c5ac3697cc595aab2ee6093b42f267&';

const EMOJI_SPKRAN = '<a:spkran:1513650594546712706>';
const EMOJI_BUNNY = '<:14618bunnyoutline:1570084097622155365>';
const EMOJI_LOADER = '<a:mloader:1570077645624971356>';

let attachedClient = null;
let cachedMessageId = '';
let syncTimer = null;
let isSyncing = false;
let pendingResync = false;

function cleanText(str, maxLen = 72) {
  const s = String(str || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[*_`~|>]/g, '')
    .trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function formatClipLength(durationSec, isLive) {
  if (isLive) return 'ถ่ายทอดสด (LIVE)';
  const total = Math.max(0, Math.floor(Number(durationSec || 0)));
  if (total <= 0) return '00.00 นาที';
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${pad(mins)}.${pad(secs)} ชม.`;
  return `${pad(mins)}.${pad(secs)} นาที`;
}

function formatRequester(item) {
  if (item?.requestedById && /^\d{15,22}$/.test(String(item.requestedById))) {
    return `<@${item.requestedById}>`;
  }
  return cleanText(item?.requestedBy || 'สมาชิกคาเฟ่', 40);
}

function getThumbUrl(item) {
  if (item?.videoId) {
    return `https://i.ytimg.com/vi/${encodeURIComponent(item.videoId)}/hqdefault.jpg`;
  }
  return DEFAULT_THUMBNAIL;
}

function buildQueueLines(queue, isMusic) {
  const list = Array.isArray(queue) ? queue : [];
  if (list.length === 0) {
    return `- ${EMOJI_BUNNY} ยังไม่มี${isMusic ? 'เพลง' : 'คลิป'}ในคิวถัดไป`;
  }

  const maxShow = 5;
  const lines = list.slice(0, maxShow).map((item, idx) => {
    const title = cleanText(item.title || 'YouTube', 58);
    const channel = cleanText(item.channelName || 'YouTube', 34);
    const req = formatRequester(item);
    const prefix = idx === 0 ? `${EMOJI_BUNNY}ꜛ` : EMOJI_LOADER;
    return `- ${prefix}${title} - ${channel}\n> จาก ${req}`;
  });

  if (list.length > maxShow) {
    lines.push(`-# ...และอีก ${list.length - maxShow} รายการในคิว`);
  }

  return lines.join('\n');
}

function buildDeckContainer(deckName, deckState, accentColor) {
  const isMusic = deckName === 'music';
  const cur = deckState?.current || null;
  const queue = Array.isArray(deckState?.queue) ? deckState.queue : [];
  const isPlaying = Boolean(deckState?.isPlaying && cur);
  const loop = Boolean(deckState?.loop);
  const volume = Number.isFinite(Number(deckState?.volume))
    ? Number(deckState.volume)
    : isMusic
      ? 55
      : 80;

  let headerText;
  if (cur) {
    const title = cleanText(cur.title || (isMusic ? 'เพลง YouTube' : 'คลิป YouTube'), 74);
    const channel = cleanText(cur.channelName || 'YouTube', 44);
    const durText = formatClipLength(cur.durationSec, cur.isLive);
    const statusSuffix = isPlaying ? '' : ' (หยุดชั่วคราว)';
    headerText =
      `### ${EMOJI_SPKRAN} ${title}${statusSuffix}\n` +
      `> - **${channel}** - *${durText}*\n` +
      `> จาก ${formatRequester(cur)}`;
  } else {
    headerText =
      `### ${EMOJI_SPKRAN} ${isMusic ? 'ไม่มีเพลงที่กำลังเล่น' : 'ไม่มีคลิปที่กำลังเล่น'}\n` +
      `> - **พร้อมรับคิว** - *00.00 นาที*\n` +
      `> กดปุ่มส่งลิงก์ด้านล่างเพื่อเพิ่ม${isMusic ? 'เพลง' : 'คลิป'}ขึ้นหน้าเว็บไลฟ์`;
  }

  const queueText = buildQueueLines(queue, isMusic);

  const controlsRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`lbpanel:modal:${deckName}`)
      .setLabel(isMusic ? 'ส่งลิงก์เพลง' : 'ส่งลิงก์คลิป')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`lbpanel:toggle:${deckName}`)
      .setLabel(isPlaying ? 'พัก' : 'เล่น')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!cur && queue.length === 0),
    new ButtonBuilder()
      .setCustomId(`lbpanel:skip:${deckName}`)
      .setLabel(isMusic ? 'ข้ามเพลง' : 'ข้ามคลิป')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!cur),
    new ButtonBuilder()
      .setCustomId(`lbpanel:loop:${deckName}`)
      .setLabel(loop ? 'วนซ้ำ: เปิด' : 'วนซ้ำ')
      .setStyle(loop ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`lbpanel:volmenu:${deckName}`)
      .setLabel(volume <= 0 ? 'เสียง: ปิด' : `เสียง ${volume}%`)
      .setStyle(ButtonStyle.Secondary)
  );

  return new ContainerBuilder()
    .setAccentColor(accentColor)
    .addSectionComponents((section) =>
      section
        .addTextDisplayComponents((textDisplay) => textDisplay.setContent(headerText))
        .setThumbnailAccessory((thumbnail) => thumbnail.setURL(getThumbUrl(cur)))
    )
    .addSeparatorComponents((separator) => separator.setDivider(true))
    .addTextDisplayComponents((textDisplay) => textDisplay.setContent(queueText))
    .addSeparatorComponents((separator) => separator.setDivider(true))
    .addActionRowComponents(controlsRow);
}

function buildPanelComponents(decksState) {
  const state = decksState || liveBoardHub.getAllDecksState();
  return [
    buildDeckContainer('video', state.video, 15776895),
    buildDeckContainer('music', state.music, 13233118)
  ];
}

function buildVolumePopupPayload(deckName) {
  const state = liveBoardHub.getAllDecksState();
  const deck = state[deckName];
  const vol = Number(deck?.volume ?? (deckName === 'music' ? 55 : 80));
  const label = deckName === 'music' ? 'เสียงเพลง' : 'เสียงจอภาพ (กำลังดู)';

  const presets = [0, 25, 50, 75, 100];
  const row1 = new ActionRowBuilder().addComponents(
    presets.map((p) =>
      new ButtonBuilder()
        .setCustomId(`lbpanel:volset:${deckName}:${p}`)
        .setLabel(p === 0 ? '0% (ปิด)' : `${p}%`)
        .setStyle(vol === p ? ButtonStyle.Success : ButtonStyle.Secondary)
    )
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`lbpanel:volstep:${deckName}:-10`)
      .setLabel('-10%')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(vol <= 0),
    new ButtonBuilder()
      .setCustomId(`lbpanel:volstep:${deckName}:10`)
      .setLabel('+10%')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(vol >= 100),
    new ButtonBuilder()
      .setCustomId(`lbpanel:volmodal:${deckName}`)
      .setLabel('พิมพ์ตัวเลข (0-100)')
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    content: `**ปรับระดับ${label}** · ปัจจุบัน: **${vol}%**\nเลือกค่าระดับเสียงที่ต้องการด้านล่าง (ปรับสดขึ้นหน้าเว็บไลฟ์ทันที)`,
    components: [row1, row2]
  };
}

async function waitForDbReady(timeoutMs = 5000) {
  if (mongoose.connection.readyState === 1) return true;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(mongoose.connection.readyState === 1), timeoutMs);
    mongoose.connection.once('connected', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function resolvePanelChannel(client) {
  if (!client) return null;
  let ch = client.channels?.cache?.get(PANEL_CHANNEL_ID);
  if (!ch) {
    ch = await client.channels?.fetch?.(PANEL_CHANNEL_ID).catch(() => null);
  }
  if (!ch || typeof ch.send !== 'function') return null;
  return ch;
}

async function savePanelMessageId(messageId) {
  cachedMessageId = String(messageId || '');
  if (!cachedMessageId || mongoose.connection.readyState !== 1) return;
  await LiveBoardPanel.findOneAndUpdate(
    { key: PANEL_DB_KEY },
    { key: PANEL_DB_KEY, channelId: PANEL_CHANNEL_ID, messageId: cachedMessageId },
    { upsert: true, new: true }
  ).catch(() => null);
}

async function findExistingPanelMessage(client, channel) {
  if (cachedMessageId) {
    const found = await channel.messages.fetch(cachedMessageId).catch(() => null);
    if (found) return found;
    cachedMessageId = '';
  }

  if (mongoose.connection.readyState === 1) {
    const doc = await LiveBoardPanel.findOne({ key: PANEL_DB_KEY }).lean().catch(() => null);
    if (doc && doc.channelId === PANEL_CHANNEL_ID && doc.messageId) {
      const found = await channel.messages.fetch(doc.messageId).catch(() => null);
      if (found) {
        cachedMessageId = found.id;
        return found;
      }
    }
  }

  // สำรอง: สแกนข้อความล่าสุดของบอทในห้อง เพื่อไม่ให้ส่งซ้ำหากข้อมูล DB ยังไม่เคยบันทึก
  const recent = await channel.messages.fetch({ limit: 15 }).catch(() => null);
  if (recent) {
    const existing = recent.find(
      (m) =>
        m.author?.id === client.user?.id &&
        (m.flags?.has?.(MessageFlags.IsComponentsV2) || (Array.isArray(m.components) && m.components.length >= 2))
    );
    if (existing) {
      await savePanelMessageId(existing.id);
      return existing;
    }
  }

  return null;
}

async function syncPanelNow(decksState) {
  const client = attachedClient;
  if (!client || typeof client.isReady !== 'function' || !client.isReady()) return;

  if (isSyncing) {
    pendingResync = true;
    return;
  }

  isSyncing = true;
  try {
    const channel = await resolvePanelChannel(client);
    if (!channel) return;

    const components = buildPanelComponents(decksState);
    const payload = {
      flags: MessageFlags.IsComponentsV2,
      components,
      allowedMentions: { parse: [] }
    };

    const existing = await findExistingPanelMessage(client, channel);
    if (existing) {
      try {
        await existing.edit(payload);
        return;
      } catch (err) {
        if (err?.code !== 10008) {
          console.error('⚠️ [LiveBoardPanel] แก้ไขข้อความพาเนลไม่สำเร็จ:', err?.message || err);
          return;
        }
        cachedMessageId = '';
      }
    }

    const sent = await channel.send(payload);
    await savePanelMessageId(sent.id);
    console.log(`📌 [LiveBoardPanel] สร้างข้อความพาเนลคิวใหม่ในห้อง ${PANEL_CHANNEL_ID} (ID: ${sent.id})`);
  } catch (err) {
    console.error('❌ [LiveBoardPanel] อัปเดตพาเนลไม่สำเร็จ:', err?.message || err);
  } finally {
    isSyncing = false;
    if (pendingResync) {
      pendingResync = false;
      schedulePanelSync(500);
    }
  }
}

function schedulePanelSync(delayMs = 900) {
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    syncPanelNow();
  }, delayMs);
  if (typeof syncTimer.unref === 'function') syncTimer.unref();
}

async function resolveDisplayName(interaction) {
  const userDoc = await UserDB.findOne({ discordId: interaction.user.id })
    .select('nickname')
    .lean()
    .catch(() => null);
  const cleanNick = (userDoc?.nickname || '').trim().replace(/^คุณ\s*/, '');
  return cleanNick
    ? `คุณ${cleanNick}`
    : interaction.member?.displayName || interaction.user.globalName || interaction.user.username;
}

async function handleInteraction(interaction) {
  if (!interaction) return false;
  const customId = String(interaction.customId || '');
  if (!customId.startsWith('lbpanel:')) return false;

  const parts = customId.split(':');
  const action = parts[1];
  const deckName = parts[2] === 'music' ? 'music' : 'video';
  const isMusic = deckName === 'music';

  try {
    // 1. กดปุ่มส่งลิงก์ -> เปิด Modal แบบฟอร์มกรอกลิงก์ YouTube
    if (interaction.isButton() && action === 'modal') {
      const modal = new ModalBuilder()
        .setCustomId(`lbpanel:submitlink:${deckName}`)
        .setTitle(isMusic ? 'ส่งลิงก์เพลงขึ้นคิวไลฟ์' : 'ส่งลิงก์คลิปขึ้นจอกำลังดู');

      const urlInput = new TextInputBuilder()
        .setCustomId('yt_url')
        .setLabel('ลิงก์ YouTube ที่ต้องการส่งขึ้นคิว')
        .setPlaceholder('https://www.youtube.com/watch?v=...')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(300);

      modal.addComponents(new ActionRowBuilder().addComponents(urlInput));
      await interaction.showModal(modal);
      return true;
    }

    // 2. กดปุ่มปรับระดับเสียง -> เปิดแผงปรับเสียงส่วนตัว (Ephemeral)
    if (interaction.isButton() && action === 'volmenu') {
      await interaction.reply({
        ...buildVolumePopupPayload(deckName),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    // 3. กดปุ่มพิมพ์ตัวเลขระดับเสียงเอง -> เปิด Modal กรอก 0-100
    if (interaction.isButton() && action === 'volmodal') {
      const curVol = liveBoardHub.getAllDecksState()[deckName]?.volume ?? 50;
      const modal = new ModalBuilder()
        .setCustomId(`lbpanel:submitvol:${deckName}`)
        .setTitle(`ตั้งระดับ${isMusic ? 'เสียงเพลง' : 'เสียงจอภาพ'} (0 - 100)`);

      const volInput = new TextInputBuilder()
        .setCustomId('vol_value')
        .setLabel('ระบุตัวเลขระดับเสียง 0 ถึง 100')
        .setPlaceholder('เช่น 65')
        .setValue(String(curVol))
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(3);

      modal.addComponents(new ActionRowBuilder().addComponents(volInput));
      await interaction.showModal(modal);
      return true;
    }

    // 4. กดปุ่ม Preset ระดับเสียง หรือ +/-10% ในแผงส่วนตัว
    if (interaction.isButton() && (action === 'volset' || action === 'volstep')) {
      const argNum = Number(parts[3]);
      let targetVol = argNum;
      if (action === 'volstep') {
        const curVol = Number(liveBoardHub.getAllDecksState()[deckName]?.volume ?? 50);
        targetVol = Math.max(0, Math.min(100, curVol + argNum));
      }
      liveBoardHub.controlDeck(deckName, 'volume', { value: targetVol });
      await interaction.update(buildVolumePopupPayload(deckName));
      return true;
    }

    // 5. ปุ่มควบคุมบนแผงหลัก: พัก/เล่น, ข้าม, วนซ้ำ
    if (interaction.isButton() && ['toggle', 'skip', 'loop'].includes(action)) {
      await interaction.deferUpdate();
      liveBoardHub.controlDeck(deckName, action);
      schedulePanelSync(200);
      return true;
    }

    // 6. ส่งฟอร์มลิงก์ YouTube จาก Modal
    if (interaction.isModalSubmit() && action === 'submitlink') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const rawUrl = interaction.fields.getTextInputValue('yt_url').trim();
      const meta = await fetchYouTubeMeta(rawUrl);

      if (!meta) {
        await interaction.editReply('ไม่พบรหัสวิดีโอในลิงก์ YouTube นี้ กรุณาตรวจสอบและส่งลิงก์ใหม่อีกครั้งครับ');
        return true;
      }

      const displayName = await resolveDisplayName(interaction);
      const res = liveBoardHub.enqueueItem(deckName, {
        ...meta,
        requestedBy: displayName,
        requestedById: interaction.user.id
      });

      schedulePanelSync(150);

      const durText = formatClipLength(meta.durationSec, meta.isLive);
      const statusText =
        res.status === 'playing'
          ? `เปิด **${meta.title}** (${meta.channelName} · ${durText}) ขึ้น${isMusic ? 'ช่องเพลง' : 'จอกำลังดู'}เรียบร้อยแล้วครับ`
          : `เพิ่ม **${meta.title}** (${meta.channelName} · ${durText}) เข้าคิว${isMusic ? 'เพลง' : 'คลิป'}ลำดับที่ **#${res.position}** เรียบร้อยแล้วครับ`;

      await interaction.editReply(statusText);
      return true;
    }

    // 7. ส่งตัวเลขระดับเสียงจาก Modal
    if (interaction.isModalSubmit() && action === 'submitvol') {
      const raw = interaction.fields.getTextInputValue('vol_value').trim();
      const val = Number(raw);
      if (!Number.isFinite(val) || val < 0 || val > 100) {
        await interaction.reply({
          content: 'กรุณาระบุตัวเลขระดับเสียงระหว่าง 0 ถึง 100 เท่านั้นครับ',
          flags: MessageFlags.Ephemeral
        });
        return true;
      }
      liveBoardHub.controlDeck(deckName, 'volume', { value: Math.round(val) });
      schedulePanelSync(150);
      await interaction.reply({
        ...buildVolumePopupPayload(deckName),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }
  } catch (err) {
    console.error('❌ [LiveBoardPanel Interaction Error]:', err?.message || err);
    if (!interaction.replied && !interaction.deferred && typeof interaction.reply === 'function') {
      await interaction
        .reply({ content: 'เกิดข้อผิดพลาดระหว่างดำเนินการ ลองใหม่อีกครั้งครับ', flags: MessageFlags.Ephemeral })
        .catch(() => null);
    }
  }

  return true;
}

function attach(botClient) {
  if (!botClient || attachedClient === botClient) return;
  attachedClient = botClient;

  // อัปเดตพาเนลอัตโนมัติเมื่อมีการเปลี่ยนคิว/เพลง/เสียงจากทุกช่องทาง (/page/liveset, !yt, !music, จบคลิป)
  if (typeof liveBoardHub.onDecksChange === 'function') {
    liveBoardHub.onDecksChange(() => schedulePanelSync(900));
  }

  botClient.on('interactionCreate', (interaction) => {
    handleInteraction(interaction).catch((err) => {
      console.error('❌ [LiveBoardPanel Listener Error]:', err?.message || err);
    });
  });

  const bootPanel = async () => {
    await waitForDbReady(6000);
    await syncPanelNow();
  };

  if (typeof botClient.isReady === 'function' && botClient.isReady()) {
    bootPanel();
  } else {
    const readyEvent = Events?.ClientReady || 'ready';
    botClient.once(readyEvent, bootPanel);
  }
}

module.exports = {
  PANEL_CHANNEL_ID,
  attach,
  syncPanelNow,
  schedulePanelSync,
  handleInteraction
};