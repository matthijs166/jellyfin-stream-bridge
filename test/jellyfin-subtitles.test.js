const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

let playbackRequest;
let transcodingUrl = "/Videos/item/master.m3u8?SubtitleMethod=Encode&SubtitleStreamIndex=3&Params=%3B%3B%3B%3B%3B%3B%3B3";
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "../config.json") return { jellyfin: { url: "http://jellyfin", apiToken: "test-token" } };
  if (request === "@jellyfin/sdk") return { Jellyfin: class { createApi() { return {}; } } };
  if (request === "@jellyfin/sdk/lib/utils/api/media-info-api") {
    return { getMediaInfoApi: () => ({
      getPostedPlaybackInfo: async request => {
        playbackRequest = request;
        return { data: { MediaSources: [
          { Id: "other", Container: "mkv" },
          { Id: "source", Container: "mkv", TranscodingUrl: transcodingUrl }
        ] } };
      }
    }) };
  }
  return load.call(this, request, parent, isMain);
};
let resolvePlaybackUrl;
try {
  ({ resolvePlaybackUrl } = require("../src/jellyfin"));
} finally {
  Module._load = load;
}

test("disables burned subtitles for a normal HLS stream", async () => {
  const result = await resolvePlaybackUrl("item", { mediaSourceId: "source" });
  const params = new URL(result.streamUrl).searchParams;
  assert.equal(playbackRequest.playbackInfoDto.MediaSourceId, "source");
  assert.equal(playbackRequest.playbackInfoDto.SubtitleStreamIndex, -1);
  assert.equal(params.get("SubtitleStreamIndex"), "-1");
  assert.equal(params.get("Params").split(";")[7], "-1");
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
