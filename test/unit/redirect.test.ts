import { describe, expect, it, mock } from "bun:test";
import type { IncomingMessage, ServerResponse } from "http";
import redirect from "../../src/lib/redirect";

describe("redirect", () => {
  it("sends a permanent redirect with a no-store cache policy", () => {
    const writeHead = mock(() => undefined);
    const end = mock(() => undefined);

    redirect(
      {} as IncomingMessage,
      { writeHead, end } as unknown as ServerResponse,
      "https://example.com/watch",
    );

    expect(writeHead).toHaveBeenCalledWith(301, {
      Location: "https://example.com/watch",
      "Cache-Control": "no-store",
    });
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("uses a supplied redirect status code", () => {
    const writeHead = mock(() => undefined);
    const end = mock(() => undefined);

    redirect(
      {} as IncomingMessage,
      { writeHead, end } as unknown as ServerResponse,
      "https://example.com/watch",
      308,
    );

    expect(writeHead).toHaveBeenCalledWith(
      308,
      expect.objectContaining({ Location: "https://example.com/watch" }),
    );
    expect(end).toHaveBeenCalledTimes(1);
  });
});
