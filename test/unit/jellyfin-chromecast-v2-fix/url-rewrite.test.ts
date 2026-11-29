import { describe, expect, it, mock } from "bun:test";
import { IncomingMessage, ServerResponse } from "http";
import { Socket } from "net";
import { JellyFinChromecastV2Fix } from "../../../src/interceptors/jellyFinChromecastV2Fix";
import { JellyFinChromecastV2NonHls } from "../../../src/interceptors/jellyFinChromecastV2NonHls";

const fix = new JellyFinChromecastV2Fix("192.0.2.1");

function intercept(path: string, method = "GET", interceptor = fix) {
  const req = new IncomingMessage(new Socket());
  req.method = method;
  req.url = path;
  const writeHead = mock((_status: number, _headers: { Location: string; "Cache-Control": string }) => undefined);
  const end = mock(() => undefined);
  const res = { writeHead, end } as unknown as ServerResponse;
  interceptor.intercept(req, res);
  const headers = writeHead.mock.calls[0]?.[1];
  return { req, writeHead, end, location: headers?.Location };
}

describe("Chromecast V2 HLS fix", () => {
  it("rewrites the master in place without redirecting and remains idempotent", () => {
    const first = intercept("/jellyfin/Videos/item/master.m3u8?MediaSourceId=source&AudioStreamIndex=3&PlaySessionId=session&ApiKey=token&VideoCodec=hevc&AudioCodec=ac3");
    expect(first.writeHead).not.toHaveBeenCalled();
    expect(first.end).not.toHaveBeenCalled();
    expect(first.req.url?.startsWith("/jellyfin/Videos/item/master.m3u8?")).toBe(true);
    const url = new URL(first.req.url!, "http://example.test");
    expect(url.searchParams.get("VideoCodec")).toBe("h264");
    expect(url.searchParams.get("AudioCodec")).toBe("aac");
    expect(url.searchParams.get("AllowVideoStreamCopy")).toBe("false");
    expect(url.searchParams.get("MediaSourceId")).toBe("source");
    expect(url.searchParams.get("AudioStreamIndex")).toBe("3");
    expect(url.searchParams.get("PlaySessionId")).toBe("session");
    expect(url.searchParams.get("ApiKey")).toBe("token");
    const second = intercept(first.req.url!);
    expect(second.writeHead).not.toHaveBeenCalled();
    expect(second.req.url).toBe(first.req.url);
  });

  it("also forwards a rewritten HEAD master request without redirecting", () => {
    const result = intercept("/Videos/item/master.m3u8?AudioStreamIndex=3", "HEAD");
    expect(result.writeHead).not.toHaveBeenCalled();
    expect(new URL(result.req.url!, "http://example.test").searchParams.get("VideoCodec")).toBe("h264");
  });

  it("rewrites direct media playlist requests while preserving track and session changes", () => {
    const first = intercept("/Videos/item/main.m3u8?MediaSourceId=one&AudioStreamIndex=1&VideoStreamIndex=2&PlaySessionId=first&VideoBitrate=5000000");
    const second = intercept("/Videos/item/main.m3u8?MediaSourceId=two&AudioStreamIndex=4&VideoStreamIndex=5&PlaySessionId=second&VideoBitrate=20000000");
    const a = new URL(first.req.url!, "http://example.test").searchParams;
    const b = new URL(second.req.url!, "http://example.test").searchParams;
    expect([a.get("MediaSourceId"), a.get("AudioStreamIndex"), a.get("VideoStreamIndex"), a.get("PlaySessionId")]).toEqual(["one", "1", "2", "first"]);
    expect([b.get("MediaSourceId"), b.get("AudioStreamIndex"), b.get("VideoStreamIndex"), b.get("PlaySessionId")]).toEqual(["two", "4", "5", "second"]);
    expect(a.get("VideoBitrate")).toBe("5000000");
    expect(b.get("VideoBitrate")).toBe("11616000");
    expect(first.writeHead).not.toHaveBeenCalled();
  });

  it("retains the observed track and frame rate on lowercase HLS playlist paths", () => {
    const query = "MediaSourceId=source&AudioStreamIndex=3&AudioBitrate=384000&MaxFramerate=23.976025&SegmentContainer=ts&MinSegments=2&PlaySessionId=session&ApiKey=token&hevc-level=150&hevc-videobitdepth=10&hevc-profile=main10";
    for (const playlist of ["master", "main"]) {
      const result = intercept(`/videos/item/${playlist}.m3u8?${query}`);
      const params = new URL(result.req.url!, "http://example.test").searchParams;
      expect([
        params.get("MediaSourceId"), params.get("AudioStreamIndex"), params.get("AudioBitrate"),
        params.get("MaxFramerate"), params.get("PlaySessionId"), params.get("ApiKey"),
      ]).toEqual(["source", "3", "384000", "23.976025", "session", "token"]);
      expect([
        params.get("VideoCodec"), params.get("AudioCodec"), params.get("SegmentContainer"),
        params.get("AllowVideoStreamCopy"),
      ]).toEqual(["h264", "aac", "ts", "false"]);
    }
  });

  it("keeps packed parameters consistent with the rewritten codecs and limits", () => {
    const packed = ["", "device", "source", "true", "hevc", "ac3", "7", "4", "20000000", "", "6", "", "3840", "2160", "", "", "", "10", "", "", "session"];
    const path = `/Videos/item/master.m3u8?Params=${encodeURIComponent(packed.join(";"))}&VIDEOcodec=vp9&videocodec=hevc&maxWidth=1280`;
    const result = intercept(path);
    const query = new URL(result.req.url!, "http://example.test").searchParams;
    const output = query.get("Params")!.split(";");
    expect([output[1], output[2], output[6], output[7], output[20]]).toEqual(["device", "source", "7", "4", "session"]);
    expect([output[3], output[4], output[5], output[8], output[10], output[12], output[13], output[17]]).toEqual(["false", "h264", "aac", "11616000", "2", "1280", "1080", "8"]);
    expect([...query.keys()].filter(key => key.toLowerCase() === "videocodec")).toEqual(["VideoCodec"]);
  });

  it("does not rewrite segments, subtitles, audio, or unrelated requests", () => {
    for (const path of [
      "/Videos/item/hls1/main/0.ts?AudioStreamIndex=1",
      "/videos/item/hls1/main/234.ts?PlaySessionId=session&runtimeTicks=7027020000&actualSegmentLengthTicks=30030000",
      "/Videos/item/source/Subtitles/3/Stream.vtt?ApiKey=token",
      "/Audio/item/master.m3u8?AudioCodec=mp3",
      "/Items/item",
    ]) {
      const result = intercept(path);
      expect(result.req.url).toBe(path);
      expect(result.writeHead).not.toHaveBeenCalled();
    }
  });

  it("rejects ambiguous packed parameters", () => {
    expect(() => intercept("/Videos/item/main.m3u8?Params=a&params=b")).toThrow("Ambiguous Jellyfin packed streaming parameters");
  });

  it("updates stale packed source, audio, subtitle, and session selections", () => {
    const packed = ["", "device", "old-source", "", "", "", "1", "2", "", "", "", "", "", "", "", "", "", "", "", "", "old-session"];
    const path = `/Videos/item/main.m3u8?Params=${encodeURIComponent(packed.join(";"))}&MediaSourceId=new-source&AudioStreamIndex=5&SubtitleStreamIndex=6&VideoStreamIndex=7&PlaySessionId=new-session`;
    const result = intercept(path);
    const query = new URL(result.req.url!, "http://example.test").searchParams;
    const updated = query.get("Params")!.split(";");
    expect([updated[2], updated[6], updated[7], updated[20]]).toEqual(["new-source", "5", "6", "new-session"]);
    expect(query.get("VideoStreamIndex")).toBe("7");
    expect(() => intercept(`${path}&AudioStreamIndex=3`)).toThrow("Ambiguous Jellyfin AudioStreamIndex");
  });

  it("caps explicit dimensions, channels, frame rate and decimal codec levels", () => {
    const result = intercept("/Videos/item/main.m3u8?Width=3840&Height=2160&AudioChannels=6&MaxFramerate=60&Level=5.1&h264-level=5.2");
    const query = new URL(result.req.url!, "http://example.test").searchParams;
    expect(["Width", "Height", "AudioChannels", "MaxFramerate", "Level", "h264-level"].map(name => query.get(name)))
      .toEqual(["1920", "1080", "2", "30", "41", "41"]);
    expect(() => intercept("/Videos/item/main.m3u8?Width=invalid")).toThrow("Invalid Jellyfin streaming limit");
  });

  it("allows up to 60 fps only when both dimensions are limited to 720p", () => {
    for (const dimensions of ["MaxWidth=1280&MaxHeight=720", "Width=1280&Height=720", "MaxWidth=1024&MaxHeight=576"]) {
      const result = intercept(`/Videos/item/main.m3u8?${dimensions}&MaxFramerate=120&Framerate=60`);
      const query = new URL(result.req.url!, "http://example.test").searchParams;
      expect(query.get("MaxFramerate")).toBe("60");
      expect(query.get("Framerate")).toBe("60");
    }
    for (const dimensions of ["MaxWidth=1280", "MaxHeight=720", "MaxWidth=1920&MaxHeight=1080", ""]) {
      const result = intercept(`/Videos/item/main.m3u8?${dimensions}&MaxFramerate=60&Framerate=60`);
      const query = new URL(result.req.url!, "http://example.test").searchParams;
      expect(query.get("MaxFramerate")).toBe("30");
      expect(query.get("Framerate")).toBe("30");
    }
  });

  it("respects packed 720p dimensions and a lower requested frame rate", () => {
    const packed = ["", "", "", "", "", "", "", "", "", "", "", "50", "1280", "720"];
    const result = intercept(`/Videos/item/main.m3u8?Params=${encodeURIComponent(packed.join(";"))}&Framerate=60`);
    const query = new URL(result.req.url!, "http://example.test").searchParams;
    expect(query.get("MaxFramerate")).toBe("50");
    expect(query.get("Framerate")).toBe("50");
    expect(query.get("Params")!.split(";")[11]).toBe("50");
  });

  it("budgets video and audio together, including packed bitrate values", () => {
    const packed = ["", "", "", "", "", "", "", "", "20000000", "384000"];
    const result = intercept(`/Videos/item/main.m3u8?Params=${encodeURIComponent(packed.join(";"))}&AudioBitrate=512000`);
    const query = new URL(result.req.url!, "http://example.test").searchParams;
    const output = query.get("Params")!.split(";");
    expect([query.get("AudioBitrate"), query.get("VideoBitrate"), output[8], output[9]])
      .toEqual(["384000", "11616000", "11616000", "384000"]);
    const noAudio = new URL(intercept("/Videos/item/main.m3u8").req.url!, "http://example.test").searchParams;
    expect([noAudio.get("AudioBitrate"), noAudio.get("VideoBitrate")]).toEqual(["384000", "11616000"]);
    expect(() => intercept("/Videos/item/main.m3u8?AudioBitrate=12000000")).toThrow("AudioBitrate must be less");
  });

  it("applies configurable audio and streaming limits without relaxing stricter requests", () => {
    const custom = new JellyFinChromecastV2Fix("192.0.2.1", { maxAudioChannels: 6, maxStreamingBitrate: 8_000_000 });
    const result = intercept("/Videos/item/main.m3u8?MaxAudioChannels=2&AudioChannels=8&TranscodingMaxAudioChannels=8&aac-audiochannels=8&AudioBitrate=256000", "GET", custom);
    const query = new URL(result.req.url!, "http://example.test").searchParams;
    expect([query.get("MaxAudioChannels"), query.get("AudioChannels"), query.get("TranscodingMaxAudioChannels"), query.get("VideoBitrate")])
      .toEqual(["2", "6", "6", "7744000"]);
    expect(query.get("aac-audiochannels")).toBe("2");
    expect(() => new JellyFinChromecastV2Fix("192.0.2.1", { maxAudioChannels: 0 })).toThrow(RangeError);
    expect(() => new JellyFinChromecastV2Fix("192.0.2.1", { maxStreamingBitrate: 384_000 })).toThrow(RangeError);
  });

  it("matches only the configured device and supported methods", () => {
    const context = { ip: "192.0.2.1", userAgent: "", method: "GET", host: "", path: "/" };
    expect(fix.matches(context)).toBe(true);
    expect(fix.matches({ ...context, ip: "192.0.2.2" })).toBe(false);
    expect(fix.matches({ ...context, method: "POST" })).toBe(false);
    expect(fix.matches({ ...context, method: "HEAD" })).toBe(true);
  });
});

describe("Chromecast V2 non-HLS placeholder", () => {
  it("explicitly rejects video direct streams without blocking subtitles or audio", () => {
    const nonHls = new JellyFinChromecastV2NonHls("192.0.2.1");
    const req = new IncomingMessage(new Socket());
    const res = {} as ServerResponse;
    for (const path of ["/Videos/item/stream.mp4?Static=true", "/jellyfin/Videos/item/stream", "/Videos/item/original"]) {
      req.url = path;
      expect(() => nonHls.intercept(req, res)).toThrow("non-HLS video playback is not implemented");
    }
    for (const path of ["/Audio/item/stream.mp3", "/Videos/item/main.m3u8", "/Videos/item/source/Subtitles/3/Stream.vtt"]) {
      req.url = path;
      expect(() => nonHls.intercept(req, res)).not.toThrow();
    }
  });
});
