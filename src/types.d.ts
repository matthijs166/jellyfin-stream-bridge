
export interface RequestContext {
    ip: string;
    userAgent: string;
    method: string;
    host: string;
    path: string;
}

export interface ProxyRoute {
    host?: string;
    path?: RegExp;
    target: {
        host: string;
        port: number;
    };
}