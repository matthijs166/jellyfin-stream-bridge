import { describe, expect, it } from "bun:test";
import type { IncomingMessage, ServerResponse } from "http";
import {
  BaseInterceptor,
  type TrafficInterceptor,
} from "../../src/lib/interceptor";
import type { RequestContext } from "../../src/types";

class TestInterceptor extends BaseInterceptor {
  intercept(): void {}

  configure(): void {
    this.clientIps = ["192.168.1.0/24"];
    this.userAgents = [/Chrome/i];
    this.methods = ["GET", "POST"];
    this.hosts = ["example.com"];
    this.paths = [/^\/api\//];
  }
}

const requestContext: RequestContext = {
  ip: "192.168.1.42",
  userAgent: "Chrome/120",
  method: "get",
  host: "EXAMPLE.com",
  path: "/api/items",
};

describe("BaseInterceptor", () => {
  it("allows all values for criteria that are not configured", () => {
    const interceptor = new (class extends BaseInterceptor {
      intercept(
        _req: IncomingMessage,
        _res: ServerResponse,
      ): void {}
    })();

    expect(interceptor.matchesClientIp("not-an-ip")).toBe(true);
    expect(interceptor.matchesUserAgent("anything")).toBe(true);
    expect(interceptor.matchesMethod("PATCH")).toBe(true);
    expect(interceptor.matchesHost("anything.example")).toBe(true);
    expect(interceptor.matchesPath("/anything")).toBe(true);
    expect(
      interceptor.matches({
        ip: "not-an-ip",
        userAgent: "anything",
        method: "PATCH",
        host: "anything.example",
        path: "/anything",
      }),
    ).toBe(true);
  });

  it("matches configured criteria and combines them with AND semantics", () => {
    const interceptor = new TestInterceptor();
    interceptor.configure();

    const matcher: TrafficInterceptor = interceptor;
    expect(matcher.matches(requestContext)).toBe(true);
    expect(interceptor.matches({ ...requestContext, ip: "10.0.0.1" })).toBe(
      false,
    );
    expect(
      interceptor.matches({ ...requestContext, userAgent: "Safari" }),
    ).toBe(false);
    expect(
      interceptor.matches({ ...requestContext, method: "DELETE" }),
    ).toBe(false);
    expect(
      interceptor.matches({ ...requestContext, host: "other.example" }),
    ).toBe(false);
    expect(
      interceptor.matches({ ...requestContext, path: "/private" }),
    ).toBe(false);
  });

  it("rejects malformed IP addresses when IP ranges are configured", () => {
    const interceptor = new TestInterceptor();
    interceptor.configure();

    expect(interceptor.matchesClientIp("invalid")).toBe(false);
  });

  it("matches a bare client IP as an exact address", () => {
    const interceptor = new (class extends BaseInterceptor {
      constructor() {
        super();
        this.clientIps = ["192.168.1.42"];
      }

      intercept(): void {}
    })();

    expect(interceptor.matchesClientIp("192.168.1.42")).toBe(true);
    expect(interceptor.matchesClientIp("192.168.1.43")).toBe(false);
    expect(interceptor.matchesClientIp("::ffff:192.168.1.42")).toBe(true);
  });
});
