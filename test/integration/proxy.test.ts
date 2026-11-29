import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createServer, request as httpRequest, type Server } from "http";
import { request as httpsRequest } from "https";
import { createConnection, createServer as createTcpServer } from "net";
import { join } from "path";
import type { AddressInfo } from "net";
import { TrafficProxy } from "../../src/lib/main";
import {
  BlockInterceptor,
  ExampleInterceptor,
} from "../../src/interceptors/example";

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
  let httpPort: number;
  let httpsPort: number;
  let routedBackend: Server;
  let defaultBackend: Server;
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
      res.end(`default:${req.url}`);
    });
    routedPort = await listen(routedBackend);
    defaultPort = await listen(defaultBackend);
    httpPort = await unusedPort();
    httpsPort = await unusedPort();

    proxy = new TrafficProxy({
      httpPort,
      httpsPort,
      publicHost: "proxy.example.test",
      ssl: {
        key: join(import.meta.dir, "../fixtures/local-test-key.pem"),
        cert: join(import.meta.dir, "../fixtures/local-test-cert.pem"),
      },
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

    await Promise.all([waitForPort(httpPort), waitForPort(httpsPort)]);
  });

  afterAll(async () => {
    await proxy?.stop();
    await Promise.all(
      [routedBackend, defaultBackend].map(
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

  it("redirects HTTP requests to the configured HTTPS host", async () => {
    const response = await request(httpPort, "/watch?id=123", {}, false);

    expect(response.statusCode).toBe(301);
    expect(response.headers.location).toBe(
      "https://proxy.example.test/watch?id=123",
    );
    expect(response.headers["cache-control"]).toBe("no-store");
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
