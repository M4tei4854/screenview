'use strict';

/**
 * The bridge between Claude and the panel.
 *
 *   node bridge.js          MCP server on stdin/stdout, started by the
 *                           "screenview" agent file. Opens the panel if needed.
 *   node bridge.js --stop   closes the panel. Used by /screenview-off.
 *
 * It exits as soon as Claude Code closes stdin, and the panel notices that.
 */

const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { pipeName, send, onLines } = require('./pipe.js');
const { version } = require('./package.json');

const WAIT_MS = 20 * 60 * 1000; // Claude Code gives up on a silent tool after 30 minutes
const START_TIMEOUT_MS = 20000;

function tryConnect() {
  return new Promise((resolve) => {
    const socket = net.connect(pipeName());
    socket.once('connect', () => { socket.removeAllListeners('error'); socket.on('error', () => {}); resolve(socket); });
    socket.once('error', () => resolve(null));
  });
}

function openPanel() {
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE; // set by the Claude app, and would turn the panel into plain Node
  delete env.NODE_OPTIONS;
  const child = spawn(require('electron'), [__dirname], { detached: true, stdio: 'ignore', env });
  child.on('error', () => {});
  child.unref();
}

async function connectToPanel() {
  let socket = await tryConnect();
  if (socket) return socket;
  openPanel();
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    socket = await tryConnect();
    if (socket) return socket;
  }
  throw new Error('The ScreenView panel did not open. Running install.ps1 again usually fixes this.');
}

// ---------------------------------------------------------------- --stop

async function stop() {
  const socket = await tryConnect();
  if (!socket) {
    console.log('ScreenView was not running.');
    return;
  }
  const closed = new Promise((resolve) => socket.once('close', resolve));
  send(socket, { cmd: 'stop' });
  await Promise.race([closed, new Promise((r) => setTimeout(r, 5000))]);
  console.log('ScreenView is closed.');
  process.exit(0);
}

// ---------------------------------------------------------------- MCP server

const TOOLS = [
  {
    name: 'next',
    description:
      'Show the user your reply (if you have one) and wait for the next thing that happens. ' +
      'Returns when the user writes a message, when their screen has changed, or when the session ends. ' +
      'This is the only way to talk to the user.',
    inputSchema: {
      type: 'object',
      properties: {
        say: {
          type: 'string',
          description: 'What the user will read in the panel. Leave it out to stay quiet.',
        },
      },
    },
    _meta: { 'anthropic/alwaysLoad': true },
  },
  {
    name: 'zoom',
    description:
      'Look closer at one part of the most recent picture, in full sharpness. ' +
      'Use it when text is too small to read with certainty. All values are percentages of the screen (0-100).',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Left edge, 0-100' },
        y: { type: 'number', description: 'Top edge, 0-100' },
        width: { type: 'number', description: 'Width, 5-100' },
        height: { type: 'number', description: 'Height, 5-100' },
      },
      required: ['x', 'y', 'width', 'height'],
    },
    annotations: { readOnlyHint: true },
    _meta: { 'anthropic/alwaysLoad': true },
  },
];

const text = (t) => ({ type: 'text', text: t });
const image = (i) => ({ type: 'image', data: i.data, mimeType: i.mime });
const quote = (messages) => messages.map((m) => '"""\n' + m + '\n"""').join('\n');

function describe(event) {
  switch (event.reason) {
    case 'message': {
      const intro = 'The user wrote:\n' + quote(event.messages);
      if (event.images.length) return intro + '\nThe picture shows their screen at that moment. Answer with next(say).';
      return intro + (event.paused
        ? '\nThey have paused ScreenView, so there is no picture. Answer with next(say) from what you already know.'
        : '\nNo picture could be taken. Answer with next(say).');
    }
    case 'answer_first':
      return 'You have not answered this yet:\n' + quote(event.messages) + '\nAnswer it with next(say).';
    case 'change':
      return (event.images.length > 1
        ? 'The screen changed. First picture: the whole screen. Second picture: the part that changed, up close.'
        : 'The screen changed. The picture shows it now.') +
        '\nIf something here would really help the user, call next(say) with it. Otherwise call next() without say.';
    case 'quiet':
      return 'Nothing new. Call next() again to keep waiting.';
    default:
      return 'The session is over. Do not call next again. Finish now with one short sentence.';
  }
}

class Bridge {
  constructor() {
    this.socket = null;
    this.over = null;
    this.waiting = new Map();
    this.lastId = 0;
  }

  async connect() {
    if (this.socket) return;
    if (!this.connecting) {
      this.connecting = (async () => {
        const socket = await connectToPanel();
        onLines(socket, (msg) => {
          const resolve = this.waiting.get(msg.id);
          this.waiting.delete(msg.id);
          if (resolve) resolve(msg);
        });
        socket.on('close', () => {
          this.over = this.over || 'The panel was closed.';
          for (const resolve of this.waiting.values()) resolve({ reason: 'ended', images: [] });
          this.waiting.clear();
        });
        this.socket = socket;
        const hello = await this.ask({ cmd: 'hello' });
        if (hello.busy) {
          this.over = 'ScreenView is already running in another Claude session. Tell the user to close it there first, with /screenview-off.';
          socket.destroy();
        }
      })();
    }
    await this.connecting;
  }

  ask(msg) {
    const id = ++this.lastId;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      send(this.socket, Object.assign({ id }, msg));
    });
  }

  async call(name, args) {
    if (this.over) return [text(this.over + ' Do not call next again. Finish now with one short sentence.')];
    await this.connect();
    if (this.over) return [text(this.over)];

    if (name === 'zoom') {
      const r = await this.ask({ cmd: 'zoom', area: args });
      return r.image ? [image(r.image)] : [text('There is no picture to look at right now.')];
    }
    if (name === 'next') {
      const event = await this.ask({ cmd: 'next', say: args.say, waitMs: WAIT_MS });
      if (event.reason === 'ended') this.over = 'The session is over.';
      return [text(describe(event))].concat(event.images.map(image));
    }
    throw new Error('Unknown tool: ' + name);
  }
}

function serve() {
  const bridge = new Bridge();
  const reply = (id, body) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: '2.0', id }, body)) + '\n');

  onLines(process.stdin, async (req) => {
    if (req.id === undefined || req.method === undefined) return;
    if (req.method === 'initialize') {
      reply(req.id, {
        result: {
          protocolVersion: (req.params && req.params.protocolVersion) || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'screenview', version },
        },
      });
    } else if (req.method === 'ping') {
      reply(req.id, { result: {} });
    } else if (req.method === 'tools/list') {
      reply(req.id, { result: { tools: TOOLS } });
    } else if (req.method === 'tools/call') {
      try {
        reply(req.id, { result: { content: await bridge.call(req.params.name, req.params.arguments || {}) } });
      } catch (e) {
        reply(req.id, { result: { content: [text(e.message)], isError: true } });
      }
    } else {
      reply(req.id, { error: { code: -32601, message: 'Method not found' } });
    }
  });
  process.stdin.on('end', () => process.exit(0));
  process.stdin.on('close', () => process.exit(0));
}

if (process.argv.includes('--stop')) stop();
else serve();
