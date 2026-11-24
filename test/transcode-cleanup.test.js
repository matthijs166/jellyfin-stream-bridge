const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

function createHarness() {
  const calls = [];
  let nextId = 0;
  let status = { connected: true, mediaSessionId: 0, playerState: "PLAYING", currentTime: 50 };
  let listener;
  let failedCleanup = null;
  let failedLoad = false;
  let loadWait = null;
  const jellyfin = {
    validatePlaybackUser: async () => {},
    reportPlaybackStart: async () => {},
    reportPlaybackProgress: async () => {},
    reportPlaybackStopped: async () => {},
    getItemDetails: async () => ({
      name: "Film", mediaSourceId: "source",
      subtitleStreams: [{ index: 3, isTextSubtitle: false }]
    }),
    resolvePlaybackUrl: async () => {
      const playSessionId = `session-${++nextId}`;
      calls.push(["resolve", playSessionId]);
      return { streamUrl: "http://jellyfin/stream", mimeType: "application/x-mpegURL",
        mediaSourceId: "source", playSessionId, isTranscoding: true };
    },
    stopTranscoding: async id => {
      calls.push(["cleanup", id]);
      if (id === failedCleanup) throw new Error("Jellyfin unavailable");
    },
    getSubtitleUrl: () => "http://jellyfin/sub.vtt",
    toBcp47Language: () => "en"
  };
  const chromecast = {
    onStatus: cb => { listener = cb; },
    getStatus: async () => status,
    playUrl: async () => {
      calls.push(["load"]);
      if (loadWait) await loadWait;
      if (failedLoad) throw new Error("Cast load failed");
      status = { ...status, mediaSessionId: status.mediaSessionId + 1 };
      return status;
    },
    stop: async () => {
      calls.push(["stop"]);
      status = { ...status, playerState: "IDLE" };
      return status;
    },
    selectDevice: device => { calls.push(["select", device]); },
    setActiveTracks: async () => status
  };
  const original = Module._load;
  delete require.cache[require.resolve("../src/castPlayback")];
  Module._load = function (request, parent, isMain) {
    if (request === "./jellyfin") return jellyfin;
    if (request === "./chromecast") return chromecast;
    return original.call(this, request, parent, isMain);
  };
  let playback;
  try {
    playback = require("../src/castPlayback");
  } finally {
    Module._load = original;
  }
  return {
    playback, calls,
    failCleanup: id => { failedCleanup = id; },
    failLoad: value => { failedLoad = value; },
    waitOnLoad: promise => { loadWait = promise; },
    setStatus: value => { status = { ...status, ...value }; },
    idle: () => listener({ ...status, playerState: "IDLE" })
  };
}

test("cleans up replaced transcodes only after the new stream loads, and on stop", async () => {
  const h = createHarness();
  await h.playback.playItem("first");
  h.calls.length = 0;
  await h.playback.changeSubtitle(3);
  assert.deepEqual(h.calls, [["resolve", "session-2"], ["load"], ["cleanup", "session-1"]]);
  h.calls.length = 0;
  await h.playback.stopPlayback();
  assert.deepEqual(h.calls, [["stop"], ["cleanup", "session-2"]]);
});

test("cleans failed loads and retries unsuccessful cleanup without stopping the current stream", async () => {
  const h = createHarness();
  await h.playback.playItem("first");
  h.failLoad(true);
  await assert.rejects(h.playback.playItem("second"), /Cast load failed/);
  assert.deepEqual(h.calls.at(-1), ["cleanup", "session-2"]);
  h.failLoad(false);
  h.failCleanup("session-1");
  await assert.rejects(h.playback.playItem("third"), /Failed to stop/);
  h.failCleanup(null);
  h.calls.length = 0;
  await h.playback.stopPlayback();
  assert.deepEqual(h.calls, [["stop"], ["cleanup", "session-1"], ["cleanup", "session-3"]]);
});

test("stops and cleans up the owned session when changing devices", async () => {
  const h = createHarness();
  await h.playback.playItem("first");
  h.calls.length = 0;
  const device = { name: "Other", host: "192.0.2.1" };
  await h.playback.selectDevice(device);
  assert.deepEqual(h.calls, [["stop"], ["cleanup", "session-1"], ["select", device]]);
});

test("cleans up when the receiver finishes playback", async () => {
  const h = createHarness();
  await h.playback.playItem("first");
  h.calls.length = 0;
  h.idle();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls, [["cleanup", "session-1"]]);
});

test("shutdown stops and cleans its session without stopping unrelated media", async () => {
  const h = createHarness();
  await h.playback.playItem("first");
  h.setStatus({ mediaSessionId: 999 });
  h.calls.length = 0;
  await h.playback.shutdownPlayback();
  assert.deepEqual(h.calls, [["select", null], ["cleanup", "session-1"]]);
  await assert.rejects(h.playback.playItem("second"), /shutting down/);
});

test("shutdown stops active playback before its transcode", async () => {
  const h = createHarness();
  await h.playback.playItem("first");
  h.calls.length = 0;
  await h.playback.shutdownPlayback();
  assert.deepEqual(h.calls, [["stop"], ["select", null], ["cleanup", "session-1"]]);
});

test("shutdown waits for a switch already loading and stops the replacement session", async () => {
  const h = createHarness();
  await h.playback.playItem("first");
  let release;
  h.waitOnLoad(new Promise(resolve => { release = resolve; }));
  h.calls.length = 0;
  const switching = h.playback.playItem("second");
  await new Promise(resolve => setImmediate(resolve));
  const shutdown = h.playback.shutdownPlayback();
  release();
  await switching;
  await shutdown;
  assert.deepEqual(h.calls, [
    ["resolve", "session-2"], ["load"], ["cleanup", "session-1"],
    ["stop"], ["select", null], ["cleanup", "session-2"]
  ]);
});
