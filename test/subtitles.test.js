const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const calls = [];
let status = { connected: true, mediaSessionId: 1, playerState: "PLAYING", currentTime: 125 };
const jellyfin = {
  validatePlaybackUser: async () => {},
  reportPlaybackStart: async () => {},
  reportPlaybackProgress: async () => {},
  reportPlaybackStopped: async () => {},
  getItemDetails: async (itemId, mediaSourceId) => ({
    name: "Film",
    imageUrl: "http://jellyfin/image",
    mediaSourceId: mediaSourceId || "source-1",
    subtitleStreams: [
      { index: 2, title: "Text", language: "eng", isTextSubtitle: true },
      { index: 3, title: "PGS", language: "eng", isTextSubtitle: false },
      { index: 4, title: "PGS French", language: "fra", isTextSubtitle: false }
    ]
  }),
  resolvePlaybackUrl: async (itemId, options) => {
    calls.push(["resolve", itemId, options]);
    return { streamUrl: "http://jellyfin/stream", mimeType: "application/x-mpegURL", mediaSourceId: options.mediaSourceId };
  },
  getSubtitleUrl: (itemId, mediaSourceId, index) => `${itemId}/${mediaSourceId}/${index}`,
  toBcp47Language: language => ({ eng: "en", fra: "fr" })[language]
};
const chromecast = {
  onStatus: () => {},
  selectDevice: () => {},
  getStatus: async options => {
    assert.equal(options.requireFresh, true);
    return status;
  },
  setActiveTracks: async ids => {
    calls.push(["tracks", ids]);
    return status;
  },
  playUrl: async (...args) => {
    calls.push(["play", ...args]);
    status = { ...status, mediaSessionId: status.mediaSessionId + 1 };
    return status;
  },
  stop: async () => ({ playerState: "IDLE" })
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "./jellyfin") return jellyfin;
  if (request === "./chromecast") return chromecast;
  return originalLoad.call(this, request, parent, isMain);
};
let playback;
try {
  playback = require("../src/castPlayback");
} finally {
  Module._load = originalLoad;
}

test("switches between text, burned-in PGS and off without mixing tracks", async () => {
  await playback.playItem("item-1", { title: "Film", imageUrl: "image" });
  calls.length = 0;
  await playback.changeSubtitle(2);
  assert.deepEqual(calls, [["tracks", [2]]]);

  status = { ...status, playerState: "PAUSED", currentTime: 125 };
  calls.length = 0;
  await playback.changeSubtitle(3);
  assert.deepEqual(calls[0], ["resolve", "item-1", { mediaSourceId: "source-1", burnSubtitleStreamIndex: 3 }]);
  assert.deepEqual(calls[1][4].tracks, []);
  assert.deepEqual(calls[1][4].activeTrackIds, []);
  assert.equal(calls[1][4].startSeconds, 125);
  assert.equal(calls[1][4].autoplay, false);
  assert.equal(playback.getBurnedSubtitleIndex(status), 3);

  calls.length = 0;
  await playback.changeSubtitle(4);
  assert.equal(calls[0][2].burnSubtitleStreamIndex, 4);
  assert.deepEqual(calls[1][4].tracks, []);
  assert.equal(playback.getBurnedSubtitleIndex(status), 4);

  calls.length = 0;
  await playback.changeSubtitle(2);
  assert.equal(calls[0][2].burnSubtitleStreamIndex, null);
  assert.deepEqual(calls[1][4].tracks.map(track => track.trackId), [2]);
  assert.deepEqual(calls[1][4].activeTrackIds, [2]);
  assert.equal(playback.getBurnedSubtitleIndex(status), null);

  await playback.changeSubtitle(3);
  calls.length = 0;
  await playback.changeSubtitle(null);
  assert.equal(calls[0][2].burnSubtitleStreamIndex, null);
  assert.deepEqual(calls[1][4].activeTrackIds, []);
  assert.equal(playback.getBurnedSubtitleIndex(status), null);
  calls.length = 0;
  await playback.changeSubtitle(null);
  assert.deepEqual(calls, [["tracks", []]]);
});

test("rejects missing tracks, stale sessions and unavailable positions", async () => {
  await assert.rejects(playback.changeSubtitle(99), /unavailable/);
  const saved = status;
  status = { ...status, currentTime: null };
  await assert.rejects(playback.changeSubtitle(3), /position is unavailable/);
  status = { ...saved, mediaSessionId: saved.mediaSessionId + 1 };
  await assert.rejects(playback.changeSubtitle(3), /matching playback session/);
  status = saved;
});

test("rejects overlapping playback changes and clears state on stop", async () => {
  const original = chromecast.setActiveTracks;
  let finish;
  chromecast.setActiveTracks = () => new Promise(resolve => { finish = resolve; });
  try {
    const first = playback.changeSubtitle(2);
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(playback.changeSubtitle(3), /already in progress/);
    await assert.rejects(playback.selectDevice({ name: "Cast", host: "127.0.0.1" }), /already in progress/);
    finish(status);
    await first;
  } finally {
    chromecast.setActiveTracks = original;
  }
  await playback.stopPlayback();
  await assert.rejects(playback.changeSubtitle(3), /matching playback session/);
});
