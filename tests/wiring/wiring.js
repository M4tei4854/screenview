'use strict';
/**
 * Types /screenview-on in a real, fresh Claude Code, with a stand-in for the
 * AI on this PC. Costs nothing and needs no sign-in. Shows what the helper is
 * really given: its tools, model, instructions and pictures.
 *
 *   node tests/wiring/wiring.js <empty folder> <path to claude.exe> [picture]
 *
 * The picture replaces the drawn screen, for example a very detailed one.
 * With WIRING_CLAUDE_DIR set to another installation (install.ps1 -ClaudeDir),
 * the conversation is saved there, so you can see what Claude Code keeps.
 */
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const appDir = path.join(__dirname, '..', '..', 'src', 'app');
const home = path.resolve(process.argv[2]);
const claudeExe = process.argv[3];
const screenFile = path.join(home, 'screen.png');
fs.mkdirSync(home, { recursive: true });
spawnSync('python', [path.join(__dirname, '..', 'live', 'screens.py'), path.join(home, 'screens')]);
fs.copyFileSync(process.argv[4] || path.join(home, 'screens', 'desktop.png'), screenFile);

const pipe = '\\\\.\\pipe\\screenview-wiring-' + process.pid;
const seen = { helperCalls: 0, images: [], results: [] };
const userWrites = (text) => { const s = net.connect(pipe, () => s.end(JSON.stringify({ cmd: 'test-message', text }) + '\n')); s.on('error', () => {}); };
const stop = () => spawn(process.execPath, [path.join(appDir, 'bridge.js'), '--stop'], { env });

function decide(body) {
  const names = (body.tools || []).map((t) => t.name);
  const nextTool = names.find((n) => /(^|__)next$/.test(n));
  if (!nextTool) { seen.otherTools = seen.otherTools || names; return { text: 'ok' }; }
  seen.helperCalls++;
  if (seen.helperCalls === 1) {
    Object.assign(seen, { tools: names, model: body.model, effort: body.output_config, system: JSON.stringify(body.system).length, prompt: JSON.stringify(body.messages[0].content).slice(-420) });
    setTimeout(() => userWrites('where is the epic games launcher?'), 4000);
    return { tool: nextTool, input: {} };
  }
  const last = body.messages.at(-1).content;
  const result = (Array.isArray(last) ? last : []).find((b) => b.type === 'tool_result');
  const parts = result ? [].concat(result.content) : [];
  const text = parts.map((p) => (typeof p === 'string' ? p : p.text || '')).join(' ');
  seen.results.push(text.slice(0, 160) + (result && result.is_error ? ' [ERROR]' : ''));
  for (const p of parts) if (p.type === 'image') seen.images.push(p.source.media_type + ' ' + Math.round(p.source.data.length * 0.75 / 1024) + ' KB');
  if (/The user wrote/.test(text)) { setTimeout(stop, 1500); return { tool: nextTool, input: { say: 'Second column, bottom.' } }; }
  return { text: 'ScreenView is closed.' };
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    if (!/\/v1\/messages(\?|$)/.test(req.url)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":1}'); return; }
    const body = JSON.parse(raw);
    const d = decide(body);
    const block = d.tool ? { type: 'tool_use', id: 'toolu_' + Date.now(), name: d.tool, input: {} } : { type: 'text', text: '' };
    const delta = d.tool ? { type: 'input_json_delta', partial_json: JSON.stringify(d.input) } : { type: 'text_delta', text: d.text };
    const usage = { input_tokens: 10, output_tokens: 5 };
    const base = { id: 'msg_' + Date.now(), type: 'message', role: 'assistant', model: body.model };
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...base, content: [d.tool ? { ...block, input: d.input } : { type: 'text', text: d.text }], stop_reason: d.tool ? 'tool_use' : 'end_turn', stop_sequence: null, usage }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev('message_start', { message: { ...base, content: [], stop_reason: null, stop_sequence: null, usage } });
    ev('content_block_start', { index: 0, content_block: block });
    ev('content_block_delta', { index: 0, delta });
    ev('content_block_stop', { index: 0 });
    ev('message_delta', { delta: { stop_reason: d.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage });
    ev('message_stop', {});
    res.end();
  });
});

let env;
server.listen(0, '127.0.0.1', () => {
  env = Object.assign({}, process.env);
  // A clean session, as if started by hand: nothing inherited from a surrounding one.
  for (const k of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC)/.test(k)) delete env[k];
  Object.assign(env, {
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.address().port,
    ANTHROPIC_API_KEY: 'stand-in',
    SCREENVIEW_HOME: path.join(home, 'panel'),
    SCREENVIEW_PIPE: pipe,
    SCREENVIEW_FAKE_SCREEN: screenFile,
    SCREENVIEW_ALLOW_CAPTURE: '1',
  });
  const elsewhere = process.env.WIRING_CLAUDE_DIR;
  if (elsewhere) env.CLAUDE_CONFIG_DIR = path.resolve(elsewhere);
  const c = spawn(claudeExe, ['-p', '/screenview-on a poster for the open evening', '--debug-file', path.join(home, 'debug.txt')].concat(elsewhere ? [] : ['--no-session-persistence']), { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { out += d; });
  const timer = setTimeout(() => { out += '\n[took longer than 50 s, stopped]'; c.kill(); }, 50000);
  c.once('exit', (code) => {
    clearTimeout(timer);
    const p = stop();
    p.once('exit', () => { console.log(JSON.stringify(seen, null, 1)); console.log('exit ' + code + ', output: ' + out.trim().slice(0, 800)); process.exit(0); });
  });
});
