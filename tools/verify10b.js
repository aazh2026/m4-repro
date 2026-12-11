#!/usr/bin/env node
/**
 * verify10b.js — 案例 10b《滚蛋》3D 游戏运行时验收
 *
 * 自己重跑，不信子会话自述。验收项：
 *   1) 初始态：第 1 关 / 阈值 60 / state
 *   2) 计时器真递减
 *   3) 惯性：按键 → 速度上升；松键 → 速度衰减但不归零；静置 → 归零
 *   4) 碰撞：撞锅 → 裂纹值增加
 *   5) 过关：裂纹达标 → state='clear' → 点「下一关」→ 第 2 关阈值 80
 *   6) 四关阈值递进 60 / 80 / 100 / 120，关卡名不同
 *   7) 失败 → 点「重开本关」→ 裂纹归零回到 play
 *   8) HUD 数值与页面读数一致
 *   9) 零 JS 报错
 *
 * 用法: node tools/verify10b.js <相对路径> <输出目录>
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TARGET = process.argv[2] || 'demos/10-tea-egg-game/index.html';
const OUTDIR = process.argv[3] || '/tmp/10b-shots';
fs.mkdirSync(OUTDIR, { recursive: true });

const PORT = 9401 + Math.floor(Math.random() * 300);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(...a);

(async () => {
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle',
    '--remote-debugging-port=' + PORT, '--window-size=1600,900',
    '--user-data-dir=/tmp/cdp-10b-profile-' + PORT,
    'file://' + path.resolve(TARGET)
  ], { stdio: 'ignore' });

  await sleep(4500);
  const list = await new Promise(res => {
    require('http').get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, r => {
      let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res([]); } });
    }).on('error', () => res([]));
  });
  const page = list.find(t => t.type === 'page');
  if (!page) { log('NO PAGE'); chrome.kill(); process.exit(1); }

  const WebSocket = require('ws');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
  let id = 0; const pending = new Map(); const errors = [];
  ws.on('message', m => {
    const msg = JSON.parse(m);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') errors.push('EXC ' + ((msg.params.exceptionDetails || {}).exception || {}).description || (msg.params.exceptionDetails || {}).text);
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') errors.push('LOG ' + msg.params.entry.text);
  });
  await new Promise(r => ws.on('open', r));
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');

  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return 'EXC:' + (r.exceptionDetails.exception || {}).description;
    return r.result && r.result.value;
  };
  const shot = async n => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUTDIR, n), Buffer.from(r.data, 'base64'));
    const sz = fs.statSync(path.join(OUTDIR, n)).size;
    log('  [shot] ' + n + ' bytes=' + sz);
  };
  const g = async () => { const t = await ev('JSON.stringify(window.__g||{})'); try { return JSON.parse(t); } catch (e) { return { err: t }; } };
  const hud = async () => {
    const t = await ev("JSON.stringify({lv:$('lv')&&$('lv').textContent,lvname:$('lvname')&&$('lvname').textContent,ck:$('ck')&&$('ck').textContent,need:$('need')&&$('need').textContent,hp:$('hp')&&$('hp').textContent,tm:$('tm')&&$('tm').textContent,sc:$('sc')&&$('sc').textContent,cl:$('cl')&&$('cl').textContent,tip:$('tip')&&$('tip').textContent})");
    try { return JSON.parse(t); } catch (e) { return { err: t }; }
  };
  const key = (k, down) => ev("(function(){var e=new KeyboardEvent('" + (down?'keydown':'keyup') + "',{key:'" + k + "',bubbles:true});window.dispatchEvent(e);return 1})()");

  log('=== 0. 页面全局可访问性 ===');
  log('  ' + await ev("JSON.stringify({intro:typeof window.intro,setLv:typeof window.setLv,crack:typeof window.crack,end:typeof window.end})"));

  log('=== 1. 初始态 ===');
  await sleep(1200);
  const s0 = await g(); const h0 = await hud();
  log('  __g = ' + JSON.stringify(s0));
  log('  hud = ' + JSON.stringify(h0));
  await shot('01-intro.png');

  log('=== 2. 计时器递减（等进入 play）===');
  await sleep(2600);
  const t1 = await g(); await sleep(1500); const t2 = await g();
  log('  time ' + t1.time + ' -> ' + t2.time + '  state=' + t2.state);
  const timerRuns = t2.time < t1.time;

  log('=== 3. 惯性（按住 d 加速 -> 松键衰减 -> 静置归零）===');
  await key('d', true);
  await sleep(320);
  const vAcc = await g();
  await key('d', false);
  await sleep(300);
  const vDec1 = await g();
  await sleep(1800);
  const vDec2 = await g();
  log('  按住后 vx=' + vAcc.vx + ' (x=' + vAcc.x + ')');
  log('  松手 0.3s vx=' + vDec1.vx + '  静置 1.8s vx=' + vDec2.vx);
  const inertiaOk = vAcc.vx > 1 && vDec1.vx > 0 && vDec1.vx < vAcc.vx && Math.abs(vDec2.vx) < 0.6;
  log('  惯性判定 = ' + (inertiaOk ? 'PASS' : 'FAIL'));
  await shot('02-inertia.png');

  log('=== 4. 碰撞攒裂纹（撞锅）===');
  const c0 = (await g()).crack;
  let c1 = c0, tries = 0;
  while (c1 <= c0 + 0.1 && tries < 14) {
    await key('d', true); await key('w', true);
    await sleep(700);
    await key('d', false); await key('w', false);
    await sleep(250);
    c1 = (await g()).crack; tries++;
  }
  const cp = await g();
  log('  crack ' + c0 + ' -> ' + c1 + ' (尝试 ' + tries + ' 次) pos=(' + cp.x.toFixed(2) + ',' + cp.z.toFixed(2) + ') state=' + cp.state);
  const collideOk = c1 > c0;
  await shot('03-collision.png');

  log('=== 5. 过关流程（裂纹达标 -> clear -> 下一关）===');
  // 注意：crack() 有 0.12s 冷却(cd)，同步连打只有第一次生效 —— 必须间隔注入
  for (let i = 0; i < 8; i++) {
    await ev("crack(30,1,'验收注入',0,0)");
    await sleep(260);
    if ((await g()).crack >= 60) break;
  }
  await sleep(700);
  const cl = await g(); const hcl = await hud();
  log('  state=' + cl.state + ' crack=' + cl.crack.toFixed(1) + ' score=' + cl.score.toFixed(1));
  log('  tip = ' + JSON.stringify(hcl.tip));
  await shot('04-clear.png');
  const clearOk = cl.state === 'clear';

  const hasNx = await ev("!!document.getElementById('nx')");
  log('  「下一关」按钮存在 = ' + hasNx);
  if (hasNx) {
    await ev("document.getElementById('nx').click()");
    await sleep(2600);
    const lv2 = await g(); const h2 = await hud();
    log('  -> ' + JSON.stringify(lv2));
    log('  hud = ' + JSON.stringify(h2));
    await shot('05-level2.png');
    log('  第 2 关阈值 80 判定 = ' + (lv2.threshold === 80 ? 'PASS' : 'FAIL'));
  }

  log('=== 6. 四关递进（intro 到每关读阈值/关名/提示）===');
  const lvInfo = [];
  for (let i = 0; i < 4; i++) {
    await ev('intro(' + i + ')');
    await sleep(2300);
    const gg = await g(); const hh = await hud();
    lvInfo.push({ lv: i + 1, threshold: gg.threshold, name: hh.lvname, state: gg.state });
    log('  第 ' + (i+1) + ' 关 threshold=' + gg.threshold + ' name=' + hh.lvname + ' state=' + gg.state);
  }
  await shot('06-level4.png');
  const lvOk = JSON.stringify(lvInfo.map(x => x.threshold)) === JSON.stringify([60,80,100,120])
    && new Set(lvInfo.map(x => x.name)).size === 4;

  log('=== 7. 失败 -> 重开本关 ===');
  await ev("end(0,'验收：模拟失败')");
  await sleep(500);
  const fs1 = await g(); const hfs = await hud();
  log('  state=' + fs1.state + ' tip=' + JSON.stringify(hfs.tip));
  await shot('07-fail.png');
  const hasAg = await ev("!!document.getElementById('ag')");
  log('  「重开本关」按钮存在 = ' + hasAg);
  if (hasAg) {
    await ev("document.getElementById('ag').click()");
    await sleep(900);
    const rs = await g();
    log('  -> ' + JSON.stringify(rs));
    log('  裂纹归零且回到 play = ' + (rs.crack === 0 && rs.state === 'play' ? 'PASS' : 'FAIL'));
  }

  log('=== 8. HUD 与读数一致性 ===');
  const gfin = await g(); const hfin = await hud();
  log('  __g.crack=' + gfin.crack.toFixed(1) + '  hud.ck=' + hfin.ck + '  hud.need=' + hfin.need + '  __g.threshold=' + gfin.threshold);
  const hudOk = String(Math.floor(gfin.crack)) === String(hfin.ck) && String(gfin.threshold) === String(hfin.need);

  log('=== 9. 常驻按钮 ===');
  log('  ' + await ev("JSON.stringify(['retry','home','nx','ag'].map(function(id){var e=document.getElementById(id);return {id:id,exists:!!e,text:e?e.textContent:''}}))"));

  log('');
  log('================ 汇总 ================');
  log('初始关卡/阈值        : ' + (s0.level === 1 && s0.threshold === 60 ? 'PASS' : 'FAIL'));
  log('计时器递减            : ' + (timerRuns ? 'PASS' : 'FAIL'));
  log('惯性(加速/衰减/归零)  : ' + (inertiaOk ? 'PASS' : 'FAIL'));
  log('碰撞攒裂纹            : ' + (collideOk ? 'PASS' : 'FAIL'));
  log('过关 state=clear      : ' + (clearOk ? 'PASS' : 'FAIL'));
  log('四关阈值 60/80/100/120: ' + (lvOk ? 'PASS' : 'FAIL'));
  log('HUD 与读数一致        : ' + (hudOk ? 'PASS' : 'FAIL'));
  log('JS 报错               : ' + (errors.length === 0 ? 'PASS (0)' : 'FAIL (' + errors.length + ') ' + errors.slice(0,3).join(' | ')));
  log('=======================================');

  chrome.kill();
  process.exit(0);
})().catch(e => { console.error('SCRIPT ERROR', e); process.exit(2); });
