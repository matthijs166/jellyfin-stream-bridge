import { describe, expect, it } from "bun:test";
import { IncomingMessage, ServerResponse } from "http";
import { Socket } from "net";
import { JellyFinChromecastV2Fix } from "../../../src/interceptors/jellyFinChromecastV2Fix";

describe("Chromecast V2 subtitle selection", () => {
  it("preserves subtitle selections and burn-in settings on media playlists", () => {
    const req = new IncomingMessage(new Socket());
    req.url = "/Videos/item/main.m3u8?SubtitleStreamIndex=4&SubtitleMethod=Encode&AlwaysBurnInSubtitleWhenTranscoding=true";
    new JellyFinChromecastV2Fix("192.0.2.1").intercept(req, {} as ServerResponse);
    const query = new URL(req.url!, "http://example.test").searchParams;
    expect(query.get("SubtitleStreamIndex")).toBe("4");
    expect(query.get("SubtitleMethod")).toBe("Encode");
    expect(query.get("AlwaysBurnInSubtitleWhenTranscoding")).toBe("true");
  });
});
