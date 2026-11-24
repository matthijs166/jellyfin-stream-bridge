const path = require("path");
const express = require("express");
const config = require("../config.json");
const jellyfin = require("./jellyfin");
const chromecast = require("./chromecast");
const { requireControllerKey } = require("./auth");
const { playItem, changeSubtitle, getBurnedSubtitleIndex, selectDevice, stopPlayback, shutdownPlayback } = require("./castPlayback");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

// Every /api and /cast route requires the controller key.
app.use("/api", requireControllerKey);
app.use("/cast", requireControllerKey);

app.get("/api/config", async (req, res) => {
  res.json({ chromecastName: (await chromecast.getStatus()).device });
});

app.get("/api/devices", async (req, res) => {
  try {
    const devices = await chromecast.discoverDevices();
    res.json(devices);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get("/api/library", async (req, res) => {
  try {
    const { parentId, search } = req.query;
    if ((parentId !== undefined && typeof parentId !== "string") ||
        (search !== undefined && typeof search !== "string")) {
      return res.status(400).json({ error: "parentId and search must be strings" });
    }
    const items = await jellyfin.getLibraryItems({ parentId, searchTerm: search?.trim() });
    res.json(items);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get("/api/item/:id", async (req, res) => {
  try {
    const details = await jellyfin.getItemDetails(req.params.id);
    res.json(details);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Chromecast control ---------------------------------------------

app.post("/cast/select", async (req, res) => {
  const { name, host } = req.body;
  if (!name || !host) return res.status(400).json({ error: "name and host required" });

  try {
    await selectDevice({ name, host });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
  res.json({ ok: true });
});

app.post("/cast/play", async (req, res) => {
  try {
    const { itemId, title, imageUrl, subtitleStreamIndex, startSeconds } = req.body;
    if (!itemId) return res.status(400).json({ error: "itemId required" });

    const { status } = await playItem(itemId, { title, imageUrl, subtitleStreamIndex, startSeconds });
    res.json({ ok: true, status });
  } catch (err) {
    console.error("Cast playback failed:", err);
    res.status(502).json({ error: err.message });
  }
});

app.post("/cast/pause", async (req, res) => {
  try {
    res.json({ ok: true, status: await chromecast.pause() });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post("/cast/resume", async (req, res) => {
  try {
    res.json({ ok: true, status: await chromecast.resume() });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post("/cast/stop", async (req, res) => {
  try {
    res.json({ ok: true, status: await stopPlayback() });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post("/cast/seek", async (req, res) => {
  try {
    const { positionSeconds } = req.body;
    if (typeof positionSeconds !== "number") {
      return res.status(400).json({ error: "positionSeconds (number) required" });
    }
    res.json({ ok: true, status: await chromecast.seek(positionSeconds) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post("/cast/subtitles", async (req, res) => {
  try {
    const { subtitleStreamIndex } = req.body; // null/omitted turns subtitles off
    if (subtitleStreamIndex != null && (!Number.isInteger(subtitleStreamIndex) || subtitleStreamIndex < 0)) {
      return res.status(400).json({ error: "subtitleStreamIndex must be a non-negative integer or null" });
    }
    res.json({ ok: true, status: await changeSubtitle(subtitleStreamIndex) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get("/cast/status", async (req, res) => {
  const status = await chromecast.getStatus();
  res.json({ ...status, burnedSubtitleStreamIndex: getBurnedSubtitleIndex(status) });
});

function startServer() {
  const port = config.controller.port ?? 8097;
  const server = app.listen(port, () => {
    console.log(`Jellyfin Cast Controller listening on http://0.0.0.0:${port}`);
  });
  let shutdownStarted = false;
  const shutdown = async signal => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    console.log(`Received ${signal}; stopping playback and Jellyfin transcodes`);
    const closed = new Promise((resolve, reject) => {
      server.close(err => err ? reject(err) : resolve());
    });
    server.closeIdleConnections?.();
    const closeTimer = setTimeout(() => {
      console.error("Timed out waiting for HTTP connections to close");
      server.closeAllConnections?.();
    }, 10000);
    try {
      await shutdownPlayback();
    } catch (err) {
      console.error("Shutdown cleanup failed:", err.message);
      process.exitCode = 1;
    }
    try {
      await closed;
    } catch (err) {
      console.error("Could not close the HTTP server:", err.message);
      process.exitCode = 1;
    }
    clearTimeout(closeTimer);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  return server;
}

if (require.main === module) startServer();

app.startServer = startServer;
module.exports = app;