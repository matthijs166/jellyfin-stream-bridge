const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

function harness() {
  const reports = [];
  let status = { connected: true, mediaSessionId: 0, playerState: "PLAYING", currentTime: 0 };
  let listener;
  let tick;
  let id = 0;
  const jellyfin = {
    validatePlaybackUser: async () => {},
    getItemDetails: async () => ({
      name: "Film", mediaSourceId: "source", runTimeSeconds: 100,
      subtitleStreams: [{ index: 3, isTextSubtitle: false }]
    }),
    resolvePlaybackUrl: async () => ({
      streamUrl: "stream", mimeType: "video/mp4", mediaSourceId: "source", playSessionId: `play-${++id}`
    }),
    getSubtitleUrl: () => "",
    toBcp47Language: () => undefined,
    reportPlaybackStart: async info => reports.push(["start", info]),
    reportPlaybackProgress: async info => reports.push(["progress", info]),
    reportPlaybackStopped: async info => reports.push(["stop", info]),
    stopTranscoding: async () => {}
  };
  const cast = {
    onStatus: cb => { listener = cb; },
    getStatus: async () => status,
    playUrl: async (url, mime, metadata, options) => {
      status = { ...status, mediaSessionId: status.mediaSessionId + 1,
        currentTime: options.startSeconds ?? 0, playerState: options.autoplay === false ? "PAUSED" : "PLAYING" };
      return status;
    },
    stop: async () => ({ ...status, playerState: "IDLE", currentTime: 0 }),
    selectDevice: () => {}
  };
  const originalLoad = Module._load;
  delete require.cache[require.resolve("../src/castPlayback")];
  Module._load = function (request, parent, isMain) {
    if (request === "./jellyfin") return jellyfin;
    if (request === "./chromecast") return cast;
    return originalLoad.call(this, request, parent, isMain);
  };
  let playback;
  try {
    playback = require("../src/castPlayback");
  } finally {
    Module._load = originalLoad;
  }
  return {
    playback, jellyfin, reports,
    async play(item, options) {
      const originalInterval = global.setInterval;
      global.setInterval = cb => { tick = cb; return { unref() {} }; };
      try { return await playback.playItem(item, options); }
      finally { global.setInterval = originalInterval; }
    },
    setStatus(value) { status = { ...status, ...value }; },
    emit(value) { status = { ...status, ...value }; listener(status); },
    async tick() { tick(); await new Promise(resolve => setImmediate(resolve)); },
    async flush() { await new Promise(resolve => setImmediate(resolve)); }
  };
}

test("reports start, periodic fresh position, pause, seek and stop in ticks", async () => {
  const h = harness();
  await h.play("item", { startSeconds: 12 });
  assert.deepEqual(h.reports[0], ["start", {
    ItemId: "item", MediaSourceId: "source", PlaySessionId: "play-1",
    PlayMethod: "DirectStream", CanSeek: true, IsPaused: false, PositionTicks: 120000000
  }]);
  h.setStatus({ currentTime: 25.5 });
  await h.tick();
  assert.equal(h.reports.at(-1)[1].PositionTicks, 255000000);
  h.emit({ playerState: "PAUSED", currentTime: 60 });
  await h.tick();
  assert.equal(h.reports.at(-1)[1].IsPaused, true);
  assert.equal(h.reports.at(-1)[1].PositionTicks, 600000000);
  await h.playback.stopPlayback();
  assert.deepEqual(h.reports.at(-1), ["stop", {
    ItemId: "item", MediaSourceId: "source", PlaySessionId: "play-1", PositionTicks: 600000000
  }]);
});

test("finishing reports duration; subtitle reload stays within one logical playback", async () => {
  const h = harness();
  await h.play("item");
  h.setStatus({ currentTime: 40, playerState: "PAUSED" });
  await h.playback.changeSubtitle(3);
  assert.deepEqual(h.reports.map(r => r[0]), ["start", "progress"]);
  assert.equal(h.reports[1][1].PlaySessionId, "play-2");
  assert.equal(h.reports[1][1].PositionTicks, 400000000);
  assert.equal(h.reports[1][1].IsPaused, true);
  h.emit({ playerState: "IDLE", idleReason: "FINISHED", currentTime: 0 });
  await h.flush();
  assert.equal(h.reports.at(-1)[0], "stop");
  assert.equal(h.reports.at(-1)[1].PositionTicks, 1000000000);
});

test("replacement stops old item before starting the new one; failed user validation prevents casting", async () => {
  const h = harness();
  await h.play("first");
  h.setStatus({ currentTime: 37 });
  await h.playback.playItem("second");
  assert.deepEqual(h.reports.map(r => r[0]), ["start", "stop", "start"]);
  assert.equal(h.reports[1][1].PositionTicks, 370000000);
  h.jellyfin.validatePlaybackUser = async () => { throw new Error("user token required"); };
  await assert.rejects(h.playback.playItem("third"), /user token required/);
  assert.equal(h.reports.length, 3);
});
