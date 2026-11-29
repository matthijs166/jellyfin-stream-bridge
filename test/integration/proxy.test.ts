import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createServer, request as httpRequest, type Server } from "http";
import { createServer as createHttpsServer, request as httpsRequest } from "https";
import { readFileSync } from "fs";
import { createConnection, createServer as createTcpServer } from "net";
import { join } from "path";
import { getCACertificates, setDefaultCACertificates } from "tls";
import type { AddressInfo } from "net";
import { TrafficProxy } from "../../src/lib/main";
import {
  BlockInterceptor,
  ExampleInterceptor,
} from "../../src/interceptors/example";
import { JellyFinChromecastV2Fix } from "../../src/interceptors/jellyFinChromecastV2Fix";
import { JellyFinChromecastV2NonHls } from "../../src/interceptors/jellyFinChromecastV2NonHls";

interface ResponseData {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

async function unusedPort(): Promise<number> {
  const server = createTcpServer();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function request(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  secure = true,
): Promise<ResponseData> {
  return new Promise((resolve, reject) => {
    const onResponse = (res: import("http").IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    };
    const options = {
      hostname: "127.0.0.1",
      port,
      path,
      method: "GET",
      headers,
    };
    const req = secure
      ? httpsRequest(
          { ...options, rejectUnauthorized: false },
          onResponse,
        )
      : httpRequest(options, onResponse);
    req.on("error", reject);
    req.end();
  });
}

function waitForPort(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const connection = createConnection({ host: "127.0.0.1", port });
    connection.once("connect", () => {
      connection.destroy();
      resolve();
    });
    connection.once("error", reject);
  });
}

