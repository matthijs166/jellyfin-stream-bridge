const jellyfin = require("./jellyfin");
const chromecast = require("./chromecast");

let currentPlayback = null;
let playbackOperation = null;
let shuttingDown = false;
let cleanupRetryTimer = null;
let progressTimer = null;
const transcodeSessions = new Set();

function updatePosition(playback, status) {
  if (status?.playerState !== "IDLE" && Number.isFinite(status?.currentTime) && status.currentTime >= 0) {
    playback.positionSeconds = status.currentTime;
  }
  if (status?.playerState && status.playerState !== "IDLE") {
    playback.playerState = status.playerState;
  }
}

function playbackInfo(playback) {
  return {
    ItemId: playback.itemId,
    MediaSourceId: playback.mediaSourceId,
    PlaySessionId: playback.playSessionId,
    PlayMethod: playback.isTranscoding ? "Transcode" : "DirectStream",
    CanSeek: true,
    IsPaused: playback.playerState === "PAUSED",
    PositionTicks: Math.round(playback.positionSeconds * 10000000)
  };
}

async function reportProgress(playback) {
  if (!playback.reported) {
    await jellyfin.reportPlaybackStart(playbackInfo(playback));
    playback.reported = true;
  } else {
    await jellyfin.reportPlaybackProgress(playbackInfo(playback));
  }
}

async function reportStopped(playback, status) {
  if (!playback) return;
  updatePosition(playback, status);
  if (status?.idleReason === "FINISHED" && playback.runTimeSeconds > 0) {
    playback.positionSeconds = playback.runTimeSeconds;
  }
  if (!playback.reported) await reportProgress(playback);
  const { ItemId, MediaSourceId, PlaySessionId, PositionTicks } = playbackInfo(playback);
  await jellyfin.reportPlaybackStopped({ ItemId, MediaSourceId, PlaySessionId, PositionTicks });
}

function startProgressTimer() {
  if (progressTimer) return;
  progressTimer = setInterval(() => {
    if (shuttingDown || playbackOperation || !currentPlayback) return;
    withPlaybackChange(async () => {
      const status = await withTimeout(chromecast.getStatus({ requireFresh: true }), "Timed out checking Chromecast playback");
      if (!status.connected) throw new Error("Cannot report playback: Chromecast is disconnected");
      if (status.mediaSessionId !== currentPlayback.mediaSessionId || status.playerState === "IDLE") {
        await reportStopped(currentPlayback, status.mediaSessionId === currentPlayback.mediaSessionId ? status : null);
        currentPlayback = null;
        await cleanupTranscodes();
        return;
      }
      updatePosition(currentPlayback, status);
      await reportProgress(currentPlayback);
    }).catch(err => console.error("Could not report Jellyfin playback:", err.message));
  }, 10000);
  progressTimer.unref();
}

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

async function loadItem(itemId, { title, imageUrl, subtitleStreamIndex, startSeconds, autoplay, mediaSourceId, continuing = false } = {}) {
  await jellyfin.validatePlaybackUser();
  const details = await jellyfin.getItemDetails(itemId, mediaSourceId);
  const selectedSubtitle = subtitleStreamIndex == null ? null :
    details.subtitleStreams.find(s => s.index === subtitleStreamIndex);
  if (subtitleStreamIndex != null && !selectedSubtitle) {
    throw new Error("Subtitle track is unavailable for this media source");
  }
  const burnSubtitleStreamIndex = selectedSubtitle?.isTextSubtitle === false ? selectedSubtitle.index : null;
  const previous = currentPlayback;
  if (previous && !continuing) {
    const previousStatus = await withTimeout(chromecast.getStatus({ requireFresh: true }), "Timed out checking Chromecast playback");
    if (previousStatus.connected && previousStatus.mediaSessionId === previous.mediaSessionId) {
      updatePosition(previous, previousStatus);
    }
  }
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

  let previousReportError;
  if (previous && !continuing) {
    try {
      await reportStopped(previous);
    } catch (err) {
      console.error("Could not report previous Jellyfin playback stopped:", err.message);
      previousReportError = err;
    }
  }
  currentPlayback = {
    itemId,
    title: title || details.name,
    imageUrl: imageUrl || details.imageUrl,
    mediaSourceId: playback.mediaSourceId,
    mediaSessionId: status.mediaSessionId,
    burnSubtitleStreamIndex,
    transcodeSessionId,
    playSessionId: playback.playSessionId,
    isTranscoding: !!playback.isTranscoding,
    runTimeSeconds: details.runTimeSeconds,
    positionSeconds: Number.isFinite(startSeconds) && startSeconds >= 0 ? startSeconds : 0,
    playerState: autoplay === false ? "PAUSED" : "PLAYING",
    reported: !!(continuing && previous?.reported)
  };
  updatePosition(currentPlayback, status);
  startProgressTimer();
  let reportError;
  try {
    await reportProgress(currentPlayback);
  } catch (err) {
    reportError = err;
  }
  try {
    await cleanupTranscodes(transcodeSessionId);
  } catch (err) {
    if (reportError) throw new AggregateError([reportError, err], "Failed to report playback and clean up old transcodes");
    throw err;
  }
  if (reportError) throw reportError;
  if (previousReportError) throw new Error("New playback started, but the previous Jellyfin playback could not be reported stopped", { cause: previousReportError });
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
    updatePosition(currentPlayback, status);
    await withTimeout(chromecast.stop(), "Timed out stopping Chromecast playback");
  }
  return status.mediaSessionId === currentPlayback.mediaSessionId ? status : null;
}

function selectDevice(device) {
  return withPlaybackChange(async () => {
    let stopError;
    const activeSessionId = currentPlayback?.transcodeSessionId;
    let status;
    try {
      status = await stopOwnedPlayback();
    } catch (err) {
      stopError = err;
    }
    if (!stopError && currentPlayback) {
      await reportStopped(currentPlayback, status);
      currentPlayback = null;
    }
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
      if (currentPlayback) {
        const beforeStop = await withTimeout(chromecast.getStatus({ requireFresh: true }), "Timed out checking Chromecast playback");
        if (beforeStop.connected && beforeStop.mediaSessionId === currentPlayback.mediaSessionId) updatePosition(currentPlayback, beforeStop);
      }
      status = await withTimeout(chromecast.stop(), "Timed out stopping Chromecast playback");
    } catch (err) {
      stopError = err;
    }
    if (!stopError && currentPlayback) {
      await reportStopped(currentPlayback, status);
      currentPlayback = null;
    }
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
  clearInterval(progressTimer);
  progressTimer = null;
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
    const status = await withTimeout(stopOwnedPlayback(), "Timed out stopping Chromecast playback");
    if (currentPlayback) {
      await reportStopped(currentPlayback, status);
      currentPlayback = null;
    }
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
      autoplay: status.playerState !== "PAUSED", continuing: true
    });
    return result.status;
  });
}

chromecast.onStatus(status => {
  if (shuttingDown || !currentPlayback || status.mediaSessionId !== currentPlayback.mediaSessionId) return;
  updatePosition(currentPlayback, status);
  if (playbackOperation || status.playerState !== "IDLE") return;
  withPlaybackChange(async () => {
    await reportStopped(currentPlayback, status);
    currentPlayback = null;
    await cleanupTranscodes();
  }).catch(err => console.error("Could not report Chromecast playback:", err.message));
});

module.exports = { playItem, changeSubtitle, getBurnedSubtitleIndex, selectDevice, stopPlayback, shutdownPlayback };
