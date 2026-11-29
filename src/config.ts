import type { ProxyTarget } from "./types";

export interface ProxyConfig {
    port: number;

    https?: {
        key: string;
        cert: string;
        ca?: string;
        httpPort?: number;
    };

    defaultTarget: ProxyTarget;
}