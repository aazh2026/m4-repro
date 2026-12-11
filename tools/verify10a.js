const { spawn } = require('child_process');
const fs = require('fs');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TARGET = process.argv[2];
const OUTDIR = process.argv[3] || '/tmp/10a';
fs.mkdirSync(OUTDIR, { recursive: true });
const PORT = 9333;

function cdpTargets(cb) {
  const http = require('http');
  http.get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, res => {
    let b = '';
    res.on('data', d => b += d);
    res.on('end', () => { try { cb(JSON.parse(b)); } catch (e) { cb([]); } });
  }).on('error', () => cb([]));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu-sandbox', '--no-sandbox',
    '--enable-unsafe-swiftshader', '--use-gl=angle',
    '--remote-debugging-port=' + PORT,
    '--window-size=1600,900',
    '--user-data-dir=/tmp/cdp-10a-profile',
    'file://' + process.cwd() + '/' + TARGET
  ], { stdio: 'ignore' });
  await sleep(4000);
  const list = await new Promise(r => cdpTargets(r));
  const page = list.find(t => t.type === 'page');
  if (!page) { console.log('NO PAGE'); chrome.kill(); process.exit(1); }
  const WebSocket = require('ws');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 256*1024*1024 });
  let id = 0; const pending = new Map();
  const logs = [];
  ws.on('message', m => {
    const msg = JSON.parse(m);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
    if (msg.method === 'Runtime.consoleAPICalled') logs.push('CONSOLE ' + (msg.params.args||[]).map(a=>a.value).join(' '));
    if (msg.method === 'Runtime.exceptionThrown') logs.push('EXC ' + (msg.params.exceptionDetails||{}).text);
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') logs.push('LOG ' + msg.params.entry.text);
  });
  await new Promise(r => ws.on('open', r));
  const send = (method, params={}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({id:i, method, params})); });
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return 'EXC:' + r.exceptionDetails.text;
    return r.result && r.result.value;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(OUTDIR + '/' + name, Buffer.from(r.data, 'base64'));
  };
  await sleep(3000);

  const steps = [
    { name: '01-hero', scroll: 0, wait: 2500 },
    { name: '02-crack-mid', scroll: 'doc*0.25', wait: 2500 },
    { name: '03-crack-full', scroll: 'doc*0.42', wait: 2500 },
    { name: '04-shatter', scroll: 'doc*0.55', wait: 2500 },
    { name: '05-pot', scroll: 'doc*0.72', wait: 2500 },
    { name: '06-buy', scroll: 'doc*0.95', wait: 2500 }
  ];
  const readings = [];
  for (const s of steps) {
    if (typeof s.scroll === 'string') {
      await evalJs('window.scrollTo(0, document.documentElement.scrollHeight*' + s.scroll.slice(4) + ')');
    } else {
      await evalJs('window.scrollTo(0,' + s.scroll + ')');
    }
    await sleep(s.wait);
    const t = await evalJs('JSON.stringify(window.__t||{})');
    readings.push(s.name + ' -> ' + t);
    await shot(s.name + '.png');
  }
  console.log('=== READINGS ===');
  readings.forEach(r => console.log(r));
  console.log('=== LOGS ===');
  console.log(logs.length ? logs.slice(0,15).join('\n') : '(无 JS 错误)');
  ws.close(); chrome.kill();
  process.exit(0);
})();