#!/usr/bin/env node
/**
 * shot2.js — CDP 截图增强版（支持交互后再截图）
 *
 * 与 shot.js 同源，额外支持：
 *   --click=<cssSelector>   截图前点击（可重复，按出现顺序）
 *   --key=<KeyName>         截图前派发键盘按键（可重复），如 KeyL / Digit3
 *   --eval=<jsExpr>         截图前执行任意 JS 表达式，返回值打印为 EVAL
 *   --waitAfter=<ms>        交互后额外等待（默认 1500）
 *
 * 用法:
 *   node shot2.js <file-or-url> <out.png> [waitMs] [width] [height] [webgpu] [options...]
 *   例:
 *   node shot2.js demos/08/index.html /tmp/a.png 6000 1600 900 --click="#bLock" --eval="document.querySelector('#hud').textContent"
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const argv = process.argv.slice(2);
const positional = argv.filter((a) => !a.startsWith('--'));
const opts = {};
for (const a of argv) {
  if (!a.startsWith('--')) continue;
  const i = a.indexOf('=');
  const k = a.slice(2, i < 0 ? undefined : i);
  const v = i < 0 ? true : a.slice(i + 1);
  if (opts[k] === undefined) opts[k] = [];
  opts[k].push(v);
}

const target = positional[0];
const out = positional[1] || '/tmp/shot.png';
const waitMs = parseInt(positional[2] || '6000', 10);
const W = parseInt(positional[3] || '1600', 10);
const H = parseInt(positional[4] || '900', 10);
const USE_WEBGPU = positional[5] === '1';
const CLICKS = opts.click || [];
const KEYS = opts.key || [];
const EVALS = opts.eval || [];
const waitAfter = parseInt((opts.waitAfter && opts.waitAfter[0]) || '1500', 10);

const PORT = 9222 + Math.floor(Math.random() * 600);
const url = target.startsWith('http') ? target : 'file://' + path.resolve(target);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp2-prof-'));

const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu-sandbox',
  '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
  ...(USE_WEBGPU ? ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] : []),
  '--hide-scrollbars', '--force-device-scale-factor=1',
  '--window-size=' + W + ',' + H, '--allow-file-access-from-files', '--autoplay-policy=no-user-gesture-required',
  url,
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWsUrl() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
      const pg = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (pg) return pg.webSocketDebuggerUrl;
    } catch (e) {}
    await sleep(250);
  }
  throw new Error('devtools endpoint not reachable');
}

function cdp(ws) {
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  return (method, params) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, (m) => (m.error ? rej(new Error(method + ': ' + JSON.stringify(m.error))) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params: params || {} }));
  });
}

const INJECT = `
(() => {
  window.__logs = [];
  const push = (t, a) => { try { window.__logs.push('[' + t + '] ' + a); } catch (e) {} };
  for (const m of ['log', 'warn', 'error', 'info']) {
    const orig = console[m].bind(console);
    console[m] = (...a) => { push(m.toUpperCase(), a.map(x => x && x.stack ? x.stack : String(x)).join(' ')); orig(...a); };
  }
  window.addEventListener('error', (e) => push('WINDOW-ERROR', e.message + ' @' + e.filename + ':' + e.lineno));
  window.addEventListener('unhandledrejection', (e) => push('UNHANDLED-REJECTION', String(e.reason)));
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
      attrs = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true, antialias: false });
    }
    return origGetContext.call(this, type, attrs);
  };
})();
`;

const VK = {
  KeyL: 76, Digit1: 49, Digit2: 50, Digit3: 51, Digit4: 52,
  Digit5: 53, Digit6: 54, Digit7: 55, Digit8: 56, Digit9: 57,
  KeyW: 87, KeyA: 65, KeyS: 83, KeyD: 68, Space: 32,
};

(async () => {
  const wsUrl = await getWsUrl();
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const send = cdp(ws);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT });
  await send('Page.reload', { ignoreCache: true });

  await sleep(waitMs);

  const actionLog = [];

  for (const sel of CLICKS) {
    const r = await send('Runtime.evaluate', {
      expression: `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return 'MISSING'; el.click(); return 'CLICKED'; })()`,
      returnByValue: true,
    });
    actionLog.push('click ' + sel + ' -> ' + JSON.stringify(r.result && r.result.value));
    await sleep(120);
  }

  for (const k of KEYS) {
    const code = k;
    const vk = VK[code];
    const base = { code, key: code.startsWith('Digit') ? code.slice(5) : (code === 'Space' ? ' ' : code.slice(3)), windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    actionLog.push('key ' + code);
    await sleep(120);
  }

  for (const ex of EVALS) {
    const r = await send('Runtime.evaluate', { expression: ex, returnByValue: true, awaitPromise: true });
    actionLog.push('eval ' + ex + ' -> ' + JSON.stringify(r.result && r.result.value));
  }

  if (CLICKS.length || KEYS.length || EVALS.length) await sleep(waitAfter);

  const probe = await send('Runtime.evaluate', {
    expression: `(() => {
      const cs = [...document.querySelectorAll('canvas')];
      const c = cs[0];
      let nonBlack = null, err = null;
      if (c) {
        try {
          const o = document.createElement('canvas'); o.width = 16; o.height = 9;
          const x = o.getContext('2d'); x.drawImage(c, 0, 0, 16, 9);
          const d = x.getImageData(0, 0, 16, 9).data;
          let mn = 255, mx = 0, sum = 0, n = 0;
          for (let i = 0; i < d.length; i += 4) { const v = (d[i] + d[i+1] + d[i+2]) / 3; mn = Math.min(mn, v); mx = Math.max(mx, v); sum += v; n++; }
          nonBlack = { min: Math.round(mn), max: Math.round(mx), avg: Math.round(sum / n) };
        } catch (e) { err = e.message; }
      }
      const hud = document.querySelector('#hud');
      return JSON.stringify({
        title: document.title,
        canvasCount: cs.length,
        canvas: c ? (c.width + 'x' + c.height) : 'none',
        nonBlack, err,
        hud: hud ? hud.textContent.replace(/\\s+/g, ' ').trim().slice(0, 400) : null,
        buttons: [...document.querySelectorAll('button')].map(b => b.id + ':' + b.textContent.trim() + (b.classList.contains('on') ? '[ON]' : '')),
        logs: (window.__logs || []).slice(0, 20)
      });
    })()`,
    returnByValue: true,
  });

  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('PROBE ' + probe.result.value);
  if (actionLog.length) console.log('ACTIONS ' + JSON.stringify(actionLog));
  console.log('SAVED ' + out + ' ' + fs.statSync(out).size + ' bytes');

  ws.close();
  chrome.kill('SIGKILL');
  fs.rmSync(profile, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.error('ERR ' + e.message); chrome.kill('SIGKILL'); process.exit(1); });
