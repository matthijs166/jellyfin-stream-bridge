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


  private async handleHttps(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    try {
      const intercepted = await this.handleInterceptors(req, res);
      if (intercepted) return;
      const context = this.getContext(req);
      const target = this.resolveTarget(context);
      this.proxy.web(req, res, {
        target: `http://${target.host}:${target.port}`,
      });

    } catch (error) {
      console.error("Request handler error:", error);
      if (!res.headersSent) {
        res.writeHead(500);
        res.end("Internal Server Error");
      }
    }
  }

  private redirectToHttps(req: IncomingMessage, res: ServerResponse): void {
    redirect(req, res, `https://${this.config.publicHost}${req.url || "/"}`);
  }

  start(): void {
    // HTTP SERVER
    this.httpServer = http.createServer((req, res) => {
      this.redirectToHttps(req, res);
    });
    this.httpServer.listen(this.config.httpPort, () => {
      console.log(`HTTP redirect listening on ${this.config.httpPort}`);
    });

    // LOAD TLS CERTIFICATES
    const tlsOptions: https.ServerOptions = {
      key: fs.readFileSync(this.config.ssl.key),
      cert: fs.readFileSync(this.config.ssl.cert),
    };

    if (this.config.ssl.ca) {
      tlsOptions.ca = fs.readFileSync(this.config.ssl.ca);
    }

    // HTTPS SERVER
    this.httpsServer = https.createServer(tlsOptions, (req, res) => {
      void this.handleHttps(req, res);
    });

    this.httpsServer.listen(this.config.httpsPort, () => {
      console.log(`HTTPS proxy listening on ${this.config.httpsPort}`);
    });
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
