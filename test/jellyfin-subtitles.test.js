const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

let playbackRequest;
let stopRequest;
let transcodingUrl = "/Videos/item/master.m3u8?SubtitleMethod=Encode&SubtitleStreamIndex=3&Params=%3B%3B%3B%3B%3B%3B%3B3";
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "../config.json") return { jellyfin: { url: "http://jellyfin", apiToken: "test-token" } };
  if (request === "@jellyfin/sdk") return { Jellyfin: class { createApi() { return {}; } } };
  if (request === "@jellyfin/sdk/lib/utils/api/media-info-api") {
    return { getMediaInfoApi: () => ({
      getPostedPlaybackInfo: async request => {
        playbackRequest = request;
        return { data: { PlaySessionId: "session-1", MediaSources: [
          { Id: "other", Container: "mkv" },
          { Id: "source", Container: "mkv", TranscodingUrl: transcodingUrl }
        ] } };
      }
    }) };
  }
  if (request === "@jellyfin/sdk/lib/utils/api/session-api") {
    return { getSessionApi: () => ({
      reportPlaybackStopped: async (request, options) => { stopRequest = { request, options }; }
    }) };
  }
  return load.call(this, request, parent, isMain);
};
let resolvePlaybackUrl, stopTranscoding;
try {
  ({ resolvePlaybackUrl, stopTranscoding } = require("../src/jellyfin"));
} finally {
  Module._load = load;
}

test("disables burned subtitles for a normal HLS stream", async () => {
  const result = await resolvePlaybackUrl("item", { mediaSourceId: "source" });
  const params = new URL(result.streamUrl).searchParams;
  assert.equal(playbackRequest.playbackInfoDto.MediaSourceId, "source");
  assert.equal(playbackRequest.playbackInfoDto.SubtitleStreamIndex, -1);
  assert.equal(params.get("SubtitleStreamIndex"), "-1");
  assert.equal(params.get("PlaySessionId"), "session-1");
  assert.equal(params.get("Params").split(";")[7], "-1");
});

test("stops only a named Jellyfin play session without recording watch progress", async () => {
  await stopTranscoding("session-1");
  assert.deepEqual(stopRequest, {
    request: { playbackStopInfo: { PlaySessionId: "session-1", Failed: true } },
    options: { timeout: 15000 }
  });
  await assert.rejects(stopTranscoding(""), /session ID/);
});

test("requests only the selected burned-in track and rejects non-encoding streams", async () => {
  const result = await resolvePlaybackUrl("item", { mediaSourceId: "source", burnSubtitleStreamIndex: 4 });
  const params = new URL(result.streamUrl).searchParams;
  assert.equal(playbackRequest.playbackInfoDto.SubtitleStreamIndex, 4);
  assert.equal(playbackRequest.playbackInfoDto.EnableDirectStream, false);
  assert.equal(playbackRequest.playbackInfoDto.AlwaysBurnInSubtitleWhenTranscoding, true);
  assert.equal(params.get("SubtitleStreamIndex"), "4");
  assert.equal(params.get("Params").split(";")[7], "4");

  transcodingUrl = "/Videos/item/master.m3u8?SubtitleMethod=External";
  await assert.rejects(resolvePlaybackUrl("item", { mediaSourceId: "source", burnSubtitleStreamIndex: 4 }), /did not provide/);
});
