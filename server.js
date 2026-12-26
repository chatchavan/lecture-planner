const express = require('express');
const path = require('path');

function createApp() {
  const app = express();
  app.use(express.static(path.join(__dirname, 'public')));
  return app;
}

/**
 * Tries `port` first and falls back to a random free port (`listen(0)`) if
 * it's already taken (e.g. another instance of this app, or a stray `npm
 * start` dev server, already bound it) — keeping the port stable across
 * launches when possible matters for Electron specifically: every window
 * loads `http://localhost:<port>/...`, and Chromium's localStorage (and any
 * future same-origin browser-storage feature) is scoped to that exact
 * origin including the port, so a port that changes on every launch quietly
 * orphans that data each time (see electron/main.js's template store, which
 * used to live in localStorage for exactly this reason before it was moved
 * to a real file). This fallback still exists, rather than failing outright,
 * because the app must still be able to start with multiple instances (or
 * alongside a dev server) running at once.
 */
function start(port = process.env.PORT || 3400) {
  const app = createApp();
  return new Promise((resolve, reject) => {
    const server = app.listen(port);
    server.on('error', (err) => {
      if (err.code !== 'EADDRINUSE' || port === 0) {
        reject(err);
        return;
      }
      console.warn(`lecture-planner: port ${port} in use, falling back to a random port`);
      resolve(start(0));
    });
    server.on('listening', () => {
      const actualPort = server.address().port;
      console.log(`lecture-planner listening on http://localhost:${actualPort}`);
      resolve({ server, port: actualPort });
    });
  });
}

if (require.main === module) {
  start().catch((err) => {
    console.error(`lecture-planner: failed to start: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { createApp, start };
