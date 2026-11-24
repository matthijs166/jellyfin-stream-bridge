const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

test("SIGTERM stops the active Cast and Jellyfin sessions before exiting", async () => {
  const script = `
    const Module = require("node:module");
    const original = Module._load;
    let status = { connected: true, mediaSessionId: 1, playerState: "PLAYING", currentTime: 0 };
    const jellyfin = {
      validatePlaybackUser: async () => {},
      reportPlaybackStart: async () => {},
      reportPlaybackProgress: async () => {},
      reportPlaybackStopped: async () => {},
      getItemDetails: async () => ({ name: "Film", mediaSourceId: "source", subtitleStreams: [] }),
      resolvePlaybackUrl: async () => ({ streamUrl: "http://jellyfin/stream", mimeType: "application/x-mpegURL", mediaSourceId: "source", playSessionId: "owned-session", isTranscoding: true }),
      stopTranscoding: async id => console.log("CLEANUP " + id)
    };
    const cast = {
      onStatus: () => {},
      getStatus: async () => status,
      playUrl: async () => status,
      stop: async () => { console.log("CAST STOP"); return status; },
      selectDevice: () => {}
    };
    Module._load = function(request, parent, isMain) {
      if (request === "../config.json") return { controller: { key: "test-key", port: 0 } };
      if (request === "./jellyfin") return jellyfin;
      if (request === "./chromecast") return cast;
      return original.call(this, request, parent, isMain);
    };
    const app = require("./src/server");
    Module._load = original;
    const server = app.startServer();
    server.on("listening", async () => {
      const response = await fetch("http://127.0.0.1:" + server.address().port + "/cast/play", {
        method: "POST",
        headers: { "x-controller-key": "test-key", "Content-Type": "application/json" },
        body: JSON.stringify({ itemId: "item" })
      });
      if (!response.ok) throw new Error("Playback setup failed");
      process.kill(process.pid, "SIGTERM");
    });
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ["-e", script], { timeout: 15000 });
  assert.match(stdout, /CAST STOP/);
  assert.match(stdout, /CLEANUP owned-session/);
  assert.ok(stdout.indexOf("CAST STOP") < stdout.indexOf("CLEANUP owned-session"));
});
