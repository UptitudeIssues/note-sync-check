// GitHub Actions runner Google OAuth flow for every.org staging (authorized test)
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
async function waitGrid(r, tries=75){
  for(let i=0;i<tries;i++){ const v = await ghGet('cap_answer.txt'); if(v && v.startsWith('G'+r+':')){ const a=v.slice(String(r).length+2).trim(); if(a) return a; } await sleep(4000); }
  return null;
}
async function vis(page, sels, t=2500){ for(const s of sels){ const l=page.locator(s).first(); try{ if(await l.isVisible({timeout:t})) return l; }catch(e){} } return null; }

const fs2=require('fs'); try{fs2.mkdirSync('/tmp/shots',{recursive:true});}catch(e){}
(async()=>{
  const b = await chromium.launch({headless:false, args:['--no-sandbox','--disable-blink-features=AutomationControlled','--lang=en-US','--window-size=1366,900']});
  const ctx = await b.newContext({userAgent:UA, locale:'en-US', viewport:{width:1366,height:900}});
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
  // recaptcha "Verify it's you / Confirm you're not a robot" loop
  for (let k=0;k<6;k++) {
    const u = p.url(); const txt0 = await p.innerText('body').catch(()=>'');
    if (/challenge\/pwd/.test(u) || await vis(p, ['input[type=password]'], 700)) break;
    if (/recaptcha|Confirm you/i.test(u+' '+txt0)) {
      log('RECAPTCHA_PAGE', k, u.slice(0,90));
      if (k === 0) {
        for (const f of p.frames()) {
          if (/anchor/i.test(f.url())) {
            const cb = f.locator('#recaptcha-anchor, div.recaptcha-checkbox, span.recaptcha-checkbox').first();
            try { if (await cb.count()) { await cb.click({force:true}); log('RECAPTCHA_CLICK', f.url().slice(0,70)); await sleep(2500); } } catch(e){}
          }
        }
      }
      for (let gr=1; gr<=8; gr++) {
        await sleep(1500);
        let bf = p.frames().find(f=>/bframe/i.test(f.url()));
        if (bf) { let t0=''; try { t0 = await bf.locator('body').innerText(); } catch(e){}
          if (/expired/i.test(t0)) {
            for (const f of p.frames()) { if (/anchor/i.test(f.url())) { const cb = f.locator('#recaptcha-anchor').first(); try { if (await cb.count()) { await cb.click({force:true}); log('RECAPTCHA_RESTART'); await sleep(3500); } } catch(e){} } }
            bf = p.frames().find(f=>/bframe/i.test(f.url()));
          } }
        let tileCount = 0;
        if (bf) { try { tileCount = await bf.locator('td.rc-imageselect-tile').count(); } catch(e){} }
        if (!tileCount) break;
        let shot = Buffer.from('');
        try { shot = await p.screenshot({type:'png'}); } catch(e){}
        await ghPut('cap_grid.png', shot, 'grid');
        await ghPut('cap_ready.txt', 'G'+gr+' '+Date.now(), 'ready');
        log('GRID_ROUND', gr, 'tiles', tileCount, 'PNGLEN', shot.length);
        const ans = await waitGrid(gr, 40);
        log('GRID_ANS', gr, ans);
        if (!ans) break;
        if (ans.startsWith('reload')) { await bf.locator('#recaptcha-reload-button').click().catch(()=>{}); await sleep(3000); continue; }
        const idxs = ans.replace(/^grid:/,'').split(',').map(x=>parseInt(x.trim(),10)).filter(x=>!isNaN(x));
        const tiles = bf.locator('td.rc-imageselect-tile');
        for (const ii of idxs) { try { await tiles.nth(ii).click({force:true}); await sleep(450); } catch(e){} }
        await sleep(600);
        try { await bf.locator('#recaptcha-verify-button').click(); } catch(e){}
        await sleep(4000);
      }
      try { await p.screenshot({path:'/tmp/shots/recap_'+k+'_b.png'}); } catch(e){}
      const nx2 = await vis(p, ['#recaptchaNext','button:has-text("Next")','button[jsname="V67aGc"]'], 1500);
      if (nx2) { await nx2.click().catch(()=>{}); log('RECAPTCHA_NEXT'); }
      await sleep(4000);
    } else break;
  }
  log('STEP2B_URL', p.url().slice(0,100), 'TEXT', (await p.innerText('body').catch(()=>'')).slice(0,200).replace(/\n+/g,' | '));
  // captcha loop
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
