const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

test("loads a subtitle change at the saved position without unpausing", async () => {
  const calls = [];
  const status = { mediaSessionId: 7, playerState: "PAUSED" };
  let mediaController;
  class FakeClient extends EventEmitter {
    connect(host, callback) { callback(); }
    launch(receiver, callback) {
      const player = new EventEmitter();
      player.media = {
        currentSession: { mediaSessionId: 6 },
        sessionRequest: (request, done) => {
          calls.push(request);
          done(null, status);
        }
      };
      mediaController = player.media;
      player.load = (media, options, done) => {
        calls.push({ media, options });
        done(null, status);
      };
      callback(null, player);
    }
  }
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "../config.json") return { chromecast: { name: "Default" } };
    if (request === "castv2-client") return { Client: FakeClient, DefaultMediaReceiver: class {} };
    return load.call(this, request, parent, isMain);
  };
  let cast;
  try {
    cast = require("../src/chromecast");
  } finally {
    Module._load = load;
  }
  cast.selectDevice({ name: "Cast", host: "192.0.2.1" });
  await cast.playUrl("http://jellyfin/stream", "application/x-mpegURL", {}, {
    tracks: [], activeTrackIds: [], startSeconds: 80, autoplay: false
  });
  assert.deepEqual(calls[0].options, { autoplay: false, activeTrackIds: [], currentTime: 80 });
  assert.equal(calls[0].media.tracks, undefined);
  assert.equal(mediaController.currentSession.mediaSessionId, 7);
  await cast.setActiveTracks([]);
  assert.deepEqual(calls[1], { type: "EDIT_TRACKS_INFO", activeTrackIds: [] });
});
