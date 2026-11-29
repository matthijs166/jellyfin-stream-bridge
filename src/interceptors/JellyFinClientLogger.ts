import type { IncomingMessage, ServerResponse } from "http";
import { BaseInterceptor } from "../lib/interceptor";

export class JellyFinClientLogger extends BaseInterceptor {
  constructor(clientIp: string) {
    super();
    this.clientIps = [clientIp];
    this.methods = ["GET"];
  }

  intercept(req: IncomingMessage, res: ServerResponse): void {
    console.log("Intercepted:", req.method, req.url);
  }
}
