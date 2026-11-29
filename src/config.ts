import type { ProxyTarget } from "./types";

export interface ProxyConfig {
    /** Port on which the proxy listens for incoming traffic. */
    port: number;

    /**
     * Enables HTTPS proxying when provided.
     *
     * The proxy listens for HTTPS traffic on `port` and starts a separate
     * HTTP listener that redirects requests to HTTPS.
     */
    https?: {
        /** Path to the PEM-encoded private key used by the HTTPS server. */
        key: string;

        /** Path to the PEM-encoded certificate used by the HTTPS server. */
        cert: string;

        /** Optional path to a PEM-encoded CA certificate chain. */
        ca?: string;

        /**
         * Port for the HTTP-to-HTTPS redirect listener.
         *
         * Set to `0` to disable the redirect listener. Defaults to port 80.
         */
        httpPort?: number;
    };

    /** Target used when no more specific proxy route matches a request. */
    defaultTarget: ProxyTarget;
}
