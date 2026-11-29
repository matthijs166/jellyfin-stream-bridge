import { describe, expect, it, mock, spyOn } from "bun:test";
import type { IncomingMessage, ServerResponse } from "http";
import {
  BlockInterceptor,
  ExampleInterceptor,
} from "../../src/interceptors/example";

describe("ExampleInterceptor", () => {
  it("adds proxy headers and rewrites API request paths", () => {
    const req = {
      method: "GET",
      url: "/api/items?limit=1",
      headers: { "user-agent": "Chrome" },
    } as unknown as IncomingMessage;
    const log = spyOn(console, "log").mockImplementation(() => {});

    new ExampleInterceptor().intercept(req, {} as ServerResponse);

    expect(req.headers["x-intercepted"]).toBe("true");
    expect(req.headers["user-agent"]).toBe("CustomProxy/1.0");
    expect(req.url).toBe("/internal/api/items?limit=1");
    log.mockRestore();
  });

  it("leaves non-API paths unchanged", () => {
    const req = {
      method: "GET",
      url: "/watch",
      headers: { "user-agent": "Chrome" },
    } as unknown as IncomingMessage;
    const log = spyOn(console, "log").mockImplementation(() => {});

    new ExampleInterceptor().intercept(req, {} as ServerResponse);

    expect(req.url).toBe("/watch");
    log.mockRestore();
  });
});

describe("BlockInterceptor", () => {
  it("returns a JSON 403 response", () => {
    const writeHead = mock(() => undefined);
    const end = mock(() => undefined);
    const res = { writeHead, end } as unknown as ServerResponse;

    new BlockInterceptor().intercept({} as IncomingMessage, res);

    expect(writeHead).toHaveBeenCalledWith(403, {
      "Content-Type": "application/json",
    });
    expect(end).toHaveBeenCalledWith(
      JSON.stringify({ error: "Request blocked" }),
    );
  });
});
