const { Jellyfin } = require("@jellyfin/sdk");
const { getLibraryApi } = require("@jellyfin/sdk/lib/utils/api/library-api");
const { getMediaInfoApi } = require("@jellyfin/sdk/lib/utils/api/media-info-api");
const { getSessionApi } = require("@jellyfin/sdk/lib/utils/api/session-api");
const { getUserApi } = require("@jellyfin/sdk/lib/utils/api/user-api");
const { getImageApi } = require("@jellyfin/sdk/lib/utils/api/image-api");
const config = require("../config.json");

const JELLYFIN_URL = config.jellyfin.url.replace(/\/$/, "");
const API_TOKEN = config.jellyfin.apiToken;
const USER_ID = config.jellyfin.userId || undefined;

if (!API_TOKEN || API_TOKEN === "paste-your-jellyfin-api-token-here" ||
    API_TOKEN === "paste-your-jellyfin-user-access-token-here") {
  throw new Error("config.json is missing a real jellyfin.apiToken");
}

const jellyfin = new Jellyfin({
  clientInfo: { name: "JellyfinCastController", version: "0.1.0" },
  deviceInfo: { name: "CastController", id: "jellyfin-cast-controller-1" }
});
const api = jellyfin.createApi(JELLYFIN_URL, API_TOKEN);
// A cleanup stop must not clear the active playback session, but must retain
// the same device ID so Jellyfin can locate the transcoding job.
const cleanupApi = new Jellyfin({
  clientInfo: { name: "JellyfinCastControllerCleanup", version: "0.1.0" },
  deviceInfo: { name: "CastController", id: "jellyfin-cast-controller-1" }
}).createApi(JELLYFIN_URL, API_TOKEN);

async function validatePlaybackUser() {
  let user;
  try {
    ({ data: user } = await getUserApi(api).getCurrentUser({ timeout: 15000 }));
  } catch (err) {
    if (err.response?.status === 400) {
      throw new Error("Jellyfin could not identify a user for this token (HTTP 400). Use a user access token, not a server API key; see the README.", { cause: err });
    }
    if (err.response?.status === 401 || err.response?.status === 403) {
      throw new Error("Playback reporting requires a valid Jellyfin user access token (not a server API key)", { cause: err });
    }
    throw new Error(`Could not verify the Jellyfin playback user: ${err.message}`, { cause: err });
  }
  if (!user?.Id) throw new Error("Jellyfin did not identify the playback user");
  if (USER_ID && USER_ID.toLowerCase().replace(/-/g, "") !== user.Id.toLowerCase().replace(/-/g, "")) {
    throw new Error("Configured Jellyfin userId does not match the user access token");
  }
}

async function reportPlaybackStart(info) {
  await getSessionApi(api).reportPlaybackStart({ playbackStartInfo: info }, { timeout: 15000 });
}

async function reportPlaybackProgress(info) {
  await getSessionApi(api).reportPlaybackProgress({ playbackProgressInfo: info }, { timeout: 15000 });
}

async function reportPlaybackStopped(info) {
  await getSessionApi(api).reportPlaybackStopped({ playbackStopInfo: info }, { timeout: 15000 });
}

function withApiToken(url) {
  return `${url}${url.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(API_TOKEN)}`;
}

function ticksToSeconds(ticks) {
  return ticks ? ticks / 10000000 : 0;
}

// Jellyfin reports ISO 639-2 (3-letter) language codes, but the Chromecast
// receiver requires a valid BCP-47 tag for a text track's `language` field
// and silently refuses to activate tracks that don't have one.
const ISO_639_2_TO_1 = {
  eng: "en", nld: "nl", dut: "nl", fre: "fr", fra: "fr", ger: "de", deu: "de",
  spa: "es", ita: "it", por: "pt", rus: "ru", jpn: "ja", chi: "zh", zho: "zh",
  kor: "ko", ara: "ar", hin: "hi", swe: "sv", nor: "no", dan: "da", fin: "fi",
  pol: "pl", tur: "tr", gre: "el", ell: "el", heb: "he", ces: "cs", cze: "cs"
};

function toBcp47Language(languageCode) {
  if (!languageCode) return undefined;
  const code = languageCode.toLowerCase();
  if (code.length === 2) return code;
  return ISO_639_2_TO_1[code];
}

// Chapters + subtitle/audio track info for building playback controls.
async function getItemDetails(itemId, mediaSourceId) {
  const { data: item } = await getLibraryApi(api).getItem({ itemId, userId: USER_ID });
  if (!item) throw new Error("Item not found");

  const sources = item.MediaSources || [];
  const source = (mediaSourceId ? sources.find(s => s.Id === mediaSourceId) : sources[0]) || {};
  if (mediaSourceId && !source.Id) throw new Error("The current Jellyfin media source is no longer available");
  const mediaStreams = source.MediaStreams || item.MediaStreams || [];

  const subtitleStreams = mediaStreams
    .filter(s => s.Type === "Subtitle")
    .map(s => ({
      index: s.Index,
      language: s.Language || "und",
      title: s.DisplayTitle || s.Title || s.Language || `Track ${s.Index}`,
      isDefault: !!s.IsDefault,
      isForced: !!s.IsForced,
      isTextSubtitle: s.IsTextSubtitleStream !== false
    }));

  const chapters = (item.Chapters || []).map(c => ({
    name: c.Name || "",
    startSeconds: ticksToSeconds(c.StartPositionTicks)
  }));

  return {
    name: item.Name,
    imageUrl: withApiToken(getImageApi(api).getItemImageUrl(item, "Primary", { maxHeight: 450 })),
    mediaSourceId: source.Id || null,
    runTimeSeconds: ticksToSeconds(item.RunTimeTicks),
    chapters,
    subtitleStreams
  };
}

