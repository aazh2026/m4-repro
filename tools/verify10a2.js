const { spawn } = require('child_process');
const fs = require('fs');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TARGET = process.argv[2];
const OUTDIR = process.argv[3] || '/tmp/10a2';
fs.mkdirSync(OUTDIR, { recursive: true });
const PORT = 9334;
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const chrome = spawn(CHROME, ['--headless=new','--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle',
    '--remote-debugging-port=' + PORT, '--window-size=1600,900',
    '--user-data-dir=/tmp/cdp-10a2-profile', 'file://' + process.cwd() + '/' + TARGET], { stdio: 'ignore' });
  await sleep(4000);
  const list = await new Promise(res => {
    require('http').get({host:'127.0.0.1',port:PORT,path:'/json/list'}, r => { let b=''; r.on('data',d=>b+=d); r.on('end',()=>{try{res(JSON.parse(b))}catch(e){res([])}}); }).on('error',()=>res([]));
  });
  const page = list.find(t => t.type === 'page');
  if (!page) { console.log('NO PAGE'); chrome.kill(); process.exit(1); }
  const WebSocket = require('ws');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate:false, maxPayload: 256*1024*1024 });
  let id=0; const pending=new Map(); const logs=[];
  ws.on('message', m => { const msg=JSON.parse(m);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
    if (msg.method==='Runtime.exceptionThrown') logs.push('EXC ' + (msg.params.exceptionDetails||{}).text);
    if (msg.method==='Log.entryAdded' && msg.params.entry.level==='error') logs.push('LOG ' + msg.params.entry.text);
  });
  await new Promise(r => ws.on('open', r));
  const send = (method, params={}) => new Promise(r => { const i=++id; pending.set(i,r); ws.send(JSON.stringify({id:i,method,params})); });
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  const ev = async e => { const r = await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});
    if (r.exceptionDetails) return 'EXC:'+r.exceptionDetails.text; return r.result && r.result.value; };
  const shot = async n => { const r = await send('Page.captureScreenshot',{format:'png'}); fs.writeFileSync(OUTDIR+'/'+n, Buffer.from(r.data,'base64')); };
  const read = async label => { const t = await ev('JSON.stringify(window.__t||{})'); console.log(label + ' -> ' + t); return t; };
  await sleep(3000);

  // 1) 碎壳段：滚到 #shatter 元素中部
  await ev("var el=document.querySelector('#shatter'); window.scrollTo(0, el.offsetTop + el.offsetHeight*0.35);");
  await sleep(3500);
  await read('shatter-mid');
  await shot('01-shatter-mid.png');

  // 2) 滚到购买段底部，点 + 加数量，再点加入购物袋
  await ev("var b=document.querySelector('#buy'); window.scrollTo(0, b.offsetTop + b.offsetHeight*0.55);");
  await sleep(3000);
  await shot('02-buy-before.png');
  await read('buy-before');

  const plusInfo = await ev("JSON.stringify([...document.querySelectorAll('#buy button')].map((b,i)=>({i,t:b.textContent.trim().slice(0,12)})).slice(0,14))");
  console.log('BUTTONS ' + plusInfo);

  // 点所有 + 按钮各 2 次
  const plusCount = await ev("document.querySelectorAll('#buy button').length");
  console.log('buy button count = ' + plusCount);
  for (let i=0;i<12;i++){
    await ev("var bs=[...document.querySelectorAll('#buy button')]; var p=bs.filter(function(b){return b.textContent.trim()==='+'})[0]; if(p) p.click();");
  }
  await sleep(1200);
  await read('after-plus');

  await ev("var bs=[...document.querySelectorAll('#buy button')]; var a=bs.filter(function(b){return b.textContent.indexOf('加入购物袋')>=0})[0]; if(a) a.click();");
  await sleep(1800);
  await read('after-add');
  await shot('03-buy-after.png');

  console.log('=== LOGS ===');
  console.log(logs.length ? logs.slice(0,12).join('\n') : '(无 JS 错误)');
  ws.close(); chrome.kill(); process.exit(0);
})();