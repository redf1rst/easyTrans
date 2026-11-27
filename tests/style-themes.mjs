import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { qaDir } from './_browser.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const out=process.env.QY_STYLE_QA_OUT ? path.resolve(process.env.QY_STYLE_QA_OUT) : qaDir('style-1.4.9');
const incident='https://www.githubstatus.com/incidents/qn8mfv6q5hlx';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export class Cdp {
  constructor(ws){this.ws=ws;this.id=0;this.pending=new Map();ws.addEventListener('message',e=>{const m=JSON.parse(e.data),p=this.pending.get(m.id);if(p){this.pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result)}})}
  static async connect(url){const ws=new WebSocket(url);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});return new Cdp(ws)}
  send(method,params={}){return new Promise((resolve,reject)=>{const id=++this.id;this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}))})}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
}
async function until(fn,label){for(let i=0;i<150;i++){const result=await fn();if(result)return result;await sleep(100)}throw new Error('Timed out: '+label)}
function findChromium(){
  if(process.env.QY_CHROME && fs.existsSync(process.env.QY_CHROME))return process.env.QY_CHROME;
  for(const base of [path.join(os.homedir(),'AppData/Local/ms-playwright'),path.join(os.homedir(),'.cache/ms-playwright')]){
    if(!fs.existsSync(base))continue;
    const dirs=fs.readdirSync(base).filter(n=>/^chromium-\d+$/.test(n)).sort((a,b)=>Number(b.split('-')[1])-Number(a.split('-')[1]));
    for(const dir of dirs)for(const rel of ['chrome-win64/chrome.exe','chrome-win/chrome.exe','chrome-linux64/chrome','chrome-linux/chrome']){
      const candidate=path.join(base,dir,rel);if(fs.existsSync(candidate))return candidate;
    }
  }
  throw new Error('Chromium not found: set QY_CHROME to an extension-capable Chromium executable');
}
export async function run({live=false,screenshots=live}={}) {
  fs.mkdirSync(out,{recursive:true});
  const report={source:incident,mode:live?'live':'sampled-source-replay',started:new Date().toISOString(),checks:[],measurements:[],screenshots:[],notes:['Dark media is emulated. The source website has a fixed light surface; an additional controlled dark host surface verifies actual dark backgrounds without removing original reset rules.','Translations are deterministic Chinese text rendered by the production renderer; no translation provider calls are made. CSS is injected via chrome.scripting.insertCSS with origin USER.']};
  const check=(name,passed,detail)=>{report.checks.push({name,passed:Boolean(passed),...(passed?{}:{detail})});if(!passed)console.error('FAIL',name,detail??'')};
  let server,chrome,cdp,worker;
  try {
    if(live){
      const response=await fetch(incident),html=await response.text();check('actual incident HTTP 200',response.status===200);fs.writeFileSync(path.join(out,'incident.html'),html);
      const sources=[];
      for(const [i,m] of [...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/g)].entries()){
        const url=new URL(m[0].match(/href=["']([^"']+)/)[1],incident).href,r=await fetch(url),text=await r.text();check('actual source CSS '+i+' HTTP 200',r.status===200);fs.writeFileSync(path.join(out,`source-${i}.css`),text);sources.push({url,file:`source-${i}.css`,bytes:Buffer.byteLength(text),sha256:crypto.createHash('sha256').update(text).digest('hex')});
      }
      fs.writeFileSync(path.join(out,'source-manifest.json'),JSON.stringify({url:incident,fetched:new Date().toISOString(),htmlBytes:Buffer.byteLength(html),sources},null,2)+'\n');
    }
    let pageUrl=incident;
    if(!live){
      let html=fs.readFileSync(path.join(out,'incident.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<base\b[^>]*>/gi,'');
      let i=0;html=html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/g,()=>`<style>${fs.readFileSync(path.join(out,`source-${i++}.css`),'utf8')}</style>`);
      server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html)});await new Promise(r=>server.listen(0,'127.0.0.1',r));pageUrl=`http://127.0.0.1:${server.address().port}/incident`;
    }
    const profile=fs.mkdtempSync(path.join(os.tmpdir(),'qy-style-'));
    chrome=spawn(findChromium(),['--headless=new','--no-first-run','--no-default-browser-check','--disable-gpu','--remote-debugging-port=0',`--user-data-dir=${profile}`,`--load-extension=${root}`,`--disable-extensions-except=${root}`,'about:blank'],{stdio:'ignore'});
    const discovery=path.join(profile,'DevToolsActivePort');await until(()=>fs.existsSync(discovery),'Chromium port discovery');const port=Number(fs.readFileSync(discovery,'utf8').split(/\r?\n/)[0]);report.dynamicPort=port;
    const list=()=>fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json());
    const target=await until(async()=> (await list()).find(t=>t.type==='service_worker'&&t.url.endsWith('/src/background/service-worker.js')),'Qingyi worker');
    worker=await Cdp.connect(target.webSocketDebuggerUrl);await worker.send('Runtime.enable');
    cdp=await Cdp.connect((await list()).find(t=>t.type==='page').webSocketDebuggerUrl);await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Page.setBypassCSP',{enabled:true});
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:1280,height:1000,deviceScaleFactor:1,mobile:false});await cdp.send('Page.navigate',{url:pageUrl});
    await until(()=>cdp.eval(`Boolean(document.querySelector('.incident-name') && document.querySelectorAll('.update-body').length>10)`),'real incident DOM');await sleep(1200);
    report.page=await cdp.eval(`({url:location.href,title:document.title,bodyCount:document.querySelectorAll('.update-body').length,styleSheets:[...document.styleSheets].map(s=>s.href)})`);
    const tabId=await worker.eval(`(async()=> (await chrome.tabs.query({})).find(t=>t.url===${JSON.stringify(pageUrl)}).id)()`);
    const before=fs.readFileSync(path.join(out,'content-before.css'),'utf8'),after=fs.readFileSync(path.join(root,'src/styles/content.css'),'utf8');
    const inject=async css=>worker.eval(`chrome.scripting.insertCSS({target:{tabId:${tabId}},css:${JSON.stringify(css)},origin:'USER'})`);
    const remove=async css=>worker.eval(`chrome.scripting.removeCSS({target:{tabId:${tabId}},css:${JSON.stringify(css)},origin:'USER'})`);
    await remove(after);await remove(before);
    const color='data:text/javascript;base64,'+Buffer.from(fs.readFileSync(path.join(root,'src/common/color.js'))).toString('base64');
    const source=fs.readFileSync(path.join(root,'src/content/renderer.js'),'utf8').replace("'../common/color.js'",JSON.stringify(color));
    const module='data:text/javascript;base64,'+Buffer.from(source).toString('base64');
    await cdp.eval(`(async()=>{window.styleErrors=[];addEventListener('error',e=>styleErrors.push(e.message));const {createRenderer}=await import(${JSON.stringify(module)});window.r=createRenderer();window.es=[document.querySelector('.incident-name'),document.querySelector('.subheader a'),...document.querySelectorAll('.update-body')];window.originals=es.map(e=>e.innerHTML);for(const [i,e] of es.entries())r.showTranslation(e,'qa-'+i,i===1?'代码托管平台':'这是实际事故页面的中文译文：服务已恢复正常，我们将继续监控以确保稳定。',i===1);window.translationNodes=es.map(e=>e.querySelector(':scope > .qy-tr'));r.setActive(true);document.querySelector('.page-title').scrollIntoView();return es.length})()`);
    const measure=()=>cdp.eval(`es.map((e,i)=>{const n=e.querySelector(':scope > .qy-tr'),s=getComputedStyle(n),src=e.querySelector(':scope > .qy-src');return{i,inline:n.classList.contains('is-inline'),display:s.display,border:s.border,borderStyle:s.borderTopStyle,borderWidth:s.borderTopWidth,leftStyle:s.borderLeftStyle,leftWidth:s.borderLeftWidth,background:s.backgroundColor,decoration:s.textDecorationLine,padding:s.padding,sourceDisplay:src&&getComputedStyle(src).display,nodeStable:n===translationNodes[i],accent:s.getPropertyValue('--qy-accent-soft'),wash:s.getPropertyValue('--qy-accent-wash'),text:n.textContent}})`);
    const shot=async name=>{if(!screenshots)return;await cdp.eval(`document.querySelector('.page-title').scrollIntoView()`);const s=await cdp.send('Page.captureScreenshot',{format:'png'});const filename=`${name}.png`;fs.writeFileSync(path.join(out,filename),Buffer.from(s.data,'base64'));report.screenshots.push(filename)};
    await inject(before);
    for(const theme of ['dashed','highlight','blockquote']){
      await cdp.eval(`r.setTheme('${theme}')`);await sleep(100);const rows=await measure();report.measurements.push({phase:'before',scheme:'light',theme,rows});check('baseline reproduces missing '+theme,rows.every(m=>m.borderWidth==='0px'&&m.leftWidth==='0px'&&m.background==='rgba(0, 0, 0, 0)'));await shot('before-light-'+theme);
    }
    await remove(before);await inject(after);
    for(const scheme of ['light','dark']){
      await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:scheme},{name:'prefers-reduced-motion',value:'reduce'}]});
      await cdp.eval(`document.querySelector('#qa-dark-surface')?.remove();if('${scheme}'==='dark'){const s=document.createElement('style');s.id='qa-dark-surface';s.textContent='html,body,.layout-content{background:#0d1117!important;color:#e6edf3!important}.color-primary,.color-secondary,.update-body,.update-title,.subheader{color:#e6edf3!important}';document.head.append(s)}`);
      for(const theme of ['underline','dashed','highlight','blockquote','plain','blur']){
        await cdp.eval(`r.setMode('bilingual');r.setTheme('${theme}')`);const rows=await measure();report.measurements.push({phase:'after',scheme,theme,rows});
        for(const inline of [false,true]){
          const group=rows.filter(m=>m.inline===inline),label=`${scheme}/${theme}/${inline?'inline':'block'}`;
          check(label+' visible and stable',group.length>0&&group.every(m=>m.nodeStable&&m.display===(inline?'inline':'block')&&m.sourceDisplay!=='none'));
          if(theme==='underline')check(label+' underline',group.every(m=>m.decoration==='underline'&&m.borderWidth==='0px'&&m.background==='rgba(0, 0, 0, 0)'));
          if(theme==='dashed')check(label+' dashed border',group.every(m=>m.borderStyle==='dashed'&&m.borderWidth==='1px'&&m.leftWidth==='1px'));
          if(theme==='highlight')check(label+' highlight',group.every(m=>m.background===(scheme==='dark'?'rgba(255, 214, 10, 0.18)':'rgba(255, 214, 10, 0.26)')&&m.borderWidth==='0px'));
          if(theme==='blockquote')check(label+' quote accent and wash',group.every(m=>m.leftStyle==='solid'&&m.leftWidth==='3px'&&m.background!=='rgba(0, 0, 0, 0)'));
          if(theme==='plain'||theme==='blur')check(label+' clean decoration',group.every(m=>m.borderWidth==='0px'&&m.leftWidth==='0px'&&m.background==='rgba(0, 0, 0, 0)'&&m.decoration==='none'));
        }
        if(theme==='blur')check(scheme+' blur source retained',await cdp.eval(`getComputedStyle(es[2].querySelector('.qy-src')).filter==='blur(3.4px)'`));
        await shot('after-'+scheme+'-'+theme);
        await cdp.eval(`r.setMode('translationOnly')`);const only=await measure();report.measurements.push({phase:'only',scheme,theme,rows:only});
        for(const inline of [false,true])check(`${scheme}/${theme}/${inline?'inline':'block'} only clean`,only.filter(m=>m.inline===inline).every(m=>m.sourceDisplay==='none'&&m.borderWidth==='0px'&&m.leftWidth==='0px'&&m.background==='rgba(0, 0, 0, 0)'&&m.decoration==='none'&&m.padding==='0px'&&m.nodeStable));
        if(theme==='blockquote')await shot('only-'+scheme+'-blockquote');
      }
    }
    await cdp.eval(`r.setMode('bilingual');r.setTheme('blockquote');const host=document.createElement('div');host.id='qa-shadow';document.body.append(host);const shadow=host.attachShadow({mode:'open'});shadow.innerHTML='<style>span{border:0;background:transparent}</style><p>Shadow source</p>';window.shadowEl=shadow.querySelector('p');r.setStyleText(${JSON.stringify(after)});r.showTranslation(shadowEl,'shadow','影子树译文',true);window.shadowHost=host`);
    check('shadow quote survives reset',await cdp.eval(`(()=>{const s=getComputedStyle(shadowEl.querySelector('.qy-tr'));return s.borderLeftWidth==='3px'&&s.backgroundColor!=='rgba(0, 0, 0, 0)'})()`));
    await cdp.eval(`r.setTheme('highlight')`);check('shadow hot switch follows host',await cdp.eval(`getComputedStyle(shadowEl.querySelector('.qy-tr')).backgroundColor==='rgba(255, 214, 10, 0.18)'`));
    await cdp.eval(`r.setMode('translationOnly')`);check('shadow inline only clean',await cdp.eval(`(()=>{const s=getComputedStyle(shadowEl.querySelector('.qy-tr'));return s.borderLeftWidth==='0px'&&s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.padding==='0px'})()`));
    await cdp.eval(`r.setMode('bilingual');r.setTheme('blockquote');r.showLoading(es[2],'qa-loading')`);check('loading stays undecorated',await cdp.eval(`(()=>{const s=getComputedStyle(es[2].querySelector('.qy-tr'));return s.height==='0px'&&s.borderLeftWidth==='0px'&&s.backgroundColor==='rgba(0, 0, 0, 0)'})()`));
    await cdp.eval(`r.showError(es[2],'qa-loading',new Error('test'))`);check('error preserves dashed red border and wash',await cdp.eval(`(()=>{const s=getComputedStyle(es[2].querySelector('.qy-tr'));return s.borderTopStyle==='dashed'&&s.backgroundColor!=='rgba(0, 0, 0, 0)'})()`));
    await cdp.eval(`r.clearAll()`);check('restore preserves original real DOM',await cdp.eval(`es.every((e,i)=>e.innerHTML===originals[i])`));check('no runtime errors',await cdp.eval(`styleErrors.length===0`));
  } catch(error){report.fatal=error.stack;check('runner completes',false,error.stack)} finally {
    report.summary={passed:report.checks.filter(c=>c.passed).length,failed:report.checks.filter(c=>!c.passed).length,total:report.checks.length};report.finished=new Date().toISOString();
    fs.writeFileSync(path.join(out,live?'report.json':'test-report.json'),JSON.stringify(report,null,2)+'\n');cdp?.ws.close();worker?.ws.close();await new Promise(r=>server?server.close(r):r());
    if(chrome?.pid)try{execFileSync('taskkill',['/PID',String(chrome.pid),'/T','/F'],{stdio:'ignore'})}catch{}
  }
  console.log(JSON.stringify({mode:report.mode,...report.summary,fatal:report.fatal}));return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const r=await run();if(r.summary.failed)process.exitCode=1}