describe("TrafficProxy integration", () => {
  let proxy: TrafficProxy;
  let httpProxy: TrafficProxy;
  let httpPort: number;
  let httpsPort: number;
  let redirectPort: number;
  let routedBackend: Server;
  let defaultBackend: Server;
  let secureBackend: Server;
  let routedPort: number;
  let defaultPort: number;

  beforeAll(async () => {
    routedBackend = createServer((req, res) => {
      res.end(
        JSON.stringify({
          path: req.url,
          userAgent: req.headers["user-agent"],
          intercepted: req.headers["x-intercepted"],
        }),
      );
    });
    defaultBackend = createServer((req, res) => {
      if (req.url?.startsWith("/Videos/item/master.m3u8")) {
        const upstream = new URL(req.url, "http://backend.test");
        res.end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nmain.m3u8${upstream.search}\n`);
        return;
      }
      res.end(`default:${req.url}`);
    });
    const key = join(import.meta.dir, "../fixtures/local-test-key.pem");
    const cert = join(import.meta.dir, "../fixtures/local-test-cert.pem");
    secureBackend = createHttpsServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      (req, res) => res.end(`secure:${req.url}`),
    );
    routedPort = await listen(routedBackend);
    defaultPort = await listen(defaultBackend);
    const securePort = await listen(secureBackend);
    httpPort = await unusedPort();
    httpsPort = await unusedPort();
    redirectPort = await unusedPort();

    proxy = new TrafficProxy({
      port: httpsPort,
      https: { key, cert, httpPort: redirectPort },
      defaultTarget: { host: "127.0.0.1", port: defaultPort },
    });
    proxy.addRoute({
      host: "example.com",
      path: /^\/internal\/api\//,
      target: { host: "127.0.0.1", port: routedPort },
    });
    proxy.addInterceptor(new ExampleInterceptor());
    proxy.addInterceptor(new BlockInterceptor());
    proxy.start();

    httpProxy = new TrafficProxy({
      port: httpPort,
      defaultTarget: { host: "localhost", port: securePort, protocol: "https" },
    });
    httpProxy.addRoute({
      path: /^\/watch/,
      target: { host: "127.0.0.1", port: defaultPort },
    });
    httpProxy.addRoute({
      path: /^\/Videos\//i,
      target: { host: "127.0.0.1", port: defaultPort, protocol: "http" },
    });
    httpProxy.addRoute({
      path: /^\/secure-route/,
      target: { host: "localhost", port: securePort, protocol: "https" },
    });
    httpProxy.addInterceptor(new BlockInterceptor());
    httpProxy.addInterceptor(new JellyFinChromecastV2Fix("127.0.0.1"));
    httpProxy.addInterceptor(new JellyFinChromecastV2NonHls("127.0.0.1"));
    httpProxy.start();

    await Promise.all([
      waitForPort(httpPort),
      waitForPort(httpsPort),
      waitForPort(redirectPort),
    ]);
  });

  afterAll(async () => {
    await proxy?.stop();
    await httpProxy?.stop();
    await Promise.all(
      [routedBackend, defaultBackend, secureBackend].map(
        (server) =>
          new Promise<void>((resolve, reject) => {
            if (!server?.listening) {
              resolve();
              return;
            }
            server.close((error) =>
              error ? reject(error) : resolve(),
            );
          }),
      ),
    );
  });

  it("proxies HTTP requests without redirecting when HTTPS is not configured", async () => {
    const response = await request(httpPort, "/watch?id=123", {}, false);

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe("default:/watch?id=123");
  });

  it("redirects HTTP to the HTTPS listener, preserving the host, path, and query", async () => {
    const response = await request(redirectPort, "/watch?id=123", {
      Host: `example.com:${redirectPort}`,
    }, false);

    expect(response.statusCode).toBe(301);
    expect(response.headers.location).toBe(`https://example.com:${httpsPort}/watch?id=123`);
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("redirects IPv6 hosts and rejects invalid Host headers", async () => {
    const response = await request(redirectPort, "/", {
      Host: `[::1]:${redirectPort}`,
    }, false);
    expect(response.headers.location).toBe(`https://[::1]:${httpsPort}/`);

    const invalid = await request(redirectPort, "/", {
      Host: "example.com@evil.example",
    }, false);
    expect(invalid.statusCode).toBe(400);
  });

  it("runs interceptors on HTTP requests", async () => {
    const response = await request(httpPort, "/blocked/content", {
      Host: "example.com",
      "User-Agent": "Chrome/120",
    }, false);

    expect(response.statusCode).toBe(403);
  });

  it("forwards the HLS master without redirects, plus corrected playlists and untouched segments", async () => {
    const master = await request(httpPort, "/Videos/item/master.m3u8?AudioStreamIndex=3&PlaySessionId=session&MaxWidth=1280&MaxHeight=720&MaxFramerate=60&AudioBitrate=256000", {}, false);
    expect(master.statusCode).toBe(200);
    expect(master.headers.location).toBeUndefined();
    const mainPath = master.body.split("\n").find(line => line.startsWith("main.m3u8"));
    if (!mainPath) throw new Error("Missing media playlist URL");
    const mainUrl = new URL(mainPath, "http://example.test/Videos/item/master.m3u8");
    const masterQuery = mainUrl.searchParams;
    expect(masterQuery.get("AudioStreamIndex")).toBe("3");
    expect(masterQuery.get("PlaySessionId")).toBe("session");
    expect(masterQuery.get("VideoCodec")).toBe("h264");
    expect(masterQuery.get("AudioCodec")).toBe("aac");
    expect(masterQuery.get("MaxFramerate")).toBe("60");
    expect(masterQuery.get("VideoBitrate")).toBe("11744000");
    const fromMaster = await request(httpPort, `${mainUrl.pathname}${mainUrl.search}`, {}, false);
    expect(fromMaster.statusCode).toBe(200);
    expect(fromMaster.body).toBe(`default:${mainUrl.pathname}${mainUrl.search}`);

    const playlist = await request(httpPort, "/Videos/item/main.m3u8?AudioStreamIndex=4&PlaySessionId=next", {}, false);
    expect(playlist.statusCode).toBe(200);
    const forwarded = new URL(playlist.body.slice("default:".length), "http://example.test");
    expect(forwarded.searchParams.get("AudioStreamIndex")).toBe("4");
    expect(forwarded.searchParams.get("PlaySessionId")).toBe("next");
    expect(forwarded.searchParams.get("VideoCodec")).toBe("h264");
    const segment = await request(httpPort, "/Videos/item/hls1/main/0.ts?PlaySessionId=next", {}, false);
    expect(segment.body).toBe("default:/Videos/item/hls1/main/0.ts?PlaySessionId=next");
  });

  it("rejects an untrusted HTTPS upstream", async () => {
    const response = await request(httpPort, "/secure", {}, false);

    expect(response.statusCode).toBe(502);
  });

  it("proxies to a trusted HTTPS upstream", async () => {
    const defaultCAs = getCACertificates("default");
    setDefaultCACertificates([
      ...defaultCAs,
      readFileSync(join(import.meta.dir, "../fixtures/local-test-cert.pem"), "utf8"),
    ]);
    try {
      const response = await request(httpPort, "/secure?x=1", {}, false);

      expect(response.statusCode).toBe(200);
      expect(response.body).toBe("secure:/secure?x=1");

      const routedResponse = await request(httpPort, "/secure-route", {}, false);
      expect(routedResponse.statusCode).toBe(200);
      expect(routedResponse.body).toBe("secure:/secure-route");
    } finally {
      setDefaultCACertificates(defaultCAs);
    }
  });

  it("rewrites and routes intercepted requests to a matching backend", async () => {
    const response = await request(httpsPort, "/api/items?limit=1", {
      Host: "example.com",
      "User-Agent": "Chrome/120",
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      path: "/internal/api/items?limit=1",
      userAgent: "CustomProxy/1.0",
      intercepted: "true",
    });
  });

  it("blocks matching requests without forwarding them", async () => {
    const response = await request(httpsPort, "/blocked/content", {
      Host: "example.com",
      "User-Agent": "Chrome/120",
    });

    expect(response.statusCode).toBe(403);
    expect(response.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(response.body)).toEqual({
      error: "Request blocked",
    });
  });

  it("uses the default target when no route matches", async () => {
    const response = await request(httpsPort, "/watch", {
      Host: "unmatched.example",
      "User-Agent": "Safari",
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe("default:/watch");
  });
});
