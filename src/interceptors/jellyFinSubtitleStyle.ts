import { Client } from "castv2";
import type { Channel } from "castv2";
import type { IncomingMessage, ServerResponse } from "http";
import { randomUUID } from "crypto";
import { BaseInterceptor } from "../lib/interceptor";

const subtitlePath = /(?:^|\/)Videos\/([^/]+)\/([^/]+)\/Subtitles\/(\d+)\/(?:\d+\/)?Stream\.vtt$/i;
const textTrackStyle = {
  backgroundColor: "#00000000",
  edgeType: "OUTLINE",
  edgeColor: "#000000FF",
};
const connectionNamespace = "urn:x-cast:com.google.cast.tp.connection";
const heartbeatNamespace = "urn:x-cast:com.google.cast.tp.heartbeat";
const receiverNamespace = "urn:x-cast:com.google.cast.receiver";
const mediaNamespace = "urn:x-cast:com.google.cast.media";

export class JellyFinChromecastSubtitleStyle extends BaseInterceptor {
  private readonly pending = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly clientIp: string,
    private readonly applyStyle = styleCurrentSubtitle,
  ) {
    super();
    this.clientIps = [clientIp];
    this.methods = ["GET"];
    this.paths = [/(?:^|\/)Videos\/[^/]+\/[^/]+\/Subtitles\/\d+\/(?:\d+\/)?Stream\.vtt(?:\?|$)/i];
  }

  intercept(req: IncomingMessage, res: ServerResponse): void {
    const key = req.url && subtitleKey(req.url);
    if (!key) return;
    res.once("finish", () => {
      if (res.statusCode < 200 || res.statusCode >= 300) return;
      this.pending.add(key);
      if (this.timer) return;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        const keys = [...this.pending];
        this.pending.clear();
        void this.applyStyle(this.clientIp, keys)
          .catch(error => console.error("Could not style Chromecast subtitles:", error));
      }, 1000);
      this.timer.unref();
    });
  }
}

function subtitleKey(url: string): string | undefined {
  try {
    const match = new URL(url, "http://proxy.invalid").pathname.match(subtitlePath);
    return match ? `${match[1]?.toLowerCase()}/${match[2]?.toLowerCase()}/${match[3]}` : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function styleCurrentSubtitle(
  host: string,
  keys: readonly string[],
  createClient: () => Client = () => new Client(),
): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = createClient();
    const channels: Channel[] = [];
    let finished = false;
    let shouldClose = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    const timer = setTimeout(() => finish(new Error("Chromecast subtitle styling timed out")), 5000);
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(heartbeatTimer);
      for (const channel of channels) channel.close();
      if (shouldClose) {
        try {
          client.close();
        } catch (closeError) {
          error = new AggregateError(error ? [error, closeError] : [closeError], "Could not close Chromecast connection");
        }
      }
      if (error) reject(error);
      else resolve();
    };
    const guarded = (action: () => void) => {
      if (finished) return;
      try {
        action();
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    };
    client.on("error", (error: Error) => finish(error));
    client.on("close", () => {
      shouldClose = false;
      if (!finished) finish(new Error("Chromecast connection closed before subtitle styling completed"));
    });
    guarded(() => {
      shouldClose = true;
      client.connect(host, () => guarded(() => {
        const channel = (source: string, destination: string, namespace: string) => {
          const created = client.createChannel(source, destination, namespace, "JSON");
          channels.push(created);
          return created;
        };
        const platformConnection = channel("sender-0", "receiver-0", connectionNamespace);
        const heartbeat = channel("sender-0", "receiver-0", heartbeatNamespace);
        const receiver = channel("sender-0", "receiver-0", receiverNamespace);
        const onDisconnect = (data: unknown) => {
          if (isRecord(data) && data.type === "CLOSE") {
            finish(new Error("Chromecast virtual connection closed before subtitle styling completed"));
          }
        };
        platformConnection.on("message", onDisconnect);
        heartbeat.on("message", data => guarded(() => {
          if (data.type === "PING") heartbeat.send({ type: "PONG" });
        }));
        platformConnection.send({ type: "CONNECT" });
        heartbeatTimer = setInterval(() => guarded(() => heartbeat.send({ type: "PING" })), 5000);
        let receiverHandled = false;
        receiver.on("message", data => guarded(() => {
          if (data.requestId !== 1 || receiverHandled) return;
          receiverHandled = true;
          if (data.type !== "RECEIVER_STATUS" || !("status" in data) || !isRecord(data.status)) {
            return finish(new Error(`Chromecast receiver status request failed: ${data.type}`));
          }
          const applications = data.status.applications;
          if (!Array.isArray(applications) || applications.length !== 1 ||
              !isRecord(applications[0]) || typeof applications[0].transportId !== "string") {
            return finish(new Error("No unambiguous active Chromecast application"));
          }
          const source = `client-${randomUUID()}`;
          const destination = applications[0].transportId;
          const appConnection = channel(source, destination, connectionNamespace);
          const media = channel(source, destination, mediaNamespace);
          appConnection.on("message", onDisconnect);
          appConnection.send({ type: "CONNECT" });
          let sessionId: number | undefined;
          media.on("message", response => guarded(() => {
            if (response.requestId !== 2 && response.requestId !== 3) return;
            if (response.type !== "MEDIA_STATUS" || !("status" in response) ||
                !Array.isArray(response.status) || !isRecord(response.status[0])) {
              return finish(new Error(`Chromecast media request failed: ${response.type}`));
            }
            const status = response.status[0];
            if (response.requestId === 3) {
              if (sessionId === undefined || status.mediaSessionId !== sessionId) {
                return finish(new Error("Chromecast did not confirm the subtitle style update"));
              }
              return finish();
            }
            if (sessionId !== undefined) return;
            const tracks = isRecord(status.media) ? status.media.tracks : undefined;
            const matchedTrack = Array.isArray(tracks) && tracks.some((track: unknown) =>
              isRecord(track) && track.type === "TEXT" && typeof track.trackContentId === "string" &&
              keys.includes(subtitleKey(track.trackContentId) ?? ""),
            );
            if (status.playerState === "IDLE" || typeof status.mediaSessionId !== "number" || !matchedTrack) {
              return finish(new Error("Current Chromecast session does not match the fetched subtitles"));
            }
            sessionId = status.mediaSessionId;
            media.send({ type: "EDIT_TRACKS_INFO", requestId: 3, mediaSessionId: sessionId, textTrackStyle });
          }));
          media.send({ type: "GET_STATUS", requestId: 2 });
        }));
        receiver.send({ type: "GET_STATUS", requestId: 1 });
      }));
    });
  });
}
