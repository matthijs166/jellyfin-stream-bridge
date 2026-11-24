const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const Module = require("node:module");

test("Jellyfin SDK sends user-authenticated playback reports separately from transcode cleanup", async () => {
  const requests = [];
  let userStatus = 200;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      requests.push({ path: req.url, authorization: req.headers.authorization, body: body && JSON.parse(body) });
      if (req.url === "/Users/Me") {
        if (userStatus !== 200) {
          res.writeHead(userStatus);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ Id: "12345678901234567890123456789012" }));
      } else {
        res.writeHead(204);
        res.end();
      }
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "../config.json") return {
      jellyfin: { url: `http://127.0.0.1:${server.address().port}`, apiToken: "user-token" }
    };
    return load.call(this, request, parent, isMain);
  };
  let jellyfin;
  try {
    jellyfin = require("../src/jellyfin");
  } finally {
    Module._load = load;
  }
  try {
    await jellyfin.validatePlaybackUser();
    const info = { ItemId: "item", PlaySessionId: "play", PositionTicks: 150000000 };
    await jellyfin.reportPlaybackStart(info);
    await jellyfin.reportPlaybackProgress(info);
    await jellyfin.reportPlaybackStopped(info);
    await jellyfin.stopTranscoding("old");
    assert.deepEqual(requests.map(r => r.path), [
      "/Users/Me", "/Sessions/Playing", "/Sessions/Playing/Progress",
      "/Sessions/Playing/Stopped", "/Sessions/Playing/Stopped"
    ]);
    assert.deepEqual(requests[1].body, info);
    assert.deepEqual(requests[2].body, info);
    assert.deepEqual(requests[3].body, info);
    assert.deepEqual(requests[4].body, { PlaySessionId: "old", Failed: true });
    assert.match(requests[1].authorization, /Client="JellyfinCastController"/);
    assert.match(requests[4].authorization, /Client="JellyfinCastControllerCleanup"/);
    assert.match(requests[4].authorization, /DeviceId="jellyfin-cast-controller-1"/);
    assert.match(requests[1].authorization, /Token="user-token"/);
    userStatus = 400;
    await assert.rejects(jellyfin.validatePlaybackUser(), /HTTP 400.*user access token.*server API key/);
    userStatus = 500;
    await assert.rejects(jellyfin.validatePlaybackUser(), /Could not verify.*status code 500/);
  } finally {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});
