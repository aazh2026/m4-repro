#!/usr/bin/env node
/**
 * shot.js — CDP 截图（支持 WebGL / WebGPU canvas）
 *
 * 关键：截图前注入一段补丁，给 getContext('webgl'|'webgl2'|'webgpu') 强制加
 * preserveDrawingBuffer:true —— 否则合成后绘制缓冲被清空，回读与截图全黑。
 * 该补丁只作用于截图进程，M4 生成的交付文件保持原样（单轮直出，不人工修补）。
 *
 * 用法: node shot.js <file-or-url> <out.png> [waitMs] [width] [height]
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const target = process.argv[2];
const out = process.argv[3] || '/tmp/shot.png';
const waitMs = parseInt(process.argv[4] || '6000', 10);
const W = parseInt(process.argv[5] || '1600', 10);
const H = parseInt(process.argv[6] || '900', 10);
// 可选第 7 参数：webgpu=1 时给 Chrome 打开 WebGPU(SwiftShader) 支持，用于案例 07
const USE_WEBGPU = process.argv[7] === '1';
const PORT = 9222 + Math.floor(Math.random() * 600);

const url = target.startsWith('http') ? target : 'file://' + path.resolve(target);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-prof-'));

const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu-sandbox',
  '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
  ...(USE_WEBGPU ? ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] : []),
  '--hide-scrollbars', '--force-device-scale-factor=1',
  '--window-size=' + W + ',' + H, '--allow-file-access-from-files', '--autoplay-policy=no-user-gesture-required',
  url
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getWsUrl() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
      const pg = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (pg) return pg.webSocketDebuggerUrl;
    } catch (e) {}
    await sleep(250);
  }
  throw new Error('devtools endpoint not reachable');
}

function cdp(ws) {
  let id = 0; const pending = new Map();
  ws.addEventListener('message', ev => {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  return (method, params) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, m => m.error ? rej(new Error(method + ': ' + JSON.stringify(m.error))) : res(m.result));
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
  window.addEventListener('error', e => push('WINDOW-ERROR', e.message + ' @' + e.filename + ':' + e.lineno));
  window.addEventListener('unhandledrejection', e => push('UNHANDLED-REJECTION', String(e.reason)));

  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
      attrs = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true, antialias: false });
    }
    return origGetContext.call(this, type, attrs);
  };
})();
`;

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
      return JSON.stringify({
        title: document.title,
        webgpu: !!navigator.gpu,
        canvasCount: cs.length,
        canvas: c ? (c.width + 'x' + c.height) : 'none',
        nonBlack, err,
        logs: (window.__logs || []).slice(0, 20)
      });
    })()`,
    returnByValue: true
  });

  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('PROBE ' + probe.result.value);
  console.log('SAVED ' + out + ' ' + fs.statSync(out).size + ' bytes');
  ws.close(); chrome.kill();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
  process.exit(0);
})().catch(e => { console.error('FAIL ' + e.message); try { chrome.kill(); } catch (x) {} process.exit(1); });
