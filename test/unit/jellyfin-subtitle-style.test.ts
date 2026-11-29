import { describe, expect, it } from "bun:test";
import { Client } from "castv2";
import type { Channel, Message } from "castv2";
import { EventEmitter } from "events";
import { IncomingMessage, ServerResponse } from "http";
import { Socket } from "net";
import { JellyFinChromecastSubtitleStyle, styleCurrentSubtitle } from "../../src/interceptors/jellyFinSubtitleStyle";

const path = "/Videos/item/source/Subtitles/3/0/Stream.vtt?api_key=secret";
const key = "item/source/3";

interface CastMediaResponse {
  type: string;
  status?: Array<{
    mediaSessionId: number;
    playerState: string;
    activeTrackIds: number[];
    media: { tracks: Array<{ type: string; trackId: number; trackContentId: string }> };
  }>;
}

function fakeClient(status: CastMediaResponse, edit: CastMediaResponse = status) {
  const client = new Client();
  const messages: object[] = [];
  const connections: string[] = [];
  let closed = false;
  client.connect = (_host, callback) => callback();
  client.createChannel = (_source, destination, namespace) => {
    class FakeChannel extends EventEmitter implements Channel {
      send(data: string | Buffer): void;
      send<T extends Message>(data: T): void;
      send(data: string | Buffer | Message): void {
        if (typeof data !== "object" || Buffer.isBuffer(data)) return;
        if (namespace.endsWith(".connection") && data.type === "CONNECT") connections.push(destination);
        if (namespace.endsWith(".receiver") && data.type === "GET_STATUS") {
          queueMicrotask(() => this.emit("message", {
            type: "RECEIVER_STATUS", requestId: 1, status: { applications: [{ transportId: "transport" }] },
          }, false));
        }
        if (namespace.endsWith(".media")) {
          messages.push(data);
          const response = data.type === "GET_STATUS" ? status : edit;
          const requestId = data.type === "GET_STATUS" ? 2 : 3;
          queueMicrotask(() => {
            this.emit("message", { ...response, requestId: 999 }, false);
            this.emit("message", { ...response, requestId }, false);
          });
        }
      }
      close(): void { this.emit("close"); }
    }
    return new FakeChannel();
  };
  client.close = () => { closed = true; };
  return { client, messages, connections, isClosed: () => closed };
}

function mediaStatus(trackUrl = `http://jellyfin.test${path}`, activeTrackIds = [3]): CastMediaResponse {
  return {
    type: "MEDIA_STATUS",
    status: [{
      mediaSessionId: 7,
      playerState: "PLAYING",
      activeTrackIds,
      media: { tracks: [{ type: "TEXT", trackId: 3, trackContentId: trackUrl }] },
    }],
  };
}

describe("Chromecast subtitle styling", () => {
  it("joins the current session and changes only the subtitle style", async () => {
    const fake = fakeClient(mediaStatus());
    await styleCurrentSubtitle("192.0.2.1", [key], () => fake.client);
    expect(fake.connections).toEqual(["receiver-0", "transport"]);
    expect(fake.messages).toEqual([
      { type: "GET_STATUS", requestId: 2 },
      {
        type: "EDIT_TRACKS_INFO",
        requestId: 3,
        mediaSessionId: 7,
        textTrackStyle: { backgroundColor: "#00000000", edgeType: "OUTLINE", edgeColor: "#000000FF" },
      },
    ]);
    expect(fake.isClosed()).toBe(true);
  });

  it("styles the session when a prefetched track is inactive without enabling it", async () => {
    const fake = fakeClient(mediaStatus(undefined, []));
    await styleCurrentSubtitle("192.0.2.1", ["item/source/1", key], () => fake.client);
    expect(fake.messages[1]).toEqual({
      type: "EDIT_TRACKS_INFO",
      requestId: 3,
      mediaSessionId: 7,
      textTrackStyle: { backgroundColor: "#00000000", edgeType: "OUTLINE", edgeColor: "#000000FF" },
    });
  });

  it("does not style another session and reports receiver errors", async () => {
    const other = fakeClient(mediaStatus("http://jellyfin.test/Videos/other/source/Subtitles/3/Stream.vtt"));
    await expect(styleCurrentSubtitle("192.0.2.1", [key], () => other.client)).rejects.toThrow("does not match");
    expect(other.messages).toEqual([{ type: "GET_STATUS", requestId: 2 }]);
    expect(other.isClosed()).toBe(true);
    const fake = fakeClient(mediaStatus(), { type: "ERROR" });
    await expect(styleCurrentSubtitle("192.0.2.1", [key], () => fake.client)).rejects.toThrow("media request failed");
  });

  it("reports a dropped connection without closing an already closed socket", async () => {
    const fake = fakeClient(mediaStatus());
    fake.client.connect = () => { fake.client.emit("close"); };
    await expect(styleCurrentSubtitle("192.0.2.1", [key], () => fake.client)).rejects.toThrow("connection closed");
    expect(fake.isClosed()).toBe(false);
  });

  it("only schedules successful matching GETs and coalesces repeated requests", async () => {
    const calls: string[][] = [];
    const interceptor = new JellyFinChromecastSubtitleStyle("192.0.2.1", async (_host, subtitles) => { calls.push([...subtitles]); });
    const context = { ip: "192.0.2.1", userAgent: "", method: "GET", host: "jellyfin.test", path };
    expect(interceptor.matches(context)).toBe(true);
    expect(interceptor.matches({ ...context, method: "HEAD" })).toBe(false);
    expect(interceptor.matches({ ...context, ip: "192.0.2.2" })).toBe(false);
    expect(interceptor.matches({ ...context, path: "/Videos/item/source/Subtitles/3/Stream.srt" })).toBe(false);
    const request = new IncomingMessage(new Socket());
    request.url = path;
    for (const statusCode of [404, 200, 200]) {
      const response = new ServerResponse(request);
      response.statusCode = statusCode;
      interceptor.intercept(request, response);
      response.emit("finish");
    }
    request.url = "/Videos/item/source/Subtitles/5/0/Stream.vtt";
    const otherResponse = new ServerResponse(request);
    interceptor.intercept(request, otherResponse);
    otherResponse.emit("finish");
    expect(calls).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(calls).toEqual([[key, "item/source/5"]]);
  });
});