// Jellyfin converts supported text subtitles to WebVTT at this URL.
function getSubtitleUrl(itemId, mediaSourceId, streamIndex) {
  return withApiToken(`${JELLYFIN_URL}/Videos/${itemId}/${mediaSourceId}/Subtitles/${streamIndex}/Stream.vtt`);
}

async function stopTranscoding(playSessionId) {
  if (typeof playSessionId !== "string" || !playSessionId.trim()) {
    throw new Error("Cannot stop a transcode without its Jellyfin play session ID");
  }
  await getSessionApi(cleanupApi).reportPlaybackStopped({
    playbackStopInfo: { PlaySessionId: playSessionId, Failed: true }
  }, { timeout: 15000 });
}

async function getLibraryItems({ parentId, searchTerm } = {}) {
  const items = [];
  const limit = 500;
  let page;
  let total;
  do {
    const { data } = await getLibraryApi(api).getItems({
      userId: USER_ID,
      parentId: searchTerm ? undefined : parentId,
      recursive: !!searchTerm || !parentId,
      searchTerm: searchTerm || undefined,
      includeItemTypes: searchTerm
        ? ["BoxSet", "Series", "Season", "Movie", "Episode"]
        : parentId
          ? ["BoxSet", "Series", "Season", "Movie", "Episode"]
          : ["BoxSet", "Series", "Movie"],
      fields: ["ProductionYear", "SeriesName"],
      sortBy: parentId && !searchTerm ? ["IndexNumber", "SortName"] : ["SortName"],
      sortOrder: ["Ascending"],
      startIndex: items.length,
      limit
    });
    page = data.Items || [];
    total = data.TotalRecordCount;
    items.push(...page);
    if (!page.length && total != null && items.length < total) {
      throw new Error("Jellyfin returned an incomplete library page");
    }
  } while (total != null ? items.length < total : page.length === limit);
  const imageApi = getImageApi(api);

  return items.map(item => ({
    id: item.Id,
    name: item.Name,
    type: item.Type,
    year: item.ProductionYear || null,
    seriesName: item.SeriesName || null,
    seasonNumber: item.ParentIndexNumber ?? null,
    episodeNumber: item.IndexNumber ?? null,
    imageUrl: withApiToken(imageApi.getItemImageUrl(item, "Primary", { maxHeight: 450 }))
  }));
}

