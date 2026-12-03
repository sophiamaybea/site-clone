// Read-only portability and browser smoke test. Never deploys.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../sleep-well-creatives');
const prefix='/clones/sleep-well-creatives/';
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const js=fs.readFileSync(path.join(root,'assets/visuals.js'),'utf8');
const required=['webflow.css','visuals.css','webflow.js','visuals.js'];
for(const name of required){
  assert(html.includes('"./assets/'+name+'"'),'Missing scoped link: '+name);
  assert(!html.includes('"/assets/'+name+'"'),'Root-relative link: '+name);
  assert(fs.statSync(path.join(root,'assets',name)).size>0,'Missing local bundle: '+name);
}
const models=[...new Set(js.match(/https:\/\/sleep-well-creatives\.netlify\.app\/models\/[\w.-]+\.glb/g)||[])];
assert.equal(models.length,12,'Model inventory changed: inspect before acceptance');
console.log(JSON.stringify({check:'static',scopedAssets:required.length,models:models.length}));
if(process.argv.includes('--static-only'))process.exit(0);
const {chromium}=require('playwright');
const permitted=new Set(['sleep-well-creatives.com','sleep-well-creatives.netlify.app','cdn.prod.website-files.com','assets.website-files.com','d3e54v103j8qbb.cloudfront.net','www.gstatic.com','unpkg.com','cdn.jsdelivr.net','vz-053c863d-ce1.b-cdn.net']);
const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.glb':'model/gltf-binary','.png':'image/png','.webp':'image/webp'};
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');
  if(!u.pathname.startsWith(prefix)){res.writeHead(404).end();return}
  const f=path.resolve(root,decodeURIComponent(u.pathname.slice(prefix.length))||'index.html');
  if(!f.startsWith(root+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404).end();return}
  res.writeHead(200,{'Content-Type':mime[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(res);
});
(async()=>{
  let browser;const failures=[], frames=new Map();
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const local='http://127.0.0.1:'+server.address().port+prefix+'index.html';
    browser=await chromium.launch({headless:false,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      for(const [name,url] of [['reference','https://sleep-well-creatives.com/'],['nested-clone',local]]){
        const context=await browser.newContext({viewport,deviceScaleFactor:1,hasTouch:viewport.width<500,isMobile:viewport.width<500,serviceWorkers:'block'});
        const page=await context.newPage(),errors=[],blocked=[],requests=new Map();
        await context.route('**/*',route=>{
          const req=route.request(),u=new URL(req.url());
          if(!['GET','HEAD'].includes(req.method())||(!['data:','blob:'].includes(u.protocol)&&u.origin!==new URL(local).origin&&!permitted.has(u.hostname))){blocked.push(u.origin);return route.abort()}
          return route.continue();
        });
        page.on('pageerror',e=>errors.push(e.message.slice(0,200)));
        page.on('response',r=>{if(/\.glb(?:$|\?)/.test(r.url())||r.url().includes('/assets/visuals.js')||r.status()>=400)requests.set(r.url(),r.status())});
        page.on('requestfailed',r=>{if(/\.glb(?:$|\?)/.test(r.url()))requests.set(r.url(),r.failure()?.errorText)});
        try{
          await page.goto(url,{waitUntil:'domcontentloaded',timeout:45000});
          await page.waitForSelector('.preloader__content',{timeout:20000});
          await page.waitForFunction(()=>!!document.querySelector('.webgl-ready'),{},{timeout:45000});
          await page.locator('.preloader__content').click({timeout:10000});
          await page.waitForFunction(()=>{const e=document.querySelector('.preloader');return !e||Number(getComputedStyle(e).opacity)<0.05||getComputedStyle(e).visibility==='hidden'||getComputedStyle(e).display==='none'},{},{timeout:20000});
          const cdp=await context.newCDPSession(page);
          for(const [checkpoint,progress] of [0,.5,1,.5].entries()){
            await page.evaluate(p=>window.scrollTo(0,(document.documentElement.scrollHeight-innerHeight)*p),progress);
            await page.waitForTimeout(1000);
            let capture;
            try{capture=await page.screenshot({timeout:60000,scale:'css'});}
            catch(e){
              const reply=await Promise.race([cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,fromSurface:false}),new Promise((_,reject)=>setTimeout(()=>reject(Error('CDP screenshot timed out')),60000))]);
              capture=Buffer.from(reply.data,'base64');
            }
            assert(capture.length>100,'Empty screenshot');
            const {PNG}=require('pngjs');const png=PNG.sync.read(capture);
            assert.equal(png.width,viewport.width,'Unexpected screenshot width');assert.equal(png.height,viewport.height,'Unexpected screenshot height');
            const key=viewport.width+':'+checkpoint;
            if(name==='reference')frames.set(key,png);
            else {const reference=frames.get(key);assert(reference,'Missing matched reference screenshot');let delta=0,absolute=0;for(let i=0;i<png.data.length;i+=4){let max=0;for(let j=0;j<3;j++){const v=Math.abs(reference.data[i+j]-png.data[i+j]);absolute+=v;max=Math.max(max,v)}if(max>24)delta++}console.log(JSON.stringify({check:'matched-frame',viewport,checkpoint,progress,changedPixels:delta,totalPixels:png.width*png.height,meanAbsoluteRGB: absolute/(png.width*png.height*3)}));}
            const state=await page.evaluate(()=>({scrollY:scrollY,canvas:[...document.querySelectorAll('canvas')].map(c=>({width:c.width,height:c.height}))}));
            console.log(JSON.stringify({name,viewport,progress,state,screenshotBytes:capture.length}));
            assert(state.canvas.some(c=>c.width>0&&c.height>0),'No sized canvas');
          }
          assert.equal(errors.length,0,'Uncaught page errors: '+errors.join('; '));
          for(const model of models)assert.equal(requests.get(model),200,'Model request did not return HTTP 200: '+model);
        }catch(e){failures.push({name,viewport,error:e.message.slice(0,300)})}
        finally{
          console.log(JSON.stringify({name,viewport,modelAndErrorResponses:[...requests],pageErrors:errors,blockedOrigins:[...new Set(blocked)]}));
          await context.close();
        }
      }
    }
  }finally{if(browser)await browser.close();server.close()}
  if(failures.length){console.error(JSON.stringify({failures}));process.exitCode=1}
})().catch(e=>{console.error(e);process.exitCode=1});
