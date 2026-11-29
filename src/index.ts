import { BlockInterceptor, ExampleInterceptor } from "./interceptors/example";
import { TrafficProxy } from "./lib/main";

const proxy = new TrafficProxy({
    httpPort: 80,
    httpsPort: 443,
    publicHost: "example.com",
    ssl: {
        key: "./certs/privkey.pem",
        cert: "./certs/fullchain.pem"
    },
    defaultTarget: {
        host: "127.0.0.1",
        port: 3000
    }
});

// ==========================================
// Register Routes
// ==========================================

proxy.addRoute({
    host: "api.example.com",
    path: /^\/api/,
    target: {
        host: "127.0.0.1",
        port: 4000
    }
});

proxy.addRoute({
    host: "admin.example.com",
    target: {
        host: "127.0.0.1",
        port: 5000
    }
});

// ==========================================
// Register Interceptors
// ==========================================

proxy.addInterceptor(
    new ExampleInterceptor()
);

proxy.addInterceptor(
    new BlockInterceptor()
);

// ==========================================
// Start
// ==========================================

proxy.start();