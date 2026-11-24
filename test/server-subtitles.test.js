const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

test("subtitle API switches between text, image and off while preserving playback", async () => {
  const calls = [];
  let status = { connected: true, device: "Cast", mediaSessionId: 0, playerState: "PLAYING", currentTime: 80 };
  const jellyfin = {
    validatePlaybackUser: async () => {},
    reportPlaybackStart: async () => {},
    reportPlaybackProgress: async () => {},
    reportPlaybackStopped: async () => {},
    getItemDetails: async () => ({
      name: "Film", mediaSourceId: "source",
      subtitleStreams: [
        { index: 2, title: "Text", language: "eng", isTextSubtitle: true },
        { index: 3, title: "PGS", language: "eng", isTextSubtitle: false }
      ]
    }),
    resolvePlaybackUrl: async (id, options) => {
      calls.push(["resolve", options]);
      return { streamUrl: "http://jellyfin/stream", mimeType: "application/x-mpegURL", mediaSourceId: "source" };
    },
    getSubtitleUrl: (id, source, index) => `http://jellyfin/${index}.vtt`,
    toBcp47Language: () => "en"
  };
  const chromecast = {
    onStatus: () => {},
    getStatus: async () => status,
    playUrl: async (url, mime, metadata, options) => {
      calls.push(["load", options]);
      status = {
        ...status, mediaSessionId: status.mediaSessionId + 1,
        playerState: options.autoplay === false ? "PAUSED" : "PLAYING",
        activeTrackIds: options.activeTrackIds
      };
      return status;
    },
    setActiveTracks: async ids => {
      calls.push(["tracks", ids]);
      status = { ...status, activeTrackIds: ids };
      return status;
    }
  };
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "../config.json") return { controller: { key: "test-key" } };
    if (request === "./jellyfin") return jellyfin;
    if (request === "./chromecast") return chromecast;
    return load.call(this, request, parent, isMain);
  };
  let app;
  try {
    app = require("../src/server");
  } finally {
    Module._load = load;
  }
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "x-controller-key": "test-key", "Content-Type": "application/json" };
  const post = (path, body) => fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  try {
    assert.equal((await post("/cast/play", { itemId: "item" })).status, 200);
    assert.equal((await post("/cast/subtitles", { subtitleStreamIndex: 2 })).status, 200);
    assert.deepEqual(calls.at(-1), ["tracks", [2]]);

    status.playerState = "PAUSED";
    assert.equal((await post("/cast/subtitles", { subtitleStreamIndex: 3 })).status, 200);
    assert.equal(calls.at(-2)[1].burnSubtitleStreamIndex, 3);
    assert.deepEqual(calls.at(-1)[1].tracks, []);
    assert.equal(calls.at(-1)[1].autoplay, false);
    assert.equal(calls.at(-1)[1].startSeconds, 80);
    let response = await fetch(`${base}/cast/status`, { headers });
    assert.equal((await response.json()).burnedSubtitleStreamIndex, 3);

    assert.equal((await post("/cast/subtitles", { subtitleStreamIndex: 2 })).status, 200);
    assert.equal(calls.at(-2)[1].burnSubtitleStreamIndex, null);
    assert.deepEqual(calls.at(-1)[1].activeTrackIds, [2]);
    response = await fetch(`${base}/cast/status`, { headers });
    assert.equal((await response.json()).burnedSubtitleStreamIndex, null);
    assert.equal((await post("/cast/subtitles", { subtitleStreamIndex: null })).status, 200);
    assert.deepEqual(calls.at(-1), ["tracks", []]);
  } finally {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});
