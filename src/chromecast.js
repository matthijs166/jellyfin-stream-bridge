const mdns = require("mdns-js");
const { Client, DefaultMediaReceiver } = require("castv2-client");
const config = require("../config.json");

const CHROMECAST_NAME = config.chromecast.name;

let client = null;
let player = null;
let lastStatus = null;
let currentDevice = null; // { name, host } of the device selected by the user
let statusListener = null;

// Browses the network for `timeoutMs` and returns every Chromecast found.
function discoverDevices(timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const browser = mdns.createBrowser(mdns.tcp("googlecast"));
    const found = new Map();

    const timer = setTimeout(() => {
      browser.stop();
      resolve(Array.from(found.values()));
    }, timeoutMs);

    browser.on("error", err => {
      clearTimeout(timer);
      browser.stop();
      reject(err);
    });

    browser.on("ready", () => browser.discover());

    browser.on("update", data => {
      const fnEntry = (data.txt || []).find(t => t.startsWith("fn="));
      const friendlyName = fnEntry ? fnEntry.substring(3) : data.host;

      if (friendlyName && data.addresses && data.addresses[0]) {
        found.set(data.addresses[0], { name: friendlyName, host: data.addresses[0] });
      }
    });
  });
}

// Finds a single device by its friendly name, used as a fallback default.
async function discoverByName(name, timeoutMs = 5000) {
  const devices = await discoverDevices(timeoutMs);
  const device = devices.find(d => d.name === name);
  if (!device) throw new Error(`Chromecast "${name}" not found on the network (${timeoutMs / 1000}s timeout)`);
  return device;
}

function connect(device) {
  return new Promise((resolve, reject) => {
    const c = new Client();

    const drop = () => {
      if (client === c) {
        client = null;
        player = null;
      }
    };

    c.on("error", err => {
      console.error("Chromecast connection error:", err.message);
      drop();
      reject(err);
    });
    c.on("close", drop);

    c.connect(device.host, () => {
      c.launch(DefaultMediaReceiver, (err, playerInstance) => {
        if (err) {
          c.close();
          return reject(err);
        }

        client = c;
        player = playerInstance;

        player.on("status", status => {
          lastStatus = status;
          if (statusListener) statusListener(status);
        });

        resolve(player);
      });
    });
  });
}

function onStatus(listener) {
  statusListener = listener;
}

// Sets the cast target chosen by the user, dropping any existing session.
function selectDevice(device) {
  if (client) {
    try {
      client.close();
    } catch (err) {
      /* ignore close errors on an already-broken connection */
    }
  }
  client = null;
  player = null;
  lastStatus = null;
  currentDevice = device;
}

async function getPlayer() {
  if (client && player) return player;
  if (client) {
    try { client.close(); } catch (err) { /* already closed */ }
    client = null;
  }
  if (!currentDevice) currentDevice = await discoverByName(CHROMECAST_NAME);
  return connect(currentDevice);
}

async function playUrl(streamUrl, mimeType, metadata, options = {}) {
  const { tracks, activeTrackIds, startSeconds, autoplay = true } = options;

  const media = {
    contentId: streamUrl,
    contentType: mimeType,
    streamType: "BUFFERED",
    metadata: {
      type: 0,
      metadataType: 0,
      title: metadata.title || "Jellyfin",
      images: metadata.imageUrl ? [{ url: metadata.imageUrl }] : []
    }
  };

  // Without these the default receiver guesses the HLS segment type and can
  // crash on MPEG-TS video segments.
  if (/mpegurl/i.test(mimeType)) {
    media.hlsSegmentFormat = "ts";
    media.hlsVideoSegmentFormat = "mpeg2_ts";
  }

  if (tracks && tracks.length) {
    media.tracks = tracks;
    // Some receivers won't render sidecar text tracks at all unless a
    // textTrackStyle is present, even an empty/default-looking one.
    media.textTrackStyle = {
      backgroundColor: "#00000000",
      edgeType: "OUTLINE",
      edgeColor: "#000000FF"
    };
  }

  const loadOptions = { autoplay, activeTrackIds: activeTrackIds || [] };
  if (startSeconds != null) loadOptions.currentTime = startSeconds;

  const load = p => new Promise((resolve, reject) => {
    p.load(media, loadOptions, (err, status) => {
      if (err) return reject(err);
      if (!status || status.mediaSessionId == null) {
        return reject(new Error("Chromecast did not return a media session after loading"));
      }
      // castv2-client's load callback does not update the controller's session.
      p.media.currentSession = status;
      lastStatus = status;
      resolve(status);
    });
  });

  try {
    return await load(await getPlayer());
  } catch (err) {
    // The cached session may be stale (receiver app replaced or connection lost): reconnect once.
    console.error("Load failed, reconnecting:", err.message);
    selectDevice(currentDevice);
    return load(await getPlayer());
  }
}

function requirePlayer() {
  if (!player) throw new Error("Not connected to a Chromecast session yet — cast something first");
  if (!player.media || !player.media.currentSession) throw new Error("Nothing is playing on the Chromecast");
  return player;
}

function pause() {
  return new Promise((resolve, reject) => {
    requirePlayer().pause((err, status) => (err ? reject(err) : resolve(status)));
  });
}

function resume() {
  return new Promise((resolve, reject) => {
    requirePlayer().play((err, status) => (err ? reject(err) : resolve(status)));
  });
}

function stop() {
  return new Promise((resolve, reject) => {
    requirePlayer().stop((err, status) => (err ? reject(err) : resolve(status)));
  });
}

function seek(positionSeconds) {
  return new Promise((resolve, reject) => {
    requirePlayer().seek(positionSeconds, (err, status) => (err ? reject(err) : resolve(status)));
  });
}

// Switches the active subtitle track(s) on an already-loaded media session
// (pass an empty array to turn subtitles off).
function setActiveTracks(trackIds) {
  return new Promise((resolve, reject) => {
    // DefaultMediaReceiver only proxies load/play/pause/stop/seek to its
    // underlying MediaController — sessionRequest must be called on
    // `.media` directly.
    requirePlayer().media.sessionRequest(
      { type: "EDIT_TRACKS_INFO", activeTrackIds: trackIds },
      (err, status) => {
        if (err) return reject(err);
        lastStatus = status;
        resolve(status);
      }
    );
  });
}

async function getStatus({ requireFresh = false } = {}) {
  if (client && player) {
    try {
      lastStatus = await new Promise((resolve, reject) => {
        player.getStatus((err, status) => (err ? reject(err) : resolve(status)));
      });
    } catch (err) {
      if (requireFresh) throw err;
      console.error("Could not refresh Chromecast status:", err.message);
    }
  }

  return {
    connected: !!(client && player),
    device: currentDevice ? currentDevice.name : CHROMECAST_NAME,
    playerState: lastStatus ? lastStatus.playerState : "IDLE",
    idleReason: lastStatus ? lastStatus.idleReason : null,
    mediaSessionId: lastStatus ? lastStatus.mediaSessionId : null,
    currentTime: lastStatus ? lastStatus.currentTime : null,
    duration: lastStatus && lastStatus.media ? lastStatus.media.duration : null,
    activeTrackIds: lastStatus ? lastStatus.activeTrackIds || [] : [],
    media: lastStatus && lastStatus.media ? lastStatus.media : null
  };
}

module.exports = { playUrl, pause, resume, stop, seek, setActiveTracks, getStatus, discoverDevices, selectDevice, onStatus };
