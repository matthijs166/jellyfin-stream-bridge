import { BlockInterceptor, ExampleInterceptor } from "@src/interceptors/example";
import { JellyFinClientLogger } from "@src/interceptors/JellyFinClientLogger";
import { JellyFinChromecastV2Fix } from "@src/interceptors/jellyFinChromecastV2Fix";
import { JellyFinChromecastSubtitleStyle } from "@src/interceptors/jellyFinSubtitleStyle";
import { TrafficProxy } from "@src/lib/main";

// --
// Proxy configuration
// --
const proxy = new TrafficProxy({
    port: 8080,
    defaultTarget: {
        host: "127.0.0.1",
        port: 3000,
        protocol: "http"
    }
});

// --
// Example how interceptors to add
// --

// proxy.addInterceptor(
//     new ExampleInterceptor()
// );
// proxy.addInterceptor(
//     new BlockInterceptor()
// );
// proxy.addInterceptor(new JellyFinChromecastV2Fix("CHROME_CAST_IP", {
//     maxAudioChannels: 2,
//     maxStreamingBitrate: 12_000_000
// }));
// proxy.addInterceptor(new JellyFinChromecastSubtitleStyle("CHROME_CAST_IP"));
// proxy.addInterceptor(new JellyFinClientLogger("DEVICE_IP_TO_DEBUG"));

proxy.start();