import * as ipaddr from "ipaddr.js";
import type { RequestContext } from "../types";
import { IncomingMessage, ServerResponse } from "http";

export interface TrafficInterceptor {

    // Matching logic
    matchesClientIp(ip: string): boolean;

    matchesUserAgent(userAgent: string): boolean;

    matchesMethod(method: string): boolean;

    matchesHost(host: string): boolean;

    matchesPath(path: string): boolean;

    // Combined matching
    matches(context: RequestContext): boolean;

    // Request interception
    intercept(
        req: IncomingMessage,
        res: ServerResponse
    ): void | Promise<void>;
}

export abstract class BaseInterceptor implements TrafficInterceptor {

    protected clientIps: string[] = [];
    protected userAgents: RegExp[] = [];
    protected methods: string[] = [];
    protected hosts: string[] = [];
    protected paths: RegExp[] = [];

    matchesClientIp(ip: string): boolean {

        if (!this.clientIps.length) return true;

        return this.clientIps.some(range => {

            try {
                const address = ipaddr.process(ip);

                if (range.includes("/")) {
                    const [network, prefix] = ipaddr.parseCIDR(range);
                    return address.match(network, prefix);
                }

                const exactAddress = ipaddr.process(range);
                const prefix = exactAddress.kind() === "ipv4" ? 32 : 128;
                return address.match(exactAddress, prefix);

            } catch {
                return false;
            }
        });
    }

    matchesUserAgent(userAgent: string): boolean {

        if (!this.userAgents.length) return true;

        return this.userAgents.some(regex =>
            regex.test(userAgent)
        );
    }

    matchesMethod(method: string): boolean {

        if (!this.methods.length) return true;

        return this.methods.includes(method.toUpperCase());
    }

    matchesHost(host: string): boolean {

        if (!this.hosts.length) return true;

        return this.hosts.some(h =>
            h.toLowerCase() === host.toLowerCase()
        );
    }

    matchesPath(path: string): boolean {

        if (!this.paths.length) return true;

        return this.paths.some(regex =>
            regex.test(path)
        );
    }

    matches(context: RequestContext): boolean {

        return (
            this.matchesClientIp(context.ip) &&
            this.matchesUserAgent(context.userAgent) &&
            this.matchesMethod(context.method) &&
            this.matchesHost(context.host) &&
            this.matchesPath(context.path)
        );
    }

    abstract intercept(
        req: IncomingMessage,
        res: ServerResponse
    ): void | Promise<void>;
}