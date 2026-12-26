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

    if (
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'youtube-nocookie.com'
    ) {
      const vParam = parsed.searchParams.get('v') || '';
      if (/^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;

      const pathMatch = parsed.pathname.match(/^\/(?:embed|shorts|live|v)\/([a-zA-Z0-9_-]{11})/i);
      if (pathMatch) return pathMatch[1];
    }
  } catch (_) {}

  const fallback = input.match(/(?:v=|youtu\.be\/|shorts\/|live\/|embed\/)([a-zA-Z0-9_-]{11})/i);
  return fallback ? fallback[1] : '';
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOEmbed(videoId) {
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
    const res = await fetchWithTimeout(url, {}, 3500);
    if (!res.ok) return {};
    const data = await res.json().catch(() => ({}));
    return {
      title: String(data?.title || '').trim(),
      channelName: String(data?.author_name || '').trim(),
      thumbnailUrl: String(data?.thumbnail_url || '').trim()
    };
  } catch (_) {
    return {};
  }
}

async function fetchWatchDetails(videoId) {
  try {
    const res = await fetchWithTimeout(
      `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9,th;q=0.8'
        }
      },
      4500
    );
    if (!res.ok) return {};
    const html = await res.text();

    const detailsIdx = html.indexOf('"videoDetails"');
    const slice = detailsIdx !== -1 ? html.slice(detailsIdx, detailsIdx + 4500) : html.slice(0, 65000);

    const lenMatch = slice.match(/"lengthSeconds":"(\d+)"/);
    const durationSec = lenMatch ? Number(lenMatch[1]) : 0;
    const isLiveNow = /"isLive":true/.test(slice) || (durationSec === 0 && /"isLiveContent":true/.test(slice));

    let authorFallback = '';
    const authorMatch = slice.match(/"author":"((?:\\.|[^"\\])*)"/);
    if (authorMatch) {
      try {
        authorFallback = JSON.parse(`"${authorMatch[1]}"`);
      } catch (_) {}
    }

    return {
      durationSec: Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : 0,
      isLive: Boolean(isLiveNow),
      channelName: authorFallback
    };
  } catch (_) {
    return {};
  }
}

async function fetchYouTubeMeta(rawInput) {
  const videoId = extractYouTubeVideoId(rawInput);
  if (!videoId) return null;

  const [oembed, watch] = await Promise.all([fetchOEmbed(videoId), fetchWatchDetails(videoId)]);
  const fallbackThumb = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;

  return {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    thumbnailUrl: oembed.thumbnailUrl || fallbackThumb,
    title: (oembed.title || 'วิดีโอ YouTube').slice(0, 140),
    channelName: (oembed.channelName || watch.channelName || 'YouTube').slice(0, 90),
    durationSec: watch.durationSec || 0,
    isLive: Boolean(watch.isLive)
  };
}

module.exports = {
  extractYouTubeVideoId,
  fetchYouTubeMeta
};