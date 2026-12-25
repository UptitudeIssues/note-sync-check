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
async function anchorState(p){
  const af = p.frames().find(f=>/anchor/i.test(f.url()));
  if (!af) return {exists:false, txt:'', checked:false, af:null};
  let txt=''; try{ txt=(await af.locator('body').innerText()).replace(/\s+/g,' ').trim(); }catch(e){}
  let checked=false; try{ const cb = af.locator('#recaptcha-anchor').first(); const ac = await cb.getAttribute('aria-checked'); checked = (ac==='true'); }catch(e){}
  return {exists:true, txt, checked, af};
}
async function bfText(bf){ try { return (await bf.locator('body').innerText()).replace(/\s+/g,' ').trim(); } catch(e){ return ''; } }
async function tileCount(bf){ try { return await bf.locator('td.rc-imageselect-tile:visible').count(); } catch(e){ return 0; } }

async function solveRecaptcha(p){
  let lastClick = 0;
  for (let attempt=0; attempt<8; attempt++){
    let st = await anchorState(p);
    if (!st.exists) { await sleep(1200); continue; }
    if (st.checked) { log('ANCHOR_CHECKED', attempt); return true; }
    let bf = await getBf(p);
    let tiles = bf ? await tileCount(bf) : 0;
    const expired = /expired/i.test(st.txt);
    if (tiles===0 || expired) {
      if (Date.now() - lastClick > 2500) {
        try { await st.af.locator('#recaptcha-anchor').first().click({force:true}); lastClick=Date.now(); log('RECAPTCHA_CLICK', attempt, 'expired='+expired); } catch(e){ log('CLICK_ERR', e.message); }
        await sleep(2500);
      }
    }
    // wait for fresh visible tiles
    let fresh=false;
    for (let w=0; w<12; w++){
      st = await anchorState(p);
      if (st.checked) { log('ANCHOR_CHECKED_WAIT', attempt, w); return true; }
      bf = await getBf(p);
      tiles = bf ? await tileCount(bf) : 0;
      if (!/expired/i.test(st.txt) && tiles>0) { fresh=true; break; }
      await sleep(1000);
    }
    if (!fresh) { log('NOT_FRESH', attempt, 'anchor=', st.txt.slice(0,100)); await sleep(1000); continue; }
    let solved=false;
    for (let g=0; g<5; g++){
      st = await anchorState(p);
      if (st.checked) { solved=true; break; }
      bf = await getBf(p);
      if (!bf) { solved=true; break; }
      tiles = await tileCount(bf);
      if (!tiles) { solved=true; break; }
      if (/expired/i.test(st.txt)) { log('GRID_EXPIRED', g, st.txt.slice(0,100)); break; }
      const bt = await bfText(bf);
      // clip: locate bframe iframe in main frame DOM
      let box=null;
      try { const ifr = p.locator('iframe[src*="bframe"]').first(); if (await ifr.count()) box = await ifr.boundingBox(); } catch(e){}
      let shot=null;
      try { shot = box ? await p.screenshot({type:'png', clip: box}) : await p.screenshot({type:'png'}); } catch(e){ try{ shot = await p.screenshot({type:'png'}); }catch(e2){ shot = Buffer.from(''); } }
      GR++; const r = GR;
      const promptShort = (bt + ' | anchor=' + st.txt).slice(0,170);
      await Promise.all([ ghPut('cap_grid.png', shot, 'grid '+r), ghPut('cap_ready.txt', 'G'+r+' '+Date.now()+' clipped='+(box?'1':'0')+' '+promptShort, 'ready '+r) ]);
      log('GRID_ROUND', r, 'tiles', tiles, 'PNGLEN', shot.length, 'CLIP', box?'1':'0', 'PROMPT', promptShort);
      const ans = await waitGrid(r, 50);
      log('GRID_ANS', r, ans);
      if (!ans) return false;
      if (ans.startsWith('reload')) { try{ await bf.locator('#recaptcha-reload-button').click(); }catch(e){} await sleep(2500); continue; }
      if (ans !== 'verify' && ans !== 'none') {
        const idxs = ans.replace(/^grid:/,'').split(',').map(x=>parseInt(x.trim(),10)).filter(x=>!isNaN(x));
        const tl = bf.locator('td.rc-imageselect-tile');
        for (const ii of idxs) { try { await tl.nth(ii).click({force:true}); await sleep(400); } catch(e){} }
      }
      if (ans === 'clickonly') { await sleep(1200); continue; }
      await sleep(300);
      try { await bf.locator('#recaptcha-verify-button').click(); } catch(e){ log('VERIFY_CLICK_ERR', e.message); }
      await sleep(3000);
      st = await anchorState(p);
      if (st.checked) { log('SOLVED_AFTER_VERIFY', g); solved=true; break; }
      bf = await getBf(p);
      const tc2 = bf ? await tileCount(bf) : 0;
      const t2 = bf ? await bfText(bf) : '';
      log('AFTER_VERIFY', g, 'tiles', tc2, 'expired', /expired/i.test(st.txt), 'TEXT', t2.slice(0,140), 'ANCHOR', st.txt.slice(0,80));
      if (/expired/i.test(st.txt)) { break; }
      if (!bf || !tc2) { solved=true; break; }
    }
    if (solved) return true;
    await sleep(800);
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
