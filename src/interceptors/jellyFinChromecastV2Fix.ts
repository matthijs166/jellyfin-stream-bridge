import type { IncomingMessage, ServerResponse } from "http";
import type { DeviceProfile } from "@jellyfin/sdk/lib/generated-client";
import { BaseInterceptor } from "../lib/interceptor";

const transcode = {
  Container: "ts",
  VideoCodec: "h264",
  AudioCodec: "aac",
} satisfies NonNullable<DeviceProfile["TranscodingProfiles"]>[number];

const defaultAudioBitrate = 384_000;

const playlistPath = /(?:^|\/)Videos\/[^/]+\/(master|main|live)\.m3u8$/i;

export interface ChromecastV2Options {
  maxAudioChannels?: number;
  maxStreamingBitrate?: number;
}

export class JellyFinChromecastV2Fix extends BaseInterceptor {
  private readonly maxAudioChannels: number;
  private readonly maxStreamingBitrate: number;

  constructor(clientIp: string, options: ChromecastV2Options = {}) {
    super();
    this.clientIps = [clientIp];
    this.methods = ["GET", "HEAD"];
    this.maxAudioChannels = options.maxAudioChannels ?? 2;
    this.maxStreamingBitrate = options.maxStreamingBitrate ?? 12_000_000;

    if (!Number.isInteger(this.maxAudioChannels) || this.maxAudioChannels < 1 || this.maxAudioChannels > 8) {
      throw new RangeError("maxAudioChannels must be an integer between 1 and 8");
    }
    if (!Number.isInteger(this.maxStreamingBitrate) || this.maxStreamingBitrate <= defaultAudioBitrate || this.maxStreamingBitrate > 2_147_483_647) {
      throw new RangeError("maxStreamingBitrate must be an integer greater than 384000 and at most 2147483647");
    }
  }

  intercept(req: IncomingMessage, _res: ServerResponse): void {
    if (!req.url?.startsWith("/") || req.url.startsWith("//")) return;
    const url = new URL(req.url, "http://proxy.invalid");
    if (!playlistPath.test(url.pathname)) return;
    rewritePlaylist(url, this.maxAudioChannels, this.maxStreamingBitrate);

    console.log({
      title: 'Logpoint 01',
      reqUrl: req.url,
      newUrl: url.toString()
    });

    req.url = `${url.pathname}${url.search}`;
  }
}


function values(params: URLSearchParams, name: string): string[] {
  return [...params].filter(([key]) => key.toLowerCase() === name.toLowerCase()).map(([, value]) => value);
}

function setParam(params: URLSearchParams, name: string, value: string): void {
  const keys = [...params.keys()].filter(key => key.toLowerCase() === name.toLowerCase());
  if (keys.length === 1 && values(params, name)[0] === value) return;
  for (const key of keys) params.delete(key);
  params.append(name, value);
}

function cappedValue(current: string[], limit: number): string {
  const numbers = current.map(value => {
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number) || number <= 0) {
      throw new Error("Invalid Jellyfin streaming limit");
    }
    return number;
  });
  return String(Math.min(limit, ...numbers));
}

function rewritePlaylist(url: URL, maxAudioChannels: number, maxStreamingBitrate: number): void {
  const params = url.searchParams;
  const packedValues = values(params, "Params");
  if (packedValues.length > 1) throw new Error("Ambiguous Jellyfin packed streaming parameters");

  const packed = packedValues[0]?.split(";");
  const limit = (name: string, maximum: number, packedIndex?: number) => {
    const existing = values(params, name);
    if (packed && packedIndex !== undefined && packed[packedIndex]) existing.push(packed[packedIndex]);
    const value = cappedValue(existing, maximum);
    setParam(params, name, value);
    if (packed && packedIndex !== undefined && packed[packedIndex]) packed[packedIndex] = value;
  };
  const limitLevel = (name: string, packedIndex?: number) => {
    const existing = values(params, name);
    if (packed && packedIndex !== undefined && packed[packedIndex]) existing.push(packed[packedIndex]);
    const normalized = existing.map(value => {
      const number = Number(value);
      return value.includes(".") && Number.isFinite(number) ? String(number * 10) : value;
    });
    const value = cappedValue(normalized, 41);
    setParam(params, name, value);
    if (packed && packedIndex !== undefined && packed[packedIndex]) packed[packedIndex] = value;
  };

  setParam(params, "VideoCodec", transcode.VideoCodec);
  setParam(params, "AudioCodec", transcode.AudioCodec);
  setParam(params, "AllowVideoStreamCopy", "false");
  setParam(params, "SegmentContainer", transcode.Container);
  setParam(params, "Static", "false");
  setParam(params, "Profile", "high");
  limitLevel("Level", 15);
  limitLevel("h264-level");
  limit("h264-videobitdepth", 8);
  const requestedAudio = values(params, "AudioBitrate");
  if (packed?.[9]) requestedAudio.push(packed[9]);
  const audioBitrate = Number(cappedValue(requestedAudio, maxStreamingBitrate));
  const audioBudget = requestedAudio.length ? audioBitrate : defaultAudioBitrate;
  if (!Number.isInteger(audioBudget)) throw new Error("AudioBitrate must be an integer");
  if (audioBudget >= maxStreamingBitrate) {
    throw new Error("AudioBitrate must be less than maxStreamingBitrate");
  }
  setParam(params, "AudioBitrate", String(audioBudget));
  if (packed?.[9]) packed[9] = String(audioBudget);
  limit("VideoBitrate", maxStreamingBitrate - audioBudget, 8);
  limit("MaxWidth", 1920, 12);
  limit("MaxHeight", 1080, 13);
  if (values(params, "Width").length) limit("Width", 1920);
  if (values(params, "Height").length) limit("Height", 1080);
  const width = Math.min(...values(params, "MaxWidth").concat(values(params, "Width")).map(Number));
  const height = Math.min(...values(params, "MaxHeight").concat(values(params, "Height")).map(Number));
  limit("MaxFramerate", width <= 1280 && height <= 720 ? 60 : 30, 11);
  if (values(params, "Framerate").length) limit("Framerate", Number(values(params, "MaxFramerate")[0]));
  limit("MaxVideoBitDepth", 8, 17);
  limit("MaxAudioChannels", maxAudioChannels, 10);
  if (values(params, "AudioChannels").length) limit("AudioChannels", maxAudioChannels);
  limit("TranscodingMaxAudioChannels", maxAudioChannels);
  if (values(params, "aac-audiochannels").length) {
    limit("aac-audiochannels", Number(values(params, "MaxAudioChannels")[0]));
  }

  // Jellyfin parses nonempty packed values after the ordinary query parameters.
  if (packed) {
    if (packed[3]) packed[3] = "false";
    if (packed[4]) packed[4] = transcode.VideoCodec;
    if (packed[5]) packed[5] = transcode.AudioCodec;
    if (packed[18]) packed[18] = "high";
    for (const [name, index] of [
      ["DeviceId", 1],
      ["MediaSourceId", 2],
      ["AudioStreamIndex", 6],
      ["SubtitleStreamIndex", 7],
      ["StartTimeTicks", 14],
      ["PlaySessionId", 20],
    ] as const) {
      const selected = values(params, name);
      if (new Set(selected).size > 1) throw new Error(`Ambiguous Jellyfin ${name}`);
      if (packed[index] && selected[0] !== undefined) packed[index] = selected[0];
    }
    setParam(params, "Params", packed.join(";"));
  }
}