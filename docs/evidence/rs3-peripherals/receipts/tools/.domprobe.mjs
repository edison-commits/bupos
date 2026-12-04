import { chromium, request as pwrequest } from 'playwright';
const OWNER = { email: "owner@bupos-sandbox.test", password: "Sandbox!Owner1" };
const ORIGIN = "http://localhost:3102";
const api = await pwrequest.newContext({ baseURL: ORIGIN });
let login;
for (let i=0;i<10;i++){ login = await api.post("/api/auth/login",{headers:{Origin:ORIGIN},data:OWNER}); if(login.ok())break; await new Promise(r=>setTimeout(r,25000)); }
if(!login.ok()){console.log('LOGIN FAIL',login.status());process.exit(1)}
const mint = await api.get("/api/register-terminal-link",{headers:{Origin:ORIGIN}});
const { path: regPath } = await mint.json();
console.log('PATH', regPath);
const browser = await chromium.launch();

async function sellOutline(base, tag) {
  const ctx = await browser.newContext({ viewport:{width:1280,height:720} });
  const page = await ctx.newPage();
  const url = base + regPath;
  await page.goto(url);
  await page.getByTestId("clock-in-name").filter({hasText:"Casey C"}).first().click();
  await page.waitForURL(/\/register/);
  await page.getByTestId("register-shell").waitFor();
  await page.getByTestId("scan-box").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);
  const outline = await page.evaluate(() => {
    const els=[...document.querySelectorAll('body *')].filter(e=>{
      const r=e.getBoundingClientRect(); if(r.width<2||r.height<2)return false;
      const cs=getComputedStyle(e); if(cs.visibility==='hidden'||cs.display==='none')return false; return true;});
    return els.map(e=>{const r=e.getBoundingClientRect();
      return `${e.tagName}.${(e.className&&e.className.baseVal===undefined?String(e.className):'').split(' ').filter(c=>c.startsWith('bp-')).join('.')}#${e.dataset?.testid??''}@${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} txt=${(e.childNodes.length===1&&e.textContent||'').slice(0,40).replace(/\s+/g,' ')}`;});
  });
  console.log('=== SELL', tag); console.log(outline.join('\n'));
  await page.screenshot({ path: `.probe-sell-${tag}.png` });
  await ctx.close();
}
async function labProbe(base, tag) {
  const ctx = await browser.newContext({ viewport:{width:1280,height:720} });
  const page = await ctx.newPage();
  await page.goto(base+"/register/astryx-lab");
  await page.getByTestId("lab-root").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  const info = await page.evaluate(() => {
    const hits=[];
    for(const e of document.elementsFromPoint(200,398).concat(document.elementsFromPoint(240,398))){
      const r=e.getBoundingClientRect();
      hits.push(`${e.tagName}.${String(e.className).split(' ').filter(c=>c.startsWith('bp-')).join('.')}#${e.dataset?.testid??''}@${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} txt=${(e.textContent||'').slice(0,80).replace(/\s+/g,' ')}`);
    }
    return [...new Set(hits)];
  });
  console.log('=== LAB', tag); console.log(info.join('\n'));
  await ctx.close();
}
const query = process.argv[2] ?? '3102,3103';
for (const port of query.split(',')) {
  const base=`http://localhost:${port}`;
  try { await sellOutline(base, port); await labProbe(base, port); }
  catch(e){ console.log('PROBE FAIL',port,String(e).slice(0,300)); }
}
await browser.close();
