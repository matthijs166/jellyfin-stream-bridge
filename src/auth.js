const config = require("../config.json");

/** Protects the controller itself from other callers on the LAN. */
function requireControllerKey(req, res, next) {
  const provided = req.header("x-controller-key");

  if (!provided || provided !== config.controller.key) {
    return res.status(401).json({ error: "Missing or invalid controller key" });
  }

  next();
}

module.exports = { requireControllerKey };
