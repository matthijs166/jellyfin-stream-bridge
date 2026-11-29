
export interface ProxyConfig {
    httpPort: number;
    httpsPort: number;

    publicHost: string;

    ssl: {
        key: string;
        cert: string;
        ca?: string;
    };

    defaultTarget: {
        host: string;
        port: number;
    };
}