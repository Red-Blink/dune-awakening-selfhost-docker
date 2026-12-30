import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root=path.resolve(process.env.PREVIEW_DIST || fileURLToPath(new URL('../dist-preview',import.meta.url)));
let apiRequests=0;
const server=http.createServer((req,res)=>{
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'");
 const url=new URL(req.url,'http://localhost');
 if(url.pathname.startsWith('/api/')){apiRequests++;res.writeHead(405,{'content-type':'application/json'});res.end('{"error":"Preview Only"}');return;}
 const file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));
 if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
 res.setHeader('content-type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml','.gz':'application/octet-stream','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream');
 res.end(fs.readFileSync(file));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,args:['--no-sandbox']});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000},hasTouch:true,reducedMotion:"reduce"});
 page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/'))apiRequests++;});
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 page.on('console',message=>{if(message.type()==='error'&&!message.text().includes('404')){console.log('BROWSER '+message.text().slice(0,160));errors.push(message.text().slice(0,160));}});
 await page.addInitScript(()=>{window.__missingPreviewData=[];window.addEventListener('dune-preview:missing-data',event=>window.__missingPreviewData.push(event.detail));});
 await page.goto(process.env.PREVIEW_URL || 'http://127.0.0.1:'+server.address().port);
 await page.locator('.console-preview-notice').waitFor();
 assert.ok((await page.locator('.console-preview-notice').innerText()).includes('close to v1.4.59'));
 assert.ok(!(await page.locator('.console-preview-notice').innerText()).includes('upcoming'));
 assert.ok(await page.locator('.console-preview-notice').evaluate(node=>node.getBoundingClientRect().height<=42),'desktop warning fits on one line');
 assert.ok((await page.locator('.console-preview-notice').innerText()).includes('simplified or not yet populated'));
 assert.equal(await page.locator('.console-preview-notice').evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(243, 148, 53)');
 await page.locator('.sp-directory-nav').getByRole('button',{name:/^People/}).waitFor();
 // The artwork scrolls with the heading. Navigation stays attached to the workspace edges.
 const shell=await page.evaluate(()=>{
  const sky=document.querySelector('.sp-sky'), side=document.querySelector('.sp-rail'), bar=document.querySelector('.sp-topbar');
  return {art:getComputedStyle(sky,'::before').backgroundImage, fixed:getComputedStyle(sky).position==='fixed',
   inset:side.getBoundingClientRect().left, gap:bar.getBoundingClientRect().left-side.getBoundingClientRect().right};
 });
 assert.ok(shell.art.includes('arrakis-dusk')&&shell.art.includes('linear-gradient')&&!shell.fixed);
 assert.ok(Math.abs(shell.inset)<1&&Math.abs(shell.gap)<1,'no floating frame around the navigation');
 const dialog=page.getByRole('dialog');
 const main=page.locator('main');
 const detail=main.locator('.sp-detail-outlet > .sp-record');
 const back=async()=>{await detail.getByRole('button',{name:'Back',exact:true}).click();await detail.waitFor({state:'hidden'});};
 const select=async(scope,name)=>scope.getByRole('tab',{name,exact:typeof name==='string'}).click();
 const close=async()=>{await dialog.getByRole('button',{name:/^Close (Details|dialog)/i}).first().click();await dialog.waitFor({state:'hidden'});};
 assert.equal(await page.locator('.stack-version-button').count(),1);
 assert.equal(await page.locator('.app-footer .stack-version-button, .app-footer .sp-community-links').count(),0);
 const community = page.locator('.sp-community-links');
 assert.deepEqual(await community.locator('a').allTextContents(), ['Join Discord', 'Help Keep Dune Docker Running']);
 assert.equal(await community.locator('.sp-support').getAttribute('href'),'https://ko-fi.com/redblink');
 assert.equal(await community.locator('[role="progressbar"], progress, meter, small, bdi').count(),0);
 assert.ok(await page.locator('.sp-community-links').evaluate(el=>el.getBoundingClientRect().top < document.querySelector('main').getBoundingClientRect().top));
 assert.ok(await page.locator('.app-footer-directory a:has(svg)').evaluateAll(links=>links.length===3 && links.every(el=>parseFloat(getComputedStyle(el).columnGap)>=4)));
 assert.ok((await page.locator('.stack-version-button').innerText()).includes('1.4.59'));
 await page.waitForFunction(()=>document.querySelector('button')!==null);
 assert.equal(await page.getByRole('button',{name:'Restart Battlegroup',exact:true}).isDisabled(),true);
 assert.equal(await page.evaluate(async()=> (await fetch('/api/server/restart',{method:'POST'})).status),405);

 let inspected=0;
 async function report(label){
  await page.waitForTimeout(220);
  const scope=await dialog.isVisible()?dialog:main;
  const text=await scope.innerText();
  const empty=await scope.locator('.empty:not(.map-player-count)').allTextContents();
  const warnings=text.split('\n').filter(line=>/not loaded|no .*found|no .*yet|unavailable|unknown|NaN|undefined/i.test(line)).slice(0,18);
  console.log(JSON.stringify({view:label,empty,warnings}));
  inspected++;
  assert.deepEqual(empty,[],label+' has populated sample content');
  assert.doesNotMatch(text,/refills, deletes and permissions queued across all maps|Settings saved — apply at the next battlegroup restart|\bPending Restart\b/i,label+' has no queued or pending restart notices');
  assert.ok(!/Cannot read properties|Missing preview fixture|\bNaN\b|\bundefined\b/.test(text),label+' has no fixture errors: '+text.match(/.{0,60}(?:Cannot read properties|Missing preview fixture|\bNaN\b|\bundefined\b).{0,60}/)?.[0]);
 }
 async function roleTabs(label,scope=main) {
  const tabs=scope.getByRole('tablist').first();
  if(!await tabs.count())return;
  for(const tab of await tabs.getByRole('tab').all()){
   if(await tab.isVisible()&&!await tab.isDisabled()) {
    const name=await tab.innerText();
    await tab.click();
    if(label==='Server Control'&&name.trim()==='Connection'){
     await main.getByRole('status').filter({hasText:'Connected'}).waitFor();
     await main.getByRole('list',{name:'Private Network Setup'}).waitFor();
    }
    await report(label+'/'+name.trim());
   }
  }
 }
 const tabs=['Home','Server Control','Server Activity','Players','Guilds','Bases','Vehicles','Exchange','Landsraad','Admin Tools','Live Map','Maps','Care Package','Addons','Database','Backups','Logs','Updates','Settings'];
 for(const name of tabs){
  if(process.env.PREVIEW_PAGES&&!process.env.PREVIEW_PAGES.split(',').includes(name))continue;
  if(process.env.START_AT&&tabs.indexOf(name)<tabs.indexOf(process.env.START_AT))continue;
  // Exercise navigation through the keyboard palette in read-only mode.
  await page.keyboard.press('Control+k');
  const query=dialog.getByLabel('Go to a Page');
  await query.fill(name);
  await query.press('Enter');
  await dialog.waitFor({state:'hidden'});
  await main.getByRole('heading',{level:1}).first().waitFor();
  await page.waitForTimeout(400);
  await report(name);
  if(name==='Home'){
   // At 21:30 the preview schedules a 23:30 backup and a 04:00 restart.
   // The right-hand label faces inward and used to cover the end of the first one.
   const graph=await browser.newPage({timezoneId:'UTC',viewport:{width:1440,height:900},reducedMotion:'reduce'});
   try{
    await graph.clock.setFixedTime(new Date('2026-01-15T21:30:00Z'));
    await graph.goto(page.url());
    const marks=graph.locator('.sp-home-mark');
    await marks.nth(1).waitFor();
    await graph.evaluate(()=>document.fonts.ready);
    for(const width of [1440,1280,390,320]){
     await graph.setViewportSize({width,height:900});
     await graph.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
     const [first,second]=await marks.evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().toJSON()));
     assert.ok(first.bottom<=second.top||second.bottom<=first.top||first.right<=second.left||second.right<=first.left,
       'Backup and restart labels must not overlap at '+width);
    }
   }finally{await graph.close();}
  }
  const artwork = {'Home':'dusk','Server Control':'server','Players':'people','Maps':'world','Server Activity':'activity','Addons':'community'}[name];
  if(artwork) assert.ok((await page.locator('.sp-sky').evaluate(el=>getComputedStyle(el,'::before').backgroundImage)).includes('arrakis-'+artwork));
  if(name==='Server Activity'){
   await main.getByRole('tab',{name:/Transfers/}).click();
   await main.getByRole('button',{name:/Inspect Arrival/}).first().click();
   const inspection = page.getByRole('dialog',{name:'Arrival Inspection'});
   await inspection.getByRole('button',{name:'Previous Arrival'}).click();
   await inspection.getByRole('button',{name:'Next Arrival'}).click();
   await inspection.getByRole('button',{name:'Close dialog'}).click();
   await inspection.waitFor({state:'hidden'});
  }
  if(name==='Settings'){
   const gap=await page.evaluate(()=>document.querySelector('.app-footer').getBoundingClientRect().top-document.querySelector('main > .sp-page').getBoundingClientRect().bottom);
   assert.ok(gap>=0&&gap<=32,'footer follows the content on short pages');
  }
  if(name==='Maps'){
   await main.getByText(/for 36 running maps/).waitFor();
   const breakdown=main.locator('.sp-maps-bar');
   await breakdown.waitFor();
   await page.setViewportSize({width:390,height:844});
   const memoryToggle=main.locator('.sp-maps-memory h2 button');
   await memoryToggle.waitFor();
   assert.ok(!await breakdown.isVisible(),'mobile starts with the memory total and scale');
   await memoryToggle.click();
   await breakdown.waitFor();
   assert.equal(await memoryToggle.getAttribute('aria-expanded'),'true');
   await memoryToggle.click();
   assert.ok(!await breakdown.isVisible());
   await page.setViewportSize({width:1440,height:1000});
   await breakdown.waitFor();
   const cards=main.locator('.sp-maps-card');
   assert.equal(await cards.count(),5);
   for(const card of await cards.all()){
    const memory=card.locator('.sp-maps-mem');
    assert.match(await memory.innerText(),/\d.*GB.*of.*GB/);
    assert.match(await card.getAttribute('aria-label'),/^Open /);
    await card.press('Enter');
    await dialog.waitFor();await report('Map Details');await close();
   }
   await main.getByRole('button',{name:'Modifiers for All Maps'}).click();
   await dialog.waitFor();await report('Map Modifiers');await close();
  }else if(name==='Landsraad'){
   const houses=main.getByRole('button',{name:/^Open House /});
   assert.equal(await houses.count(),25);
   let rewards=0;
   for(const house of await houses.all()){
    await house.click();
    await select(detail,/^Rewards/);
    const templates=detail.getByRole('textbox',{name:'Template Id'});
    assert.equal(await templates.count(),5);
    for(const input of await templates.all())assert.ok(await input.inputValue());
    rewards+=await templates.count();
    await back();
   }
   assert.equal(rewards,125);
   for(const category of ['Cycle','Tasks','Contracts','Voting']){
    await select(main,category);
    const panel=main.locator('#landsraad-rules-panel');
    assert.equal(await panel.getAttribute('aria-labelledby'),await main.getByRole('tab',{name:category,exact:true}).getAttribute('id'));
    await panel.waitFor();
    for(const input of await panel.locator('input[type=number]').all())assert.notEqual(await input.inputValue(),'','persistent modifier has a sample value');
    await report('Landsraad/'+category);
   }
  }else if(name==='Players'){
   const rows=main.locator('.sp-pl-row');
   assert.equal(await rows.count(),12);
   for(const row of await rows.all()){
    const commands=row.getByRole('group',{name:/^Actions for/});
    await commands.getByRole('button',{name:'Ban…'}).waitFor();
    await commands.click({button:'right',position:{x:2,y:2}});
    await page.getByRole('menuitem',{name:/^Copy FLS ID D0C0A11A[0-9A-F]{8}$/}).waitFor();
    await page.keyboard.press('Escape');
   }
   await select(main,'Deleted');await report('Deleted Characters');
   await select(main,'Roster');
   await main.getByRole('button',{name:'Aster Vale',exact:true}).click();
   const profile=main.locator('.sp-player-expanded');
   assert.equal(await dialog.count(),0,'the player profile stays in the main view');
   await profile.getByRole('tablist',{name:'Player Sections'}).waitFor();
   for(const section of ['Overview','Inventory','Progress','Assets','Admin']){
    await select(profile,section);
    await report('Player/'+section);
    if(section==='Inventory'){
     for(const group of ['Backpack','Character','Loadout','Schematics']){
      await select(profile,new RegExp('^'+group+' '));
      const item=profile.locator('.sp-pl-item').first();
      await item.waitFor();
      for(const [width,action] of [[1440,'keyboard'],[1440,'pointer'],[390,'touch']]){
       await page.setViewportSize({width,height:900});
       // A menu closes when its button moves away, so let the new width settle first.
       await page.waitForTimeout(250);
       if(action==='keyboard')await item.press('Enter');
       else if(action==='touch')await item.tap();
       else await item.click();
       const menu=page.getByRole('menu');
       await menu.getByText(/^Template ID: [^—]/).waitFor();
       assert.ok(await menu.evaluate(node=>!node.closest('.sp-player-expanded')),'inventory menu is portalled outside the dossier');
       const box=await menu.boundingBox();
       assert.ok(box.x>=0&&box.x+box.width<=width+1,action+' item details fit');
       await menu.getByRole('menuitem').first().press('Escape');
       await menu.waitFor({state:'hidden'});
       assert.equal(await item.getAttribute('aria-expanded'),'false');
      }
      await page.setViewportSize({width:1440,height:1000});
     }
    }
    for(const label of await profile.locator('.sp-ov-tile').evaluateAll(tiles=>tiles.map(tile=>tile.dataset.tool))){
     await profile.locator(`button[data-tool="${label}"]`).click();
     const tool=profile.locator(`[data-tool-panel="${label}"]`);
     await report('Player/'+label);
     if(['Building Sets','Customizations'].includes(label)){
      const table=tool.locator('.playerAdmin_previewTable');
      await table.locator('tbody tr').first().waitFor();
      for(const column of ['unlockName','itemId'])for(const cell of await table.locator(`tbody td[data-column="${column}"]`).all())assert.ok((await cell.boundingBox()).width>=90,label+' '+column+' has readable width');
      for(const row of await table.locator('tbody tr').all())assert.ok((await row.boundingBox()).height<140,label+' rows stay compact');
     }
     if(['Crafting','Research','Skills'].includes(label)){
      for(const category of await tool.locator('.playerAdmin_iconRailButton').all()){
       await category.click();
       await report('Player/'+label+'/'+await category.getAttribute('title'));
      }
     }
    }
   }
   await profile.getByRole('button',{name:'Back to Players'}).click();
   await main.getByRole('button',{name:'Aster Vale',exact:true}).waitFor();
  }else if(name==='Backups'){
   await main.getByRole('button',{name:'Show All Days'}).click();
   const rows=main.locator('.sp-backups-rows:visible .sp-row');
   assert.equal(await rows.count(),4);
   for(const row of await rows.all()){
    const text=await row.innerText();
    assert.match(text,/dune-db-Dawnspire__/);
    assert.match(text,/1\.\d{2} MB/);
    assert.match(text,/Scheduled|Manual/);
    assert.match(await row.getAttribute('aria-label'),/\d{4}-\d{2}-\d{2}/);
   }
   for(const row of await rows.all()){
    await row.press('Enter');
    await detail.getByText('Dawnspire',{exact:false}).first().waitFor();
    assert.match(await detail.innerText(),/Scheduled|Manual/);
    await back();
   }
   await select(main,'System');
   await main.locator('.sp-backups-rows:visible .sp-row').first().waitFor();
   assert.equal(await rows.count(),2);
   assert.doesNotMatch(await main.innerText(),/128 MB|256 MB/);
  }else if(name==='Guilds'){
   await main.getByRole('button',{name:'Dawn Seekers',exact:true}).click();
   const guild=main.locator('.sp-gd-detail');
   await guild.getByText('Aster Vale',{exact:true}).first().waitFor();
   assert.equal(await dialog.count(),0,'the guild profile stays in the main view');
   assert.equal(await guild.getByRole('tablist',{name:'Guild Sections'}).getByRole('tab').count(),8);
   await report('Guild Members');
   await roleTabs('Guild Details',guild);
   await select(guild,'Storage');
   await guild.getByRole('button',{name:/Steel Ingot/}).first().click();
   await guild.getByRole('button',{name:'Back to Storage'}).click();
   assert.ok(await guild.getByRole('button',{name:/Steel Ingot/}).first().evaluate(el=>el===document.activeElement),'return restores focus to the storage item');
   await guild.getByRole('button',{name:'Back to Guilds'}).click();
   await main.getByRole('button',{name:'Dawn Seekers',exact:true}).waitFor();
  }else if(name==='Bases'){
   await main.getByRole('button',{name:'Open Dawnspire Outpost'}).click();
   await detail.waitFor();await roleTabs('Base Details',detail);
   await back();
   await select(main,/^Base Backups/);await report('Base Backups');
  }else if(name==='Vehicles'){
   await main.getByRole('button',{name:/^Open Scout Ornithopter/}).first().getByRole('button',{name:'View Contents'}).click();
   await detail.getByRole('button',{name:/^Steel Ingot/}).first().waitFor();
   await roleTabs('Vehicle Details',detail);
   await back();
  }else if(name==='Addons'){
   const details=main.getByRole('button',{name:/^Details for/});
   assert.equal(await details.count(),3);
   for(const button of await details.all()){
    const addonName=await button.getAttribute('aria-label') || await button.textContent();
    await button.press('Enter');
    await detail.waitFor();await report('Addon '+addonName);
    await back();
   }
  }else if(name==='Care Package'){
   await main.getByRole('button',{name:/^Desert Starter Pack for Aster/}).click();
   await detail.waitFor();assert.match(await detail.innerText(),/Delivered|Succeeded/);
   await back();
  }else await roleTabs(name);
 }
 console.log('MISSING '+JSON.stringify(await page.evaluate(()=>[...new Set(window.__missingPreviewData)])));
 await page.locator('.sp-direct-tools [data-launch="skin"]').click();
 const picker=page.locator('.skin-studio-modal .skin-console-themes-section');
 await picker.waitFor();
 assert.equal(await picker.getByRole('radio').count(),66);
 const initial=picker.locator('[role=radio][aria-checked=true]');
 await initial.focus();
 await page.keyboard.press('ArrowRight');
 assert.ok(await picker.evaluate(e=>e.contains(document.activeElement) && document.activeElement.getAttribute('aria-checked')==='false'),'keyboard browsing keeps the applied palette');
 await page.keyboard.press('Home');
 assert.ok(await picker.getByRole('radio').first().evaluate(e=>e===document.activeElement),'Home focuses the first palette');
 for(const width of [320,390,420,421,768,1024,1192,1440]){
  await page.setViewportSize({width,height:900});
  // Container queries and theme transitions settle on separate frames when the sidebar changes.
  console.log('Checking 66 palettes at '+width+'px');
  await page.evaluate(()=>document.fonts.ready);
  await page.waitForFunction((targetWidth)=>{
   const labels=[...document.querySelectorAll('.skin-studio-modal .skin-console-themes-section .theme-card-label')];
   return window.innerWidth===targetWidth && labels.length===66 && labels.every(label=>label.clientWidth>0);
  },width,{timeout:5000});
  await picker.evaluate(async node=>{
   const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
   let previous='', stable=0;
   for(let i=0;i<60;i++){
    await frame();
    const labels=[...node.querySelectorAll('.theme-card-label')];
    const next=labels.map(label=>label.clientWidth+'x'+label.clientHeight).join(',');
    stable=next===previous && labels.every(label=>label.clientWidth>0) ? stable+1 : 0;
    if(stable>=4)return;
    previous=next;
   }
   throw new Error('Palette dimensions did not settle after resizing to '+innerWidth);
  });
  assert.ok(await picker.evaluate(node=>node.scrollWidth<=node.clientWidth+1),'theme picker has no horizontal scroll at '+width);
  for(const radio of await picker.getByRole('radio').all()){
   const dimensions=()=>radio.evaluate(node=>{
    const label=node.querySelector('.theme-card-label');
    const range=document.createRange();range.selectNodeContents(label);
    return {height:node.getBoundingClientRect().height,labelWidth:label.clientWidth,labelScrollWidth:label.scrollWidth,lines:new Set([...range.getClientRects()].map(rect=>rect.top)).size};
   });
   await radio.scrollIntoViewIfNeeded();
   const before=await dimensions();
   assert.ok(before.labelWidth>0 && before.lines===1,'single-line palette before clicking at '+width+': '+await radio.innerText());
   await radio.click();
   assert.deepEqual(await dimensions(),before,'selecting a palette preserves its single-line layout at '+width);
   assert.equal(before.lines,1,'palette name stays on one line at '+width);
   assert.ok(before.labelScrollWidth<=before.labelWidth,'full palette name fits without truncation at '+width+': '+await radio.innerText());
  }
 }
 await picker.getByRole('radio',{name:'Default',exact:true}).click();
 await picker.getByRole('searchbox',{name:'Filter palettes'}).fill('sardaukar');
 assert.equal(await picker.getByRole('radio').count(),3);
 await page.keyboard.press('Escape');
 assert.equal(await picker.getByRole('searchbox').inputValue(),'');
 await page.getByRole('button',{name:'Close Skin Studio'}).focus();
 await page.keyboard.press('Escape');
 // The accessible name changes immediately after choosing a language.
 const languageButton=page.locator('.sp-shell button:has(svg.lucide-globe)');
 assert.equal(await languageButton.getAttribute('aria-label'),'Console Language');
 await languageButton.click();await page.getByRole('dialog').getByRole('button',{name:/Deutsch/}).click();await page.waitForFunction(()=>document.documentElement.lang==='de');
 await languageButton.click();await page.getByRole('dialog').getByRole('button',{name:/العربية/}).click();await page.waitForFunction(()=>document.documentElement.dir==='rtl');
 await languageButton.click();await page.getByRole('dialog').getByRole('button',{name:/English/}).click();await page.waitForFunction(()=>document.documentElement.dir==='ltr');
 for(const width of [390,768,1440]){await page.setViewportSize({width,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'responsive layout at '+width);}
 console.log('ERRORS '+JSON.stringify(errors));
 assert.deepEqual(await page.evaluate(()=>[...new Set(window.__missingPreviewData)]),[],'all visited views have explicit fixtures');
 assert.deepEqual(errors,[]);
 assert.equal(apiRequests,0,'no real API requests leave the browser');
 console.log('PASS '+inspected+' populated views with no missing fixtures or backend traffic');
}finally{await browser.close();server.close();}
