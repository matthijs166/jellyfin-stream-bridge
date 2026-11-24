const jellyfin = require("./jellyfin");
const chromecast = require("./chromecast");

let currentPlayback = null;
let playbackOperation = null;
let shuttingDown = false;
let cleanupRetryTimer = null;
const transcodeSessions = new Set();

function scheduleCleanupRetry() {
  if (cleanupRetryTimer || shuttingDown) return;
  cleanupRetryTimer = setTimeout(async () => {
    cleanupRetryTimer = null;
    if (shuttingDown) return;
    if (playbackOperation) return scheduleCleanupRetry();
    try {
      await withPlaybackChange(() => cleanupTranscodes(currentPlayback?.transcodeSessionId));
    } catch (err) {
      console.error("Could not retry Jellyfin transcode cleanup:", err.message);
      scheduleCleanupRetry();
    }
  }, 10000);
  cleanupRetryTimer.unref();
}

async function cleanupTranscodes(exceptSessionId = null, retainSessionId = null) {
  const errors = [];
  for (const id of transcodeSessions) {
    if (id === exceptSessionId) continue;
    try {
      await jellyfin.stopTranscoding(id);
      if (id !== retainSessionId) transcodeSessions.delete(id);
    } catch (err) {
      errors.push(err);
      console.error("Could not stop Jellyfin transcode:", err.message);
    }
  }
  if (errors.length) {
    scheduleCleanupRetry();
    throw new AggregateError(errors, "Failed to stop one or more Jellyfin transcodes");
  }
}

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
  if (shuttingDown) throw new Error("The controller is shutting down");
  const transcodeSessionId = playback.isTranscoding ? playback.playSessionId : null;
  if (playback.isTranscoding && (typeof transcodeSessionId !== "string" || !transcodeSessionId.trim())) {
    throw new Error("Jellyfin transcode has no play session ID");
  }
  if (transcodeSessionId) {
    if (transcodeSessions.has(transcodeSessionId)) {
      throw new Error("Jellyfin reused an active transcode session ID");
    }
    transcodeSessions.add(transcodeSessionId);
  }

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
  let status;
  try {
    status = await withTimeout(chromecast.playUrl(
      playback.streamUrl,
      playback.mimeType,
      { title: title || details.name, imageUrl: imageUrl || details.imageUrl },
      options
    ), "Timed out loading Chromecast playback", 60000);
  } catch (err) {
    if (transcodeSessionId) {
      try {
        await jellyfin.stopTranscoding(transcodeSessionId);
        transcodeSessions.delete(transcodeSessionId);
      } catch (cleanupErr) {
        console.error("Could not stop failed Jellyfin transcode:", cleanupErr.message);
        scheduleCleanupRetry();
        throw new AggregateError([err, cleanupErr], `${err.message}; failed to stop Jellyfin transcode`);
      }
    }
    throw err;
  }

  currentPlayback = {
    itemId,
    title: title || details.name,
    imageUrl: imageUrl || details.imageUrl,
    mediaSourceId: playback.mediaSourceId,
    mediaSessionId: status.mediaSessionId,
    burnSubtitleStreamIndex,
    transcodeSessionId
  };
  await cleanupTranscodes(transcodeSessionId);
  return {
    status,
    itemId,
    mediaSourceId: playback.mediaSourceId,
    playSessionId: playback.playSessionId
  };
}

async function withPlaybackChange(action) {
  if (shuttingDown) throw new Error("The controller is shutting down");
  if (playbackOperation) throw new Error("Another playback change is already in progress");
  const operation = Promise.resolve().then(action);
  playbackOperation = operation;
  try {
    return await operation;
  } finally {
    if (playbackOperation === operation) playbackOperation = null;
  }
}

function playItem(itemId, options) {
  return withPlaybackChange(() => loadItem(itemId, options));
}

