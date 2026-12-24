'use strict';

/**
 * The private line between the panel and the bridge: a Windows named pipe
 * carrying one JSON object per line. Nothing is written to disk.
 */

const os = require('os');

function pipeName() {
  if (process.env.SCREENVIEW_PIPE) return process.env.SCREENVIEW_PIPE;
  return '\\\\.\\pipe\\screenview-' + os.userInfo().username.replace(/[^\w-]/g, '_');
}

function send(socket, obj) {
  if (socket && !socket.destroyed) socket.write(JSON.stringify(obj) + '\n');
}

/** Calls onMessage for each complete line, however the bytes are split up. */
function onLines(stream, onMessage) {
  let parts = [];
  stream.on('data', (chunk) => {
    let from = 0;
    let nl;
    while ((nl = chunk.indexOf(0x0a, from)) !== -1) {
      parts.push(chunk.subarray(from, nl));
      const line = Buffer.concat(parts).toString('utf8').trim();
      parts = [];
      from = nl + 1;
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { continue; }
      onMessage(msg);
    }
    if (from < chunk.length) parts.push(chunk.subarray(from));
  });
}

module.exports = { pipeName, send, onLines };
