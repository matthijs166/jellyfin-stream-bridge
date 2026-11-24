const jellyfin = require("./jellyfin");
const chromecast = require("./chromecast");

let currentPlayback = null;
let playbackChanging = false;

async function loadItem(itemId, { title, imageUrl, subtitleStreamIndex, startSeconds, autoplay, mediaSourceId } = {}) {
  const details = await jellyfin.getItemDetails(itemId, mediaSourceId);
  const selectedSubtitle = subtitleStreamIndex == null ? null :
    details.subtitleStreams.find(s => s.index === subtitleStreamIndex);
  if (subtitleStreamIndex != null && !selectedSubtitle) {
    throw new Error("Subtitle track is unavailable for this media source");
  }
  const burnSubtitleStreamIndex = selectedSubtitle?.isTextSubtitle === false ? selectedSubtitle.index : null;
  const playback = await jellyfin.resolvePlaybackUrl(itemId, {
    mediaSourceId: mediaSourceId || details.mediaSourceId,
    burnSubtitleStreamIndex
  });

  // Burned-in subtitles and receiver text tracks must not be enabled together.
  const tracks = details.subtitleStreams.filter(s => burnSubtitleStreamIndex == null && s.isTextSubtitle !== false).map(s => {
    const track = {
      trackId: s.index,
      type: "TEXT",
      subtype: "SUBTITLES",
      trackContentId: jellyfin.getSubtitleUrl(itemId, playback.mediaSourceId, s.index),
      trackContentType: "text/vtt",
      name: s.title
    };
    // The receiver refuses to activate tracks whose language isn't BCP-47.
    const language = jellyfin.toBcp47Language(s.language);
    if (language) track.language = language;
    return track;
  });
  const activeTrackIds = selectedSubtitle && burnSubtitleStreamIndex == null
    ? [subtitleStreamIndex]
    : [];

  const options = { tracks, activeTrackIds, startSeconds };
  if (autoplay !== undefined) options.autoplay = autoplay;
  const status = await chromecast.playUrl(
    playback.streamUrl,
    playback.mimeType,
    { title: title || details.name, imageUrl: imageUrl || details.imageUrl },
    options
  );

  currentPlayback = {
    itemId,
    title: title || details.name,
    imageUrl: imageUrl || details.imageUrl,
    mediaSourceId: playback.mediaSourceId,
    mediaSessionId: status.mediaSessionId,
    burnSubtitleStreamIndex
  };
  return {
    status,
    itemId,
    mediaSourceId: playback.mediaSourceId,
    playSessionId: playback.playSessionId
  };
}

async function withPlaybackChange(action) {
  if (playbackChanging) throw new Error("Another playback change is already in progress");
  playbackChanging = true;
  try {
    return await action();
  } finally {
    playbackChanging = false;
  }
}

function playItem(itemId, options) {
  return withPlaybackChange(() => loadItem(itemId, options));
}

function clearPlayback() {
  if (playbackChanging) throw new Error("Another playback change is already in progress");
  currentPlayback = null;
}

function stopPlayback() {
  return withPlaybackChange(async () => {
    const status = await chromecast.stop();
    currentPlayback = null;
    return status;
  });
}

function getBurnedSubtitleIndex(status) {
  if (!status.connected || !currentPlayback || currentPlayback.mediaSessionId == null ||
      status.mediaSessionId !== currentPlayback.mediaSessionId) return null;
  return currentPlayback.burnSubtitleStreamIndex;
}

function changeSubtitle(subtitleStreamIndex) {
  return withPlaybackChange(async () => {
    const status = await chromecast.getStatus({ requireFresh: true });
    if (!status.connected || !currentPlayback || currentPlayback.mediaSessionId == null ||
        status.mediaSessionId !== currentPlayback.mediaSessionId ||
        !["PLAYING", "PAUSED", "BUFFERING"].includes(status.playerState)) {
      throw new Error("No matching playback session; cast the item again before changing subtitles");
    }

    const details = await jellyfin.getItemDetails(currentPlayback.itemId, currentPlayback.mediaSourceId);
    const subtitle = subtitleStreamIndex == null ? null :
      details.subtitleStreams.find(s => s.index === subtitleStreamIndex);
    if (subtitleStreamIndex != null && !subtitle) {
      throw new Error("Subtitle track is unavailable for this media source");
    }

    if (currentPlayback.burnSubtitleStreamIndex == null && subtitle?.isTextSubtitle !== false) {
      return chromecast.setActiveTracks(subtitle ? [subtitle.index] : []);
    }
    if (!Number.isFinite(status.currentTime) || status.currentTime < 0) {
      throw new Error("Cannot change image subtitles because the playback position is unavailable");
    }

    const { itemId, title, imageUrl, mediaSourceId } = currentPlayback;
    const result = await loadItem(itemId, {
      title, imageUrl, mediaSourceId, subtitleStreamIndex, startSeconds: status.currentTime,
      autoplay: status.playerState !== "PAUSED"
    });
    return result.status;
  });
}

module.exports = { playItem, changeSubtitle, getBurnedSubtitleIndex, clearPlayback, stopPlayback };
