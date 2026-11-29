import { BlockInterceptor, ExampleInterceptor } from "./interceptors/example";
import { TrafficProxy } from "./lib/main";

const proxy = new TrafficProxy({
    port: 8080,
    defaultTarget: {
        host: "127.0.0.1",
        port: 3000
    }
});

proxy.addInterceptor(
    new ExampleInterceptor()
);
proxy.addInterceptor(
    new BlockInterceptor()
);

proxy.start();