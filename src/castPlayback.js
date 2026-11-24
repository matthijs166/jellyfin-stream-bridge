const jellyfin = require("./jellyfin");
const chromecast = require("./chromecast");

// Resolves a Jellyfin item and starts it on the selected Chromecast.
async function playItem(itemId, { title, imageUrl, subtitleStreamIndex, startSeconds } = {}) {
  const [playback, details] = await Promise.all([
    jellyfin.resolvePlaybackUrl(itemId),
    jellyfin.getItemDetails(itemId)
  ]);

  // Image-based subtitles (PGS/VOBSUB) can't be converted to WebVTT, so they are skipped.
  // Every subtitle is loaded as a sidecar so it can be switched without reloading.
  const tracks = details.subtitleStreams.filter(s => s.isTextSubtitle !== false).map(s => {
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
  const activeTrackIds = typeof subtitleStreamIndex === "number" && subtitleStreamIndex >= 0
    ? [subtitleStreamIndex]
    : [];

  const status = await chromecast.playUrl(
    playback.streamUrl,
    playback.mimeType,
    { title: title || details.name, imageUrl: imageUrl || details.imageUrl },
    { tracks, activeTrackIds, startSeconds }
  );

  return {
    status,
    itemId,
    mediaSourceId: playback.mediaSourceId,
    playSessionId: playback.playSessionId
  };
}

module.exports = { playItem };
