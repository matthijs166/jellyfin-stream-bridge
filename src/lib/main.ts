import * as http from "http";
import * as https from "https";
import * as fs from "fs";
import httpProxy from "http-proxy";
import type { IncomingMessage, ServerResponse } from "http";
import type { ProxyRoute, RequestContext } from "../types";
import type { ProxyConfig } from "../config";
import type { TrafficInterceptor } from "./interceptor";
import redirect from "./redirect";

export class TrafficProxy {
  private proxy: httpProxy;
  private interceptors: TrafficInterceptor[] = [];
  private routes: ProxyRoute[] = [];
  private httpServer?: http.Server;
  private httpsServer?: https.Server;

  constructor(private config: ProxyConfig) {
    this.proxy = httpProxy.createProxyServer({
      changeOrigin: true,
      xfwd: true,
    });

    this.proxy.on("error", (err, req, res) => {
      console.error("Proxy error:", err.message);

      const response = res as ServerResponse;

      if (!response.headersSent) {
        response.writeHead(502, {
          "Content-Type": "text/plain",
        });

        response.end("Bad Gateway");
      }
    });
  }

  addInterceptor(interceptor: TrafficInterceptor): void {
    this.interceptors.push(interceptor);
  }

  addRoute(route: ProxyRoute): void {
    this.routes.push(route);
  }

  private getClientIp(req: IncomingMessage): string {
    return req.socket.remoteAddress || "";
  }

  private getContext(req: IncomingMessage): RequestContext {
    const host = (req.headers.host || "").split(":")[0] ?? "";
    return {
      ip: this.getClientIp(req),
      userAgent: req.headers["user-agent"] || "",
      method: req.method || "GET",
      host,
      path: req.url || "/",
    };
  }

  private resolveTarget(context: RequestContext) {
    const route = this.routes.find((route) => {
      const hostMatches =
        !route.host || route.host.toLowerCase() === context.host.toLowerCase();
      const pathMatches = !route.path || route.path.test(context.path);
      return hostMatches && pathMatches;
    });
    return route?.target || this.config.defaultTarget;
  }

  private async handleInterceptors(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    const context = this.getContext(req);

    for (const interceptor of this.interceptors) {
      if (interceptor.matches(context)) {
        await interceptor.intercept(req, res);

        // An interceptor can end the response to prevent forwarding.
        if (res.writableEnded || res.destroyed) {
          return true;
        }
      }
    }
    return false;
  }


  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    try {
      const intercepted = await this.handleInterceptors(req, res);
      if (intercepted) return;
      const context = this.getContext(req);
      const target = this.resolveTarget(context);
      this.proxy.web(req, res, {
        target: {
          protocol: `${target.protocol ?? "http"}:`,
          host: target.host,
          port: target.port,
        },
      });

    } catch (error) {
      console.error("Request handler error:", error);
      if (!res.headersSent) {
        res.writeHead(500);
        res.end("Internal Server Error");
      }
    }
  }

  start(): void {
    if (this.config.https) {
      const redirectPort = this.config.https.httpPort ?? 80;
      if (redirectPort !== 0 && redirectPort === this.config.port) {
        throw new Error("HTTP redirect and HTTPS proxy ports must be different");
      }

      const tlsOptions: https.ServerOptions = {
        key: fs.readFileSync(this.config.https.key),
        cert: fs.readFileSync(this.config.https.cert),
      };

      if (this.config.https.ca) {
        tlsOptions.ca = fs.readFileSync(this.config.https.ca);
      }

      this.httpsServer = https.createServer(tlsOptions, (req, res) => {
        void this.handleRequest(req, res);
      });
      this.httpsServer.listen(this.config.port, () => {
        console.log(`HTTPS proxy listening on ${this.config.port}`);
      });

      this.httpServer = http.createServer((req, res) => {
        const host = req.headers.host;
        if (!host || /[\s\\/@?#]/.test(host) || !req.url?.startsWith("/")) {
          res.writeHead(400);
          res.end("Invalid request");
          return;
        }

        let destination: URL;
        try {
          destination = new URL(`https://${host}`);
        } catch {
          res.writeHead(400);
          res.end("Invalid Host header");
          return;
        }

        const address = this.httpsServer?.address();
        const port = typeof address === "object" && address ? address.port : this.config.port;
        destination.port = port === 443 ? "" : String(port);
        redirect(req, res, `${destination.origin}${req.url}`);
      });
      this.httpServer.listen(redirectPort, () => {
        console.log(`HTTP redirect listening on ${redirectPort}`);
      });
    } else {
      this.httpServer = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      this.httpServer.listen(this.config.port, () => {
        console.log(`HTTP proxy listening on ${this.config.port}`);
      });
    }
  }

  async stop(): Promise<void> {
    const servers = [this.httpServer, this.httpsServer].filter(
      (server): server is http.Server | https.Server => server !== undefined,
    );

    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve, reject) => {
            if (!server.listening) {
              resolve();
              return;
            }

            server.close((error) => {
              if (error) {
                reject(error);
              } else {
                resolve();
              }
            });
          }),
      ),
    );

    this.httpServer = undefined;
    this.httpsServer = undefined;
  }
}