async function stopOwnedPlayback() {
  if (!currentPlayback) return;
  const status = await withTimeout(chromecast.getStatus({ requireFresh: true }), "Timed out checking Chromecast playback");
  if (!status.connected) throw new Error("Cannot stop playback: Chromecast is disconnected");
  if (status.playerState !== "IDLE" && status.mediaSessionId == null) {
    throw new Error("Cannot determine which Chromecast session is playing");
  }
  if (status.mediaSessionId === currentPlayback.mediaSessionId && status.playerState !== "IDLE") {
    await withTimeout(chromecast.stop(), "Timed out stopping Chromecast playback");
  }
}

function selectDevice(device) {
  return withPlaybackChange(async () => {
    let stopError;
    const activeSessionId = currentPlayback?.transcodeSessionId;
    try {
      await stopOwnedPlayback();
    } catch (err) {
      stopError = err;
    }
    if (!stopError) currentPlayback = null;
    let cleanupError;
    try {
      await cleanupTranscodes(null, stopError ? activeSessionId : null);
    } catch (err) {
      cleanupError = err;
    }
    if (stopError && cleanupError) throw new AggregateError([stopError, cleanupError], "Failed to stop playback and Jellyfin transcodes");
    if (stopError) throw stopError;
    if (cleanupError) throw cleanupError;
    chromecast.selectDevice(device);
  });
}

function stopPlayback() {
  return withPlaybackChange(async () => {
    let status;
    let stopError;
    const activeSessionId = currentPlayback?.transcodeSessionId;
    try {
      status = await withTimeout(chromecast.stop(), "Timed out stopping Chromecast playback");
    } catch (err) {
      stopError = err;
    }
    if (!stopError) currentPlayback = null;
    let cleanupError;
    try {
      await cleanupTranscodes(null, stopError ? activeSessionId : null);
    } catch (err) {
      cleanupError = err;
    }
    if (stopError && cleanupError) throw new AggregateError([stopError, cleanupError], "Failed to stop playback and Jellyfin transcodes");
    if (stopError) throw stopError;
    if (cleanupError) throw cleanupError;
    return status;
  });
}

function withTimeout(promise, message, timeoutMs = 5000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    })
  ]).finally(() => clearTimeout(timer));
}

async function shutdownPlayback() {
  shuttingDown = true;
  clearTimeout(cleanupRetryTimer);
  cleanupRetryTimer = null;
  const errors = [];
  if (playbackOperation) {
    try {
      await withTimeout(playbackOperation, "Timed out waiting for an active playback change");
    } catch (err) {
      errors.push(err);
      console.error("Could not finish playback change during shutdown:", err.message);
    }
  }
  try {
    await withTimeout(stopOwnedPlayback(), "Timed out stopping Chromecast playback");
  } catch (err) {
    errors.push(err);
    console.error("Could not stop Chromecast during shutdown:", err.message);
  } finally {
    chromecast.selectDevice(null);
  }
  try {
    await cleanupTranscodes();
  } catch (err) {
    errors.push(err);
  }
  if (errors.length) throw new AggregateError(errors, "Playback cleanup during shutdown failed");
}

function getBurnedSubtitleIndex(status) {
  if (!status.connected || !currentPlayback || currentPlayback.mediaSessionId == null ||
      status.mediaSessionId !== currentPlayback.mediaSessionId) return null;
  return currentPlayback.burnSubtitleStreamIndex;
}

function changeSubtitle(subtitleStreamIndex) {
  return withPlaybackChange(async () => {
    const status = await withTimeout(chromecast.getStatus({ requireFresh: true }), "Timed out checking Chromecast playback");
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
      return withTimeout(chromecast.setActiveTracks(subtitle ? [subtitle.index] : []), "Timed out changing Chromecast subtitles");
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

chromecast.onStatus(status => {
  if (shuttingDown || playbackOperation || !currentPlayback ||
      status.playerState !== "IDLE" || status.mediaSessionId !== currentPlayback.mediaSessionId) return;
  withPlaybackChange(async () => {
    currentPlayback = null;
    await cleanupTranscodes();
  }).catch(err => console.error("Could not clean up ended playback:", err.message));
});

module.exports = { playItem, changeSubtitle, getBurnedSubtitleIndex, selectDevice, stopPlayback, shutdownPlayback };
