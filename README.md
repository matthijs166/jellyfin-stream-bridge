# Jellyfin Cast Controller

A web remote for browsing a Jellyfin library and playing an item on a Chromecast.
The controller resolves playback through Jellyfin and uses the Chromecast's
Default Media Receiver. The remote also supports playback controls, chapters,
and subtitles.

## Setup

1. Copy `config.example.json` to `config.json` if you do not already have one.
   Set the Jellyfin URL and API token, optional user ID, default Chromecast name,
   controller key, and port. The Jellyfin URL must be reachable by both the
   controller and the Chromecast.
2. Install and start with Node 18 or newer:

   ```sh
   pnpm install
   pnpm start
   ```

3. Open `http://<controller-ip>:8097`, enter the controller key, and select a
Chromecast from the device picker. Open collection, series, and season folders
to browse their contents, or search the whole library. Click a movie or episode
to play it. If no
   device is selected, the controller searches for the configured default name.

Run `pnpm test` for the controller tests.

Text subtitles, including those embedded in a video, are converted to WebVTT
and selected on the Chromecast. Image subtitles such as PGS and VobSub are
burned into a Jellyfin video transcode. Switching to or from an image subtitle
reloads the stream at the current position and preserves the paused state.

The controller key protects the API, but the service uses HTTP. Jellyfin image
and stream URLs contain the API token and are sent to the browser or Chromecast.
Use it only on a trusted network; do not expose it directly to the internet.
Playback progress from the web remote is not reported back to Jellyfin.

The controller stops its Jellyfin transcodes when playback ends, the device or
item changes, or the server receives SIGINT/SIGTERM. Graceful server shutdown
also stops the Chromecast playback. A forced termination or network failure can
prevent cleanup; Jellyfin's own transcode timeout then applies.
