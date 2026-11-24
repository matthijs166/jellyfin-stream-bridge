const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

test("web remote selects a device and resolves an item before casting", async () => {
  const calls = [];
  const config = { controller: { key: "test-key", port: 8097 } };
  const jellyfin = {
    validatePlaybackUser: async () => {},
    reportPlaybackStart: async () => {},
    reportPlaybackProgress: async () => {},
    reportPlaybackStopped: async () => {},
    getLibraryItems: async options => {
      calls.push(["library", options]);
      return [{ id: "item-1", name: "Film" }];
    },
    resolvePlaybackUrl: async id => {
      calls.push(["resolve", id]);
      return { streamUrl: "http://jellyfin/stream", mimeType: "video/mp4", mediaSourceId: "source-1" };
    },
    getItemDetails: async () => ({ name: "Film", imageUrl: "http://jellyfin/image", subtitleStreams: [] })
  };
  const chromecast = {
    onStatus: () => {},
    getStatus: async () => ({ device: "Default Chromecast" }),
    selectDevice: device => calls.push(["select", device]),
    playUrl: async (...args) => {
      calls.push(["play", ...args]);
      return { playerState: "PLAYING" };
    }
  };
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "../config.json") return config;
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
  try {
    assert.equal((await fetch(`${base}/api/library`)).status, 401);
    const libraryResponse = await fetch(`${base}/api/library?parentId=series&search=%20pilot%20`, { headers });
    assert.deepEqual(await libraryResponse.json(), [{ id: "item-1", name: "Film" }]);
    assert.equal((await fetch(`${base}/api/library?parentId=a&parentId=b`, { headers })).status, 400);
    const configResponse = await fetch(`${base}/api/config`, { headers });
    assert.deepEqual(await configResponse.json(), { chromecastName: "Default Chromecast" });
    const device = { name: "Living room", host: "192.0.2.1" };
    assert.equal((await fetch(`${base}/cast/select`, {
      method: "POST", headers, body: JSON.stringify(device)
    })).status, 200);
    const response = await fetch(`${base}/cast/play`, {
      method: "POST", headers, body: JSON.stringify({ itemId: "item-1" })
    });

    assert.deepEqual(await response.json(), { ok: true, status: { playerState: "PLAYING" } });
    assert.deepEqual(calls, [
      ["library", { parentId: "series", searchTerm: "pilot" }],
      ["select", device],
      ["resolve", "item-1"],
      ["play", "http://jellyfin/stream", "video/mp4",
        { title: "Film", imageUrl: "http://jellyfin/image" },
        { tracks: [], activeTrackIds: [], startSeconds: undefined }]
    ]);
    assert.equal((await fetch(`${base}/cast/play`, {
      method: "POST", headers, body: "{}"
    })).status, 400);
    assert.equal((await fetch(`${base}/cast/subtitles`, {
      method: "POST", headers, body: JSON.stringify({ subtitleStreamIndex: "2" })
    })).status, 400);
  } finally {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});

test("a Chromecast connection error rejects playback", async () => {
  const { EventEmitter } = require("node:events");
  class FailingClient extends EventEmitter {
    connect() {
      setImmediate(() => this.emit("error", new Error("connection failed")));
    }
  }
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "../config.json") return { chromecast: { name: "Default" } };
    if (request === "castv2-client") return { Client: FailingClient, DefaultMediaReceiver: class {} };
    return load.call(this, request, parent, isMain);
  };
  let chromecast;
  try {
    chromecast = require("../src/chromecast");
  } finally {
    Module._load = load;
  }
  chromecast.selectDevice({ name: "Living room", host: "192.0.2.1" });
  await assert.rejects(chromecast.playUrl("http://jellyfin/stream", "video/mp4", {}), /connection failed/);
});
