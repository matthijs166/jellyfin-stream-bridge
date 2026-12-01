# Jellyfin Stream Bridge

Jellyfin Stream Bridge is a configurable HTTP/HTTPS reverse proxy between
Jellyfin and playback devices. It forwards requests to a default upstream or
routes them to specific targets, with optional interceptors that can inspect,
modify, or block matching traffic. HTTPS termination and HTTP-to-HTTPS
redirection are supported.

Its current device-specific features target Chromecast V2: the proxy adjusts
Jellyfin HLS transcoding requests for compatible video and audio settings, and
can style the active subtitle track on the receiver. It does not replace the
Jellyfin client or manage playback; it adapts traffic as it passes through the
proxy.

## Device support

### Chromecast V2
Intercepts and modifies transcoding settings for Chromecast V2 devices.
In some cases (4K, certain codecs) additional adjustments may be required.

Displays subtitles without black bars.
The subtitle interceptor groups prefetched WebVTT tracks and applies a
transparent background and black outline to the matching Cast media session,
without changing which subtitle is selected. It uses `castv2` to join the
running receiver, so the proxy must be able to reach its Cast port (8009).
Burned-in subtitles cannot be styled this way.

### Other devices
Create a pull request or issue if your device is not supported or requires additional adjustments.

## Proxy architecture

`TrafficProxy` in `src/lib/main.ts` is the HTTP(S) reverse-proxy engine. It
forwards each request to the first matching route, or to the configured default
target. When HTTPS is enabled, it terminates TLS and can run a separate HTTP
listener that redirects clients to HTTPS.

Interceptors run in registration order before a request is forwarded. Extend
`BaseInterceptor` and implement `intercept()` to add behavior for a device or
other traffic. Optional matchers can narrow an interceptor by client IP,
user-agent, method, host, or path; configured criteria must all match. An
interceptor can modify the request and let proxying continue, or finish the
response to block forwarding. Keep device-specific behavior in its own
interceptor so unrelated traffic passes through unchanged.

## Configure and run

1. Install [Bun](https://bun.sh/) and the project dependencies:

   ```sh
   bun install
   ```

2. Edit `src/index.ts`: set `defaultTarget` to your Jellyfin server, choose
   `http` or `https`, set the proxy's listening port, and register the
   interceptors you want. Configure Jellyfin clients to reach the server
   through this proxy. The proxy must also be reachable from the playback
   device, and the upstream hostname must resolve to Jellyfin rather than back
   to the proxy.
3. Start the development server:

   ```sh
   bun run dev
   ```

4. Run the tests:

   ```sh
   bun test
   ```

## Install as a systemd service

On Linux with systemd, install Bun and run `bun install` as the user that will
run the bridge. Then run:

```sh
sh service/install.sh
```

The installer uses sudo to install and enable the service, which runs as the
invoking user. It creates `proxy.ts` from `src/index.ts` only when `proxy.ts`
does not exist, and type-checks it and its imports before installing. The
service uses the Bun executable found in your PATH and the current project
directory, so reinstall it if either location changes.

Configure `proxy.ts` for your Jellyfin server and devices before starting the
service. The installer does not start it automatically:

```sh
sudo systemctl start jellyStreamBridge.service
```

The service will also start automatically on subsequent boots. After changing
`proxy.ts`, rerun the installer to check it, then restart the service with
`sudo systemctl restart jellyStreamBridge.service`.

## Credits
Project is inspired by:
https://github.com/Forward-Tonight7079/jellyfin-force-transcode