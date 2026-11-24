# Jellyfin Cast Controller

A web remote for browsing a Jellyfin library and playing an item on a Chromecast.
The controller resolves playback through Jellyfin and uses the Chromecast's
Default Media Receiver. The remote also supports playback controls, chapters,
and subtitles.

## Setup

1. Copy `config.example.json` to `config.json` if you do not already have one.
   Set the Jellyfin URL and **user access token**, optional matching user ID, default Chromecast name,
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

Playback is reported under the user associated with the access token; a server
API key is not a user token and cannot track watch history. Obtain a user
access token from an authenticated Jellyfin client (for example, inspect the
`X-Emby-Token` header or the `Token` field of the `Authorization` header of an
authenticated request in your browser's developer tools). Treat it like a
password and do not share it. The optional `userId`
must match the token's user. If the token is revoked, supply a new one.

To obtain the token in Jellyfin Web, sign in as the user whose progress should
be saved, open browser developer tools, and inspect an authenticated request in
the Network tab. Copy only the token value, not the entire header, into
`jellyfin.apiToken` in `config.json`, then restart the controller. Never share
the token. A 400 response from Jellyfin's `/Users/Me` normally means the token
is not associated with a user, as with a dashboard-created server API key.

While the controller is running, it reports playback start, position and pause
state to Jellyfin roughly every 10 seconds, and reports the final position when
playback stops or finishes. Jellyfin applies its own resume and watched
thresholds. A forced termination or a lost connection can leave the last
reported position behind; playback is not tracked while the controller is down.
Selecting an item in this remote starts it from the beginning; it does not
automatically resume the saved Jellyfin position.

The controller stops its Jellyfin transcodes when playback ends, the device or
item changes, or the server receives SIGINT/SIGTERM. Graceful server shutdown
also stops the Chromecast playback. A forced termination or network failure can
prevent cleanup; Jellyfin's own transcode timeout then applies.