async function resolvePlaybackUrl(itemId, { mediaSourceId, burnSubtitleStreamIndex } = {}) {
  console.log(`Resolving playback URL for item: ${itemId}`);
  // getDeviceProfile() (from deviceProfile.ts/codecSupportHelper.ts) relies on
  // `cast.framework.CastReceiverContext`, which only exists inside a Chromecast
  // receiver app running in a browser. This server runs in Node, so we use a
  // static profile describing what a typical Chromecast can play instead.
  const deviceProfile = {
    Name: "Chromecast",

    // Keep the stream comfortably below Chromecast/network limits.
    MaxStreamingBitrate: 10000000,
    MaxStaticBitrate: 10000000,

    DirectPlayProfiles: [
      // {
      //   Container: "mp4,m4v",
      //   Type: "Video",
      //   VideoCodec: "h264",
      //   AudioCodec: "aac,mp3,ac3,eac3",
      //   // max resolution supported by Chromecast
      //   MaxWidth: 1920,
      //   MaxHeight: 1080,
      //   // max bitrate supported by Chromecast
      //   MaxBitrate: 12000000
      // }
    ],

    CodecProfiles: [
      {
        Type: "Video",
        Codec: "h264",
        Conditions: [
          { Condition: "LessThanEqual", Property: "Width", Value: "1920", IsRequired: true },
          { Condition: "LessThanEqual", Property: "Height", Value: "1080", IsRequired: true },

          // Chromecast can't decode 10-bit H.264 (Hi10P)
          { Condition: "LessThanEqual", Property: "VideoBitDepth", Value: "8", IsRequired: true },

          // High Profile is the max
          { Condition: "EqualsAny", Property: "VideoProfile", Value: "high|main|baseline|constrained baseline", IsRequired: true },

          // Level 4.1 = 1080p30. Sources above this get re-encoded instead of copied.
          { Condition: "LessThanEqual", Property: "VideoLevel", Value: "41", IsRequired: true },

          { Condition: "NotEquals", Property: "IsAnamorphic", Value: "true", IsRequired: false }
        ]
      },
      {
        // Forces a downmix to stereo if the audio would otherwise be copied
        Type: "VideoAudio",
        Conditions: [
          { Condition: "LessThanEqual", Property: "AudioChannels", Value: "2", IsRequired: true }
        ]
      }
    ],

    TranscodingProfiles: [
      {
        Container: "ts",
        Type: "Video",
        VideoCodec: "h264",
        AudioCodec: "aac",
        Protocol: "hls",
        Context: "Streaming",

        // Chromecast 3 supports 5.1, but 2 channels is safer
        // while troubleshooting compatibility.
        MaxAudioChannels: "2",

        // Segments must start on keyframes or the receiver stalls/crashes.
        BreakOnNonKeyFrames: false,
        MinSegments: 2,
        SegmentLength: 6
      },

      // {
      //   Container: "mp4",
      //   Type: "Video",
      //   VideoCodec: "h264",
      //   AudioCodec: "aac",
      //   Protocol: "http",
      //   Context: "Streaming",

      //   MaxAudioChannels: "2",
      //   CopyTimestamps: true,
      // }
    ],

    SubtitleProfiles: [
      {
        Format: "srt",
        Method: "External"
      },
      {
        Format: "srt",
        Method: "Embed"
      },
      {
        Format: "vtt",
        Method: "External"
      },
      {
        Format: "vtt",
        Method: "Embed"
      },
      { Format: "ass", Method: "External" },
      { Format: "ssa", Method: "External" },
      { Format: "pgssub", Method: "Encode" }
    ]
  };


  const burnSubtitle = burnSubtitleStreamIndex != null;
  const subtitleIndex = burnSubtitle ? burnSubtitleStreamIndex : -1;
  const { data } = await getMediaInfoApi(api).getPostedPlaybackInfo({
    itemId,
    userId: USER_ID,
    playbackInfoDto: {
      DeviceProfile: deviceProfile,
      MediaSourceId: mediaSourceId || undefined,
      SubtitleStreamIndex: subtitleIndex,
      ...(burnSubtitle ? {
        EnableDirectPlay: false,
        EnableDirectStream: false,
        AllowVideoStreamCopy: false,
        AlwaysBurnInSubtitleWhenTranscoding: true
      } : {})
    }
  });
  const sources = data.MediaSources || [];
  const source = mediaSourceId ? sources.find(s => s.Id === mediaSourceId) : sources[0];

  // console.log(source)
  if (!source) throw new Error("Jellyfin returned no playable media source for this item");

  // Only plain MP4 is safe to hand to the receiver untouched; other containers
  // (e.g. MKV) must go through the HLS transcode path below.
  const directContainer = (source.Container || "").split(",")[0];
  if (!burnSubtitle && source.SupportsDirectStream && ["mp4", "m4v"].includes(directContainer)) {
    return {
      streamUrl: withApiToken(`${JELLYFIN_URL}/Videos/${itemId}/stream.${directContainer}` +
        `?Static=true&MediaSourceId=${encodeURIComponent(source.Id)}`),
      mimeType: "video/mp4",
      playSessionId: data.PlaySessionId,
      mediaSourceId: source.Id
    };
  }
  if (source.TranscodingUrl) {
    if (typeof data.PlaySessionId !== "string" || !data.PlaySessionId.trim()) {
      throw new Error("Jellyfin did not provide a play session ID for the transcode");
    }
    // Always re-encode the video: copied H.264 can crash the Chromecast receiver.
    const transcodingUrl = new URL(`${JELLYFIN_URL}${source.TranscodingUrl}`);
    transcodingUrl.searchParams.set("PlaySessionId", data.PlaySessionId);
    transcodingUrl.searchParams.set("AllowVideoStreamCopy", "false");
    if (burnSubtitle && transcodingUrl.searchParams.get("SubtitleMethod")?.toLowerCase() !== "encode") {
      throw new Error("Jellyfin did not provide a stream with the selected subtitle burned in");
    }
    transcodingUrl.searchParams.set("SubtitleStreamIndex", String(subtitleIndex));
    const packedParams = transcodingUrl.searchParams.get("Params");
    if (packedParams) {
      const values = packedParams.split(";");
      if (values[7]) {
        values[7] = String(subtitleIndex);
      }
      if (values[20]) values[20] = data.PlaySessionId;
      transcodingUrl.searchParams.set("Params", values.join(";"));
    }
    return {
      streamUrl: withApiToken(transcodingUrl.toString()),
      mimeType: "application/x-mpegURL",
      playSessionId: data.PlaySessionId,
      mediaSourceId: source.Id,
      isTranscoding: true
    };
  }
  throw new Error("Jellyfin could not direct-play or transcode this item for Chromecast");
}

module.exports = {
  getLibraryItems, resolvePlaybackUrl, getItemDetails, getSubtitleUrl, stopTranscoding,
  validatePlaybackUser, reportPlaybackStart, reportPlaybackProgress, reportPlaybackStopped,
  toBcp47Language, JELLYFIN_URL
};