
export interface RequestContext {
    ip: string;
    userAgent: string;
    method: string;
    host: string;
    path: string;
}

export interface ProxyTarget {
    host: string;
    port: number;
    protocol?: "http" | "https";
}

export interface ProxyRoute {
    host?: string;
    path?: RegExp;
    target: ProxyTarget;
}