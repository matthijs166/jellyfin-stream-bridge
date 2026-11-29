import { IncomingMessage, ServerResponse } from "http";
import { BaseInterceptor } from "../lib/interceptor";

export class ExampleInterceptor extends BaseInterceptor {

    constructor() {
        super();

        this.clientIps = [
            "192.168.1.0/24",
            "127.0.0.1/32"
        ];

        this.userAgents = [
            /Chrome/i,
            /Firefox/i
        ];

        this.methods = [
            "GET",
            "POST"
        ];

        this.hosts = [
            "example.com"
        ];

        this.paths = [
            /^\/api\//,
            /^\/admin/
        ];
    }

    intercept(
        req: IncomingMessage,
        res: ServerResponse
    ): void {

        console.log(
            "Intercepted:",
            req.method,
            req.url
        );

        // Modify headers
        req.headers["x-intercepted"] = "true";

        // Modify user agent
        req.headers["user-agent"] =
            "CustomProxy/1.0";

        // Modify request path
        if (req.url?.startsWith("/api/")) {
            req.url = req.url.replace(
                "/api/",
                "/internal/api/"
            );
        }

        // Continue processing normally.
    }
}

export class BlockInterceptor extends BaseInterceptor {

    constructor() {
        super();

        this.paths = [
            /^\/blocked/
        ];
    }

    intercept(
        req: IncomingMessage,
        res: ServerResponse
    ): void {

        res.writeHead(403, {
            "Content-Type": "application/json"
        });

        res.end(JSON.stringify({
            error: "Request blocked"
        }));
    }
}