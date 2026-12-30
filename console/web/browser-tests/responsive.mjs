// Run after npm run build. PLAYWRIGHT_MODULE may point to a Playwright install.
// Every request is intercepted: this test never connects to a real Console.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = process.env.CONSOLE_BROWSER_DIST || fileURLToPath(new URL('../dist/', import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
const sizes = [[320, 740], [390, 844], [768, 1024], [844, 390], [1024, 600], [1280, 720], [1440, 900], [1536, 864], [1920, 1080], [2560, 1440]];
async function checkPanelFit(page,label) {
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))));
  const measure=()=>Array.from(document.querySelectorAll('table,[role="tablist"],.modifier-topics,.logs-service-list,.table-wrap,.market-details,.market-seller-list,.market-seller-values,.market-details-actions'))
    .map(el=>el.matches('table')?el.parentElement:el)
    .filter(el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth+1)
    .map(el=>[el.className, el.scrollWidth-el.clientWidth]);
  let overflow=await page.evaluate(measure);
  // Resize observers update the selected tab highlight after layout.
  for(let i=0;overflow.length&&i<6;i++){
    await page.waitForTimeout(80);
    overflow=await page.evaluate(measure);
  }
  assert.deepEqual(overflow,[],`${label} fits its panel`);
}
// Inspect both ends of a populated, scrollable list. Hover the controls
// without activating destructive or queued operations in the test fixture.
async function checkBackupActions(page,label) {
  const rows=page.locator('.sp-backups-rows:visible .sp-row');
  await rows.last().waitFor();
  // A long list of database backups starts with its newest ten.
  const all=page.getByRole('button',{name:'Show All 18 Backups'});
  if(label==='Database'){assert.equal(await rows.count(),10);await all.click();}
  assert.equal(await rows.count(),18);
  for(const [width,height] of sizes){
    await page.setViewportSize({width,height});
    await checkPanelFit(page,`${label} at ${width}px`);
    for(const row of [rows.first(),rows.last()]){
      const commands=row.getByRole('group',{name:/^Actions for/});
      for(const command of [/^Download/,/^Restore/,/^Delete Backup/]){
        const item=commands.getByRole(command.test('Download')?'link':'button',{name:command});
        await item.hover();
        const box=await item.boundingBox();
        assert.ok(box.x>=0&&box.y>=0&&box.x+box.width<=width+1&&box.y+box.height<=height+1,`${label} ${command} at ${width}×${height}`);
      }
    }
  }
}
async function checkCommunityButtons(page){
  const links=page.locator('.sp-community-links a');
  assert.equal(await links.count(),2);
  const boxes=await links.evaluateAll(links=>links.map(el=>({height:el.getBoundingClientRect().height,art:getComputedStyle(el).backgroundImage,weight:getComputedStyle(el).fontWeight})));
  assert.ok(boxes.every(box=>box.art.includes('gradient')),'Community buttons keep their colorful backgrounds');
  assert.ok(Math.abs(boxes[0].height-boxes[1].height)<=1);
  assert.equal(await page.locator('.app-footer .sp-community-links, .app-footer .stack-version-button').count(),0);
  assert.ok(await page.locator('.sp-community-links').evaluate(el=>el.offsetHeight > 0 && el.scrollWidth <= el.clientWidth+1));
  assert.equal(boxes[0].weight,boxes[1].weight);
  for(const link of await links.all())await link.click({trial:true});
  await page.getByRole('button',{name:'Console Language',exact:true}).click({trial:true});
  if(await page.locator('.sp-directory-nav').isVisible()){
    await page.locator('.sp-direct-tools [data-launch="skin"]').click({trial:true});
    return;
  }
  await page.getByRole('button',{name:'Help and Community'}).click();
  await page.getByRole('menuitem',{name:'Skin & Layout Studio'}).click({trial:true});
  await page.getByRole('menuitem',{name:'Skin & Layout Studio'}).press('Escape');
  await page.getByRole('menu').waitFor({state:'hidden'});
}
// Hold each lazy import so even a fast local build exercises the pending UI.
async function checkLauncherLoading(page) {
  const status=page.locator('main h1').first();
  for (const name of ['Console Language', 'Skin & Layout Studio']) {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const module = /\/(LanguagePanel|SkinStudioModal)-[^/]+\.js$/;
    const delay = async route => { await pending; await route.fallback(); };
    await page.route(module, delay);
    const panel = page.locator('.tab-loading-panel');
    try {
      const before = await status.boundingBox();
      if(name==='Skin & Layout Studio'){
        // Wide windows show the launcher directly, smaller ones list it under Help.
        const direct=page.getByRole('button',{name,exact:true});
        if(await direct.isVisible())await direct.click();
        else{
          await page.getByRole('button',{name:'Help and Community'}).click();
          await page.getByRole('menuitem',{name,exact:true}).click();
        }
      } else await page.getByRole('button',{name,exact:true}).click();
      await panel.waitFor();
      assert.ok(Math.abs((await status.boundingBox()).y-before.y)<=1,name+' leaves the heading in place');
      for (const [width, height] of [[390, 844], [1280, 720]]) {
        await page.setViewportSize({width, height});
        const rect = await panel.boundingBox();
        assert.ok(rect.x >= 0 && rect.y >= 0
          && Math.abs(width - rect.x - rect.width - 16) <= 1
          && Math.abs(height - rect.y - rect.height - 16) <= 1, name + ' loads in the bottom right');
      }
    } finally {
      release();
      await page.unroute(module, delay);
    }
    await page.getByRole('dialog').waitFor();
    await panel.waitFor({state:'hidden'});
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({state:'hidden'});
  }
}
// Use the bundled fictional data for newly introduced read endpoints.
const { createServer } = await import('vite');
const fixtures=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true}});
const { sampleResponse }=await fixtures.ssrLoadModule('/preview/sampleData.ts');
await fixtures.close();
let firstRun = false;
let cargoRefillQueued = false;
let updatesFixture = false;
try {
  const page = await browser.newPage({hasTouch:true,reducedMotion:'reduce'});
  const main=page.locator('main');
  const dialog=page.getByRole('dialog');
  const select=async(scope,name)=>scope.getByRole('tab',{name,exact:typeof name==='string'}).click();
  const record=main.locator('.sp-detail-outlet > .sp-record');
  const back=async()=>{await record.getByRole('button',{name:'Back',exact:true}).click();await record.waitFor({state:'hidden'});};
  async function closeDetails(){
    await dialog.getByRole('button',{name:/^Close (Details|dialog)/i}).first().click();
    await dialog.waitFor({state:'hidden'});
  }
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if(message.type()==='error') errors.push(message.text()); });
  await page.addInitScript(() => { if(!sessionStorage.getItem('dune-console:active-tab')) sessionStorage.setItem('dune-console:active-tab', 'Settings'); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'console.test') return route.abort();
    if (route.request().resourceType()==='eventsource')return route.fulfill({contentType:'text/event-stream',body:': fixture\n\n'});
    if (url.pathname.startsWith('/api/')) {
      let body = { ok: true, stdout: '', items: [], keys: [], areas: [], addons: [], players: [], pending: [], byTarget: [], tasks: [] };
      if (route.request().method()==='GET' && /^\/api\/(guilds|admin|server|players\/roster-details|bases\/supplies)/.test(url.pathname)){
        try { body=sampleResponse(url); } catch(error) { if(!String(error).includes('Missing preview'))throw error; }
      }
      if(url.pathname==='/api/addons/community')body={schemaVersion:1,addons:[{id:'fixture-addon',name:'Community Addon',description:'A detailed description that should only offer More when the available browser width cannot show all of this text.',author:'Community',version:'1.0.0',sourceUrl:'https://example.test/addon',lifecycle:'active',permissions:['database:read']}]};
      if (url.pathname === '/api/auth/state') body = { authenticated: true, csrfToken: 'fixture', config: { version: '1.4.52' } };
      if (url.pathname === '/api/i18n/languages') {
        body = { languages: [{ code: 'EN', name: 'English', nativeName: 'English' }], totalSourceStrings: 1 };
      }
      if (url.pathname === '/api/server/performance') {
        const usage = { usedBytes: 512, totalBytes: 1024, percent: 50 };
        body = { cpuPercent: 20, memory: usage, disk: usage };
      }
      if (url.pathname === '/api/setup/state') body = { files: { complete: !firstRun }, config: {} };
      if (url.pathname === '/api/settings') body = { config: { port: 8088 }, files: {}, publicDirectory: { available: true, enabled: true }, serverStartup: { settings: { autoStartBattlegroup: true } } };
      if (url.pathname === '/api/settings/api-keys/catalog') body = {namespaces:[{namespace:'players',readActions:['list','profile'],writeActions:['giveItems'],supportsWrite:true}]};
      if (url.pathname === '/api/players/list-settings') body = { settings: { inactiveWeeks: null }, limits: { inactiveWeeks: { min: 1, max: 8 } }, canConfigure: true };
      if(['/api/backups','/api/backups/system'].includes(url.pathname)){
        const system=url.pathname.endsWith('system');
        body={rows:Array.from({length:18},(_,index)=>{
          const name='southern-basin-20261215-0930'+String(index).padStart(2,'0')+(system?'.tar.gz.enc':'.backup');
          return {name,backupName:name,battlegroupId:'example-battlegroup-southern-basin',created:'2026-12-15 09:30:00',
            createdAt:'2026-12-15 09:30:00',size:'12.80 MB',source:'Scheduled',type:system?'System Backup':'Pre-update Backup',encryption:'Encrypted'};
        })};
      }
      if(url.pathname==='/api/blueprints/community'){
        body={rows:[{id:'sample',title:'Southern Outpost',ownerName:'Dawn',buildingSet:'Sardaukar',pieces:850,placeables:136,likes:1,downloads:9,tags:[],hasPreview:false}],total:1};
      }
      if (url.pathname === '/api/players') body = {rows:[{actor_id:'82',character_name:'Desert Explorer With A Long Name',online_status:'Offline',last_seen:'2026-10-26T12:00:00Z',map:'HaggaBasin',total_playtime_seconds:3665,fls_id:'FIXTURE00000000000000000000000000'}],totalCount:1};
      if (url.pathname === '/api/players/82/inventory') body = {capabilities:{},rows:[{id:'12345',item_name:'Advanced Desert Infantry Weapon',template_id:'FixtureWeapon',inventory_type:0,stack_size:1000,quality_level:3,position_index:24,current_durability:1500,max_durability:2500,augments:[]}]};
      if (url.pathname === '/api/players/82/crafting-recipes') body = {capabilities:{},rows:[{recipeId:'FixtureAdvancedDesertInfantryWeapon',displayName:'Advanced Desert Infantry Weapon',source:'base',qualityLevel:3,unlocked:false}]};
      if (url.pathname === '/api/players/82/research-items') body = {capabilities:{},rows:[{itemKey:'FixtureAdvancedDesertInfantryWeapon',displayName:'Advanced Desert Infantry Weapon',type:'Recipe',productGroup:'Weapons',unlocked:false,actionable:true},{itemKey:'ExampleRecipe',displayName:'Test Recipe',type:'Recipe',productGroup:'Weapons',unlocked:true,actionable:true}]};
      if (url.pathname === '/api/players/82/specs') body = {rows:[{track_type:'Planetologist',xp_amount:120000,level:12},{track_type:'Trooper',xp_amount:50000,level:3}],skillModules:[],capabilities:{}};
      if (url.pathname === '/api/players/82/teleport-destinations') body = {self:{id:'82',name:'Desert Explorer'},players:[],bases:[]};
      if (url.pathname === '/api/players/82/character-recovery') body = {ok:true,online:false,active:{characterStateId:'82',characterName:'Desert Explorer'},candidates:[{characterStateId:'81',characterName:'Previous Desert Explorer With A Long Name',itemCount:1500,deletedAt:'2026-10-25T12:00:00Z',recoverable:true}],suggestedCandidateId:'81',canRecover:true};
      if (url.pathname === '/api/admin/items/catalog') body = {rows:[{id:'PlantFiber',itemId:'PlantFiber',name:'Plant Fiber',category:'resources',group:'resources',image:'/images/items/PlantFiber.png'}]};
      if (url.pathname === '/api/blueprints') body = {rows:[{id:1,name:'Southern Desert Community Retreat',owner_id:'82',player_id:'82',pieces:1500,placeables:450}]};
      if (url.pathname === '/api/guilds') body = {rows:[{guild_id:'1',guild_name:'Travellers of the Southern Desert',guild_description:'A community guild for exploring and building across the deserts of Arrakis.',member_count:50}],totalCount:1,capabilities:{guilds:true}};
      if (url.pathname === '/api/vehicles') body = {rows:[{id:'5001',name:'Scout Ornithopter With A Long Name',type:'Scout Ornithopter',owner:'Desert Explorer With A Long Name',shared_with:[],condition_percent:92,fuel_percent:61,map:'HaggaBasin',partition_id:1,modules:[{name:'Cargo Hold',templateId:'Storage',isStorage:true}]}],totalCount:1,capabilities:{vehicles:true,vehicleStorage:true}};
      if (url.pathname === '/api/vehicles/5001/storage') body = {
        supported:true, found:true, vehicleId:'5001', inventoryId:'1', maxSlots:24, usedSlots:1, maxVolume:200, currentVolume:4,
        slots:[{itemId:'1',templateId:'PlantFiber',name:'Plant Fiber',positionIndex:0,quantity:4,augments:[]}]
      };
      if (url.pathname === '/api/map/markers') {
        const hagga = {key:'hagga',label:'Hagga Basin',actorMap:'HaggaBasin',image:'/assets/dune/login_background.png',width:2048,height:2048,minX:-1000,maxX:1000,minY:-1000,maxY:1000,defaultPartitionId:1};
        const deepdesert = {...hagga,key:'deepdesert',label:'Deep Desert',actorMap:'DeepDesert',defaultPartitionId:8};
        const player = {id:'82',type:'player',name:'Desert Explorer',map:'HaggaBasin',partition_id:1,x:220,y:0,z:0,online_status:'offline'};
        body = {rows:[player],overlays:{},capabilities:{},maps:{hagga,deepdesert},map:url.searchParams.get('map')==='deepdesert'?deepdesert:hagga,defaultMap:'hagga',partitions:[{map:'HaggaBasin',partition_id:1,name:'Southern Basin Community Sietch',alive:true,ready:true},{map:'DeepDesert',partition_id:8,name:'Northern Deep Desert',alive:true,ready:true}]};
      }
      if (url.pathname === '/api/logs/services') body = { services: ['director', 'survival-1', 'autoscaler'] };
      if (url.pathname === '/api/server/restart-queue') body = {state:{entries:[]},settings:{defaultCountdownMinutes:30,broadcastCheckpoints:[15,10,5,1],messages:{}},defaults:{messages:{}},playersOnline:0};
      if (url.pathname === '/api/admin/message-of-the-day') body = {settings:{enabled:false,title:'',message:'',deliveryMode:'login'},defaults:{},status:{}};
      if (url.pathname === '/api/admin/player-announcements') body = {settings:{joinEnabled:false,leaveEnabled:false,joinMessage:'',leaveMessage:''},defaults:{}};
      if (url.pathname === '/api/admin/history') body = {stdout:'2026-10-26T12:00:00Z\tscheduled-map-chat-now\tSurvival_1\tSystem\tA scheduled message for the whole community.\tSucceeded\tDelivered to the active map.'};
      if (url.pathname === '/api/maps/combat-state') body = {partitions:[]};
      if (url.pathname === '/api/maps/idle') body = {defaultSeconds:0,overrides:{},countdowns:[],now:Date.now()};
      if (url.pathname === '/api/maps/user-settings/schema') body = {engine:[],mapEngine:[],partitionEngine:[],game:[],partition:[],serverCustom:[]};
      if (url.pathname === '/api/maps/spicefields') body = {mode:'resourcefields',activeFields:[{field_id:'1234567890000000001',map_name:'HaggaBasin',field_type:'Small',dimension_index:0,spawn_time:10,value_remaining:5000}],fields:[],capabilities:{spicefields:true}};
      if (url.pathname === '/api/maps/choam-terminals') {
        const transform={x:0,y:0,z:0,qx:0,qy:0,qz:0,qw:1};
        body={supported:true,tradeCenters:[{key:'the-anvil',name:'The Anvil',transform,defaultTransform:transform,custom:false}],sietches:[{partitionId:1,name:'Desert Sietch',map:'Survival_1'}],placements:[],positionLimits:{radiusUu:5000,verticalUu:2000}};
      }
      if (url.pathname === '/api/care-package/config') body = {enabled:false,version:'starter',activeKitId:'starter',autoGrantKitId:'starter',kits:[{id:'starter',name:'Starter Package',items:[{itemName:'Plant Fiber',itemId:'PlantFiber',quantity:100}],xp:100}],items:[],xp:100,allowRepeatGrants:false,autoGrantEnabled:false,autoGrantIntervalSeconds:60,grantWhen:'first_online',autoGrantRules:[]};
      if (url.pathname === '/api/exchange/board') {
        const grade = quality => ({quality,lowest_price:123456789,player_price:123456789,bot_price:234567890,total_stock:12000,listing_count:24});
        body = {capabilities:{exchange:true},rows:[{template_id:'FixtureWeapon',display_name:'Advanced Desert Infantry Weapon',category:'ranked_weapons',tier:6,icon:null,grades:[0,1,2,3,4,5].map(grade),lowest_price:123456789,total_stock:72000,listing_count:144,delta:-.47,delta_quality:3}],totalCount:1,counts:{all:1,player:1,bot:1,below:1},categories:[{value:'ranked_weapons',count:1}],tiers:[{value:6,count:1}],qualities:[{value:0,count:1}]};
      }
      if (url.pathname === '/api/exchange/config') body = {canConfigure:true,includeNpcBroker:true,botOwnerIds:[],blacklistedOwnerIds:[]};
      if (url.pathname === '/api/exchange/market') {
        const schedule = {enabled:true,exchangeId:'10',nextRunAt:new Date(Date.now()+3600000).toISOString(),lastRunAt:'',lastRunStatus:'',lastRunDetail:''};
        body={capabilities:{exchangeMarket:true},canWrite:true,plan:{available:true,rows:1},seed:schedule,buyback:schedule,settings:{safetyBackups:true}};
      }
      if (url.pathname === '/api/exchange/listings') body = {capabilities:{exchange:true},rows:[
        {order_id:'1',template_id:'FixtureWeapon',owner_id:'55',owner_type:'player',owner_name:'Long Desert Traveller',price:123456789,stock:5000,quality:0},
        {order_id:'2',template_id:'FixtureWeapon',owner_id:'56',owner_type:'player',owner_name:'Another Long Seller Name',price:234567890,stock:15000,quality:0}
      ]};
      if (url.pathname === '/api/exchange/transactions') body = {capabilities:{exchangeHistory:true},rows:[],totalCount:0,summary:{events:0,units:'0',solari:'0',firstCapturedAt:null},retentionDays:90};
      if (url.pathname === '/api/exchange/transactions/overview') body = {capabilities:{exchangeHistory:true},unit:'day',buckets:[],previous:null,topItems:[],parties:{all:0,player:0,bot:0,npc:0},exchangeIds:[]};
      if (url.pathname === '/api/exchange/market/items') body = {capabilities:{exchangeMarket:true},revision:'fixture',rows:[{templateId:'FixtureWeapon',displayName:'Advanced Desert Infantry Weapon',category:'ranked_weapons',qualityLevel:3,price:123456789,listings:2,enabled:true,overridden:false,isNew:false,unsafe:false}]};
      if (url.pathname === '/api/exchange/market/exchanges') body = {rows:[{exchangeId:'10',name:'HarkoVillage_EX',playerListings:12345}]};
      if (url.pathname === '/api/exchange/market/instant-buyback') {
        const item = { templateId:'FixtureWeapon', displayName:'Advanced Desert Infantry Weapon', category:'ranked_weapons', qualityLevel:0, price:999999999, enabled:true, vendorCap:100, botPrice:null };
        body = { enabled:true, exchangeId:'10', dailyLimit:999999999999, hourlyPurchases:10000, ledger:'ready', revision:'fixture', items:[item], today:{spent:'999999999999',purchases:1,lastHour:1},
          recent:[{...item, at:new Date().toISOString(), orderId:'1', units:'1000', unitPrice:'999999999', total:'999999999000'}] };
      }
      if (url.pathname === '/api/bases') body = { rows: [{base_id:'6001',name:'Southern Basin Crafting Outpost',owner_name:'Desert Explorer With A Long Name',base_type:'Advanced Sub-Fief',shared_with:[],map:'HaggaBasin',partition_id:1,piece_count:10000,placeable_count:1200,generatorCount:3,generatorRuntimeSeconds:360000,generators:[]}], totalCount:1, totalBases:1, capabilities:{bases:true,baseDelete:true,baseDeleteQueue:true,generatorRefillQueue:true,waterRefillQueue:true,baseChildAccessQueue:true} };
      if (url.pathname === '/api/bases/6001/water') body = {
        supported: true, containers: [{ type: 'waterTower', name: 'Water Tower', count: 12, stored: 3345667, capacity: 9000000, percent: 37.2 }],
        waterCargo: [{ vehicleId: 5002, name: 'Carrier Water Container', stored: 0, capacity: 3000000, percent: 0, canManage: true, queued: cargoRefillQueued, autoRefillEnabled: false }]
      };
      if (url.pathname === '/api/bases/6001/water-cargo/5002') {
        assert.equal(route.request().postDataJSON().operation, 'refill');
        cargoRefillQueued = true;
        body = { supported: true, result: { ok: true, queued: true } };
      }
      if(['/api/bases/pending-refills','/api/bases/pending-water-refills','/api/bases/pending-deletes','/api/bases/pending-child-access'].includes(url.pathname)) body={supported:true,total:1,pending:[{baseId:'6001',map:'HaggaBasin',partitionId:1,queuedAt:new Date().toISOString(),updates:[{actorId:'100',accessLevel:1}]}],byTarget:[]};
      if (url.pathname.includes('/updates/check-')) body = { task: { id: 'fixture', status: 'succeeded', logLines: [], warnings: [] } };
      if (updatesFixture) {
        if (url.pathname === '/api/updates/check-stack') body.task.logLines = ['Current stack version: 1.4.82', 'Latest release: 1.4.83', 'Update Available'].map(line => ({ line }));
        if (url.pathname === '/api/updates/qa/status') body = { authenticated: true, status: 'authorized', channel: {channel: 'release', label: 'Public Release'}, user: { username: 'ExtraLongUsernameForUpdatesPage', role: 'Core Contributor' } };
        if (url.pathname === '/api/updates/qa/build') body = { shortSha: '1234abcd', ready: true, updateAvailable: true, status: 'Available' };
        if (url.pathname === '/api/updates/auto-game') body = { exitCode: 0, stdout: [
          'Auto updates enabled: 1', 'Check interval minutes: 15', 'Notify players: 1',
          'Notify minutes: 1440,1320,1260,1140,1080,1000,980,900,600,180,120,60', 'Systemd timer: active'
        ].join('\n') };
      }
      return route.fulfill({ json: body });
    }
    if(url.pathname==='/images/items/FixtureWeapon.png')return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect x="6" y="30" width="52" height="4"/></svg>'});
    const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root) || !existsSync(file)) return route.fulfill({ status: 404, body: '' });
    const contentType = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[extname(file)] || 'application/octet-stream';
    return route.fulfill({ contentType, body: readFileSync(file) });
  });
  await page.goto('http://console.test/');
  await page.getByRole('heading',{name:'Startup and Visibility'}).waitFor();
  const tabs = page.getByRole('tablist', {name:'Settings sections'});
  const general = tabs.getByRole('tab',{name:'General'});
  await general.focus();
  await page.keyboard.press('ArrowRight');
  assert.ok(await tabs.getByRole('tab',{name:'Security'}).evaluate(e=>e===document.activeElement));
  assert.equal(await general.getAttribute('aria-selected'),'true','moving focus leaves the selected view intact');
  await page.keyboard.press('Home');
  await page.keyboard.press('End');
  assert.ok(await tabs.getByRole('tab',{name:'Experimental'}).evaluate(e=>e===document.activeElement));
  await select(tabs,'API');
  await main.getByText(/API Keys/).first().waitFor();
  for (const direction of ['ltr','rtl']) {
    await page.evaluate(dir=>document.documentElement.dir=dir,direction);
    for(const [width,height] of sizes){
      await page.setViewportSize({width,height});
      await checkPanelFit(page,'Settings '+direction+' '+width);
      await checkCommunityButtons(page);
      const help=page.getByRole('link',{name:'Get Help',exact:true});
      await help.evaluate(el=>el.scrollIntoView({block:'center'}));
      await help.click({trial:true});
      assert.ok(await help.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}),'last link reachable');
      const rail=page.locator('.sp-rail-nav');
      assert.equal(await rail.getByRole('button').count(),6);
      const pages=page.getByRole('tablist',{name:'Pages',exact:true});
      assert.equal(await pages.getByRole('tab').count(),5);
      assert.equal(await pages.getByRole('tab',{selected:true}).count(),1);
      for(const tab of await pages.getByRole('tab').all())await tab.click({trial:true});
      for(const button of await rail.getByRole('button').all())await button.click({trial:true});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Settings ${direction} ${width}`);
    }
  }
  await page.evaluate(()=>document.documentElement.dir='ltr');
  for (const tab of ['Home', 'Addons', 'Live Map', 'Players', 'Guilds', 'Vehicles', 'Bases', 'Exchange', 'Care Package', 'Backups', 'Server Control', 'Logs', 'Admin Tools', 'Updates']) {
    console.log('Checking', tab);
    updatesFixture = tab === 'Updates';
    await page.evaluate(tab => sessionStorage.setItem('dune-console:active-tab', tab), tab);
    await page.reload();
    await main.locator('h1').first().waitFor();
    await page.waitForTimeout(350);
    if(tab==='Live Map')await page.getByRole('tab',{name:'Deep Desert',exact:true}).waitFor();
    if(tab==='Addons')await main.locator('.sp-addon').first().waitFor();
    if(tab==='Bases')await main.locator('.sp-bases-row.gone').first().waitFor();
    if(tab==='Exchange'){
      await page.getByRole('button',{name:'Show Details for Advanced Desert Infantry Weapon'}).click();
      const detail=main.getByRole('region',{name:'Item Details'});
      await detail.waitFor();
      for (const [width,height] of sizes){
        await page.setViewportSize({width,height});
        await checkPanelFit(page,'Exchange details '+width);
        for(const button of await detail.getByRole('button').all()){
          if(!await button.isVisible())continue;
          assert.ok(await button.evaluate(node=>{const r=node.getBoundingClientRect();return r.left>=-1 && r.right<=innerWidth+1;}),'Exchange actions fit');
        }
      }
      await back();
      await page.getByRole('tab',{name:'Instant Buyback',exact:true}).click();
      const buyback=main.getByRole('tabpanel',{name:'Instant Buyback'});
      await buyback.getByRole('spinbutton').first().waitFor();
      for (const [width,height] of [[320,740],[390,844],[480,800],[844,390],[1024,600],[1440,900]]) {
        await page.setViewportSize({width,height});
        await checkPanelFit(page,`Instant Buyback at ${width}px`);
        await buyback.getByRole('spinbutton',{name:'Daily Solari Limit'}).hover();
        for (const input of await buyback.getByRole('spinbutton').all()) {
          assert.ok(await input.evaluate(el=>el.scrollWidth<=el.clientWidth+1),`Buyback amount is readable at ${width}px`);
        }
        const remove = buyback.getByRole('button',{name:/^Remove /});
        await remove.evaluate(el=>el.scrollIntoView({block:'center'}));
        await remove.click({trial:true});
      }
      await page.getByRole('tab',{name:'Bot Items',exact:true}).click();
      await main.getByRole('spinbutton',{name:/Advanced Desert Infantry Weapon.*Price/}).first().waitFor();
    }
    if(tab==='Care Package')await main.locator('.sp-cp-item').first().waitFor();
    if(tab==='Admin Tools')await main.getByRole('button',{name:'Scheduled Message',exact:true}).first().click();
    if (tab === 'Updates') {
      await page.locator('.stack-version-button').filter({ hasText: 'v1.4.82 > v1.4.83' }).waitFor();
      await main.getByRole('button',{name:'Remove 60 min'}).waitFor();
      await main.getByRole('combobox',{name:'Check for Updates Every'}).selectOption({label:'Every 30 Minutes'});
      await page.locator('.sp-updates-bar').waitFor();
    }
    for (const [width,height] of sizes) {
      await page.setViewportSize({width,height});
      // The columns follow the new width one frame later.
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      if(tab==='Addons'){
        const addon=main.getByRole('listitem',{name:'Community Addon'});
        await addon.getByRole('button',{name:/Details for/}).press('Enter');
        await record.waitFor();
        await checkPanelFit(page,'Addon details '+width);
        await back();
      }
      assert.equal(await page.getByText('Could not load this section.',{exact:true}).count(),0,tab);
      if(['Players','Guilds','Bases','Vehicles','Care Package','Exchange'].includes(tab)){
        const list=main.locator(({
          Players:'.sp-pl-row',Guilds:'.sp-gd-card',Bases:'.sp-bases-row',Vehicles:'.sp-vehicles-card',
          'Care Package':'.sp-cp-item',Exchange:'.sp-ex-bot'
        })[tab]+':visible');
        await list.first().waitFor();
        for(const row of [list.first(),list.last()]){
          assert.ok(await row.evaluate(node=>{
            const box=node.getBoundingClientRect();
            return box.left>=-1 && box.right<=innerWidth+1 && node.scrollWidth<=node.clientWidth+1
              && Array.from(node.querySelectorAll('button,input,select')).every(control=>{
                const r=control.getBoundingClientRect();
                return !r.width || (r.left>=box.left-1 && r.right<=box.right+1);
              });
          }),`${tab} controls stay inside row at ${width}px`);
        }
        if(tab==='Bases'){
          const state=list.first().locator('.sp-bases-state');
          assert.equal(await state.locator('.sp-badge').count(),1,'queued deletion has priority');
        }
        if(tab==='Care Package')assert.ok(await list.first().getByRole('button').count()>=4,'reorder, remove, increase, decrease');
      }
      await checkPanelFit(page,`${tab} at ${width}px`);
      if(tab==='Updates'){
        assert.ok(await page.locator('.stack-version-button').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'version fits');
        await page.getByRole('button',{name:'Remove 60 min'}).click({trial:true});
        await page.locator('.sp-updates-bar .primary').click({trial:true});
        // A phone may keep the rare commands together in the menu More.
        await main.getByRole('button',{name:/^(More|Maintenance)$/}).click();
        const logout=page.getByRole('menuitem',{name:/Log[ ]?out|Sign Out/i});
        await logout.click({trial:true});
        await logout.press('Escape');
        await page.getByRole('menu').waitFor({state:'hidden'});
      }
      if(tab==='Live Map'){
        for(const map of ['Hagga Basin','Deep Desert']){
          await page.getByRole('tab',{name:map,exact:true}).click();
          const controls=main.locator('[role=tablist][aria-label=Map] button, .sp-live-float>.sp-btn[aria-haspopup=menu]');
          const boxes=await controls.evaluateAll(elements=>elements.map(el=>{
            const range=document.createRange();
            range.selectNodeContents(el.querySelector('span')||el);
            return {
              height:el.getBoundingClientRect().height,
              scroll:el.scrollWidth,client:el.clientWidth,
              lines:new Set([...range.getClientRects()].map(rect=>rect.top)).size
            };
          }));
          assert.equal(boxes.length,3,'both map buttons and the partition dropdown are exercised');
          assert.equal(boxes[0].height,boxes[1].height,'map tab heights match');
          assert.ok(boxes.every(r=>r.height>=36),'map and partition controls are usable');
          assert.ok(boxes[2].scroll<=boxes[2].client,'partition name fits its menu button');
          for(const box of boxes.slice(0,2)){
            assert.equal(box.lines,1,'map names stay on one line');
            assert.ok(box.scroll<=box.client,'map name is not clipped');
          }
        }
      }
      if(tab==='Backups'){
        await select(main,'Database');
        for(const input of await main.locator('input:visible, select:visible').all()){
          assert.ok(await input.evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1),'backup value remains readable');
        }
      }
      if(tab==='Home'||tab==='Server Control'){
        const restart=main.getByRole('button',{name:'Restart Battlegroup',exact:true});
        assert.ok(await restart.evaluate(el=>{
          const r=el.getBoundingClientRect();
          const text=Array.from(el.childNodes).find(child=>child.textContent.includes('Restart Battlegroup'));
          const range=document.createRange();range.selectNodeContents(text);
          return new Set(Array.from(range.getClientRects(),x=>Math.round(x.y))).size===1
            && r.left>=-1&&r.right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1;
        }),tab+' shows Restart Battlegroup on one line at '+width);
      }
      if(tab==='Logs'){
        const clock=main.getByRole('switch',{name:'Local Time'});
        const before=await clock.boundingBox();
        const layout=await main.locator('.sp-logs-layout').boundingBox();
        const title=await main.locator('h1').boundingBox();
        assert.ok(before.y+before.height<=layout.y+1&&(before.x>title.x||before.y>=title.y+title.height),'clock stays above the log body without obscuring the heading');
        assert.ok(before.width<=240,'clock remains compact');
        await clock.click();
        assert.ok(Math.abs((await clock.boundingBox()).width-before.width)<=1,'clock width stable');
        const clear=main.getByRole('button',{name:'Clear',exact:true});
        await clear.click({trial:true});
        assert.equal(await clear.evaluate(el=>el===el.parentElement.lastElementChild),true,'Clear is last');
        await main.getByRole('button',{name:/^(Pause|Resume) Live Log/}).click({trial:true});
      }
      if(tab==='Admin Tools')for(const input of await page.locator('input:visible,select:visible').all()){
        assert.ok(await input.evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1),'schedule input fits');
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${tab} fits ${width}px`);
    }
    if (tab === 'Home') await checkLauncherLoading(page);
    if (tab === 'Vehicles') {
      await page.getByRole('button', { name: 'View Contents' }).click();
      const cargo=record.getByRole('group',{name:/slots used/});
      await cargo.waitFor();
      for (const [width, height] of [[320, 568], [568, 320], [390, 350]]) {
        await page.setViewportSize({ width, height });
        await cargo.getByRole('button').first().click({trial:true});
        await record.getByRole('button',{name:'Back',exact:true}).click({trial:true});
      }
      await page.keyboard.press('Escape');
    }
    if (tab === 'Live Map') {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.getByRole('tab', { name: 'Hagga Basin', exact: true }).click();
      await page.locator('.live-map-marker.marker-player').first().press('Enter');
      const popup = page.locator('.live-map-marker-overlay');
      await popup.waitFor();
      for (const [width, height] of [[390, 844], [320, 568], [844, 390], [390, 350]]) {
        await page.setViewportSize({ width, height });
        await page.waitForFunction(() => {
          const frame = document.querySelector('.live-map-frame').getBoundingClientRect();
          const panel = document.querySelector('.live-map-marker-overlay')?.getBoundingClientRect();
          return panel && panel.left >= frame.left && panel.top >= frame.top
            && panel.right <= frame.right && panel.bottom <= frame.bottom;
        }, null, { timeout: 3000 });
      }
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    }
    if(tab==='Backups'){
      await checkBackupActions(page,'Database');
      await select(main,'System');
      await checkBackupActions(page,'System');
    }
    if (tab === 'Bases') {
      await main.getByRole('button',{name:'Open Southern Basin Crafting Outpost'}).click();
      assert.ok(await record.locator('.sp-badge').count()>=3,'queued deletion, refill and permission changes');
      await record.getByRole('button',{name:'Cancel Queued Refill'}).hover();
      await record.getByRole('button',{name:'More Base Actions'}).click();
      await page.getByRole('menuitem',{name:'Discard Queued Permission Changes'}).hover();
      await page.getByRole('menuitem',{name:'Discard Queued Permission Changes'}).press('Escape');
      await select(record,'Power and Water');
      const cargo = page.getByRole('region', { name: 'Vehicle Water Cargo' });
      const toggle = cargo.getByRole('switch',{name:'Automatic Refill'});
      for (const actionName of ['Fill Cargo', 'Cancel Queued Refill']) {
        const action = cargo.getByRole('button', { name: actionName, exact: true });
        await action.waitFor();
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height });
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'expanded base controls stay in the table scrollport');
          // The record settles its width a moment after a resize; measure once it stands still.
          await cargo.evaluate(async element => {
            for (let last = -1, tries = 0; tries < 40 && last !== element.getBoundingClientRect().width; tries += 1) {
              last = element.getBoundingClientRect().width;
              await new Promise(done => setTimeout(done, 60));
            }
          });
          const [switchBox, actionBox] = await Promise.all([toggle.boundingBox(), action.boundingBox()]);
          if (actionBox.y < switchBox.y + switchBox.height) {
            const centerGap = Math.abs((switchBox.y + switchBox.height / 2) - (actionBox.y + actionBox.height / 2));
            assert.ok(centerGap <= 1, `${actionName} aligns with the cargo switch at ${width}px`);
          } else {
            assert.ok(actionBox.y>=switchBox.y+switchBox.height,'stacked refill controls do not overlap');
          }
          for (const control of [toggle, action]) {
            assert.ok(await control.evaluate(element => {
              const bounds = element.getBoundingClientRect();
              const card = element.closest('.sp-bases-cargo').getBoundingClientRect();
              return bounds.left >= card.left && bounds.right <= card.right + 1;
            }), `cargo control fits its card at ${width}px`);
          }
        }
        if (actionName === 'Fill Cargo') await action.click();
      }
    }
    if(tab==='Guilds'){
      const card=main.locator('.sp-gd-card').first();
      await card.press('Enter');
      const guild=main.locator('.sp-gd-detail');
      const sections=guild.getByRole('tablist',{name:'Guild Sections'});
      const back=guild.getByRole('button',{name:'Back to Guilds'});
      await sections.waitFor();
      assert.equal(await dialog.count(),0,'Guild details stay in the main view');
      assert.equal(await sections.getByRole('tab').count(),8);
      for(const [width,height] of sizes){
        await page.setViewportSize({width,height});
        await checkPanelFit(page,'Guild details '+width);
        assert.ok(await guild.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Guild details fit at '+width);
        for(const row of await guild.locator('.sp-gd-member').all()){
          assert.ok(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Member actions fit at '+width);
        }
        await back.click({trial:true});
      }
      await back.press('Enter');
      await guild.waitFor({state:'hidden'});
      assert.ok(await card.evaluate(el=>el===document.activeElement),'return restores focus to the guild');
    }
    if(tab==='Players'){
      const views = page.getByRole('tablist', { name: 'Players view' });
      const activePlayers=views.getByRole('tab',{name:'Roster'});
      await activePlayers.focus();
      await page.keyboard.press('End');
      assert.ok(await views.getByRole('tab',{name:'Deleted'}).evaluate(el=>el===document.activeElement));
      await page.keyboard.press('Home');
      assert.ok(await activePlayers.evaluate(el => el === document.activeElement));
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        const rects = await views.getByRole('tab').evaluateAll(tabs => tabs.map(tab => {
          const {x,y,width,height}=tab.getBoundingClientRect();
          return {x,y,width,height,fits:tab.scrollWidth<=tab.clientWidth+1};
        }));
        assert.equal(rects.length,4);
        assert.ok(rects.every(r=>r.fits&&r.x>=0&&r.x+r.width<=width+1&&r.height>=32),'Player tabs fit at '+width);
        if(width>=1920)assert.ok(rects.every(r=>r.y===rects[0].y),'Player tabs stay on a single line');
      }
      await main.getByRole('button',{name:'Desert Explorer With A Long Name',exact:true}).click();
      const profile=main.locator('.sp-player-expanded');
      assert.equal(await dialog.count(),0,'Player details stay in the main view');
      const sections=profile.getByRole('tablist',{name:'Player Sections'});
      const back=profile.getByRole('button',{name:'Back to Players'});
      await back.waitFor();
      await sections.waitFor();
      assert.equal(await sections.getByRole('tab').count(),5);
      await select(sections,'Progress');
      for(const section of ['Crafting','Research','Skills','Journey']){
        await profile.locator(`button[data-tool="${section}"]`).click();
        const icons = page.locator('.playerAdmin_iconRailButton:has(img)');
        await icons.first().waitFor();
        await icons.last().hover();
        assert.ok(await icons.evaluateAll(buttons => buttons.every(button => {
          const style = getComputedStyle(button);
          return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.backgroundImage === 'none';
        })), section + ' icons have no square backplates, even when selected or hovered');
      }
      for(const [section,selector] of [['Inventory','.sp-pl-items'],['Crafting','.playerAdmin_craftingTable'],['Research','.playerAdmin_researchTable'],['Blueprints','.blueprints-table']]){
        await select(sections,section==='Inventory'?'Inventory':section==='Blueprints'?'Assets':'Progress');
        if(section!=='Inventory')await profile.locator(`button[data-tool="${section}"]`).click();
        const table=profile.locator(selector);
        await table.locator(section==='Inventory'?'.sp-pl-item':'tbody tr').first().waitFor();
        for(const [width,height]of sizes){
          await page.setViewportSize({width,height});
          await checkPanelFit(page,`${section} at ${width}px`);
          assert.ok(await table.evaluate(e=>e.offsetWidth<=e.parentElement.clientWidth+1),`${section} fits its panel without horizontal scrolling`);
          if(section!=='Inventory')for(const cell of await table.locator('th').all())assert.ok(await cell.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'headings fit');
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${section} detail panel fits ${width}px`);
          assert.ok(await profile.locator('.playerAdmin_container').evaluate(e=>e.scrollWidth<=e.clientWidth+1),`${section} dossier fits`);
          if(section==='Research'){
            const states=await table.locator('.playerAdmin_stateActionButton').evaluateAll(buttons=>buttons.map(b=>[b.disabled,b.getBoundingClientRect().width]));
            assert.equal(new Set(states.map(([disabled])=>disabled)).size,2,'locked and unlocked fixtures');
            assert.equal(new Set(states.map(([,width])=>width)).size,1,'unlock state never changes the action width');
          }
          for(const rail of await page.locator('.playerAdmin_iconRailItems:visible').all()){
            assert.ok(await rail.evaluate(items => {
              const rail = items.parentElement;
              const rule = getComputedStyle(rail, '::before');
              const icon = items.querySelector('button')?.getBoundingClientRect();
              const center = rail.getBoundingClientRect().top + parseFloat(rule.top) * (rail.currentCSSZoom || 1);
              return rule.display !== 'none' && rule.backgroundImage.includes('linear-gradient')
                && parseFloat(rule.height) > 0 && icon && Math.abs(center - icon.top - icon.height / 2) <= 1;
            }), `${section} gold rule runs behind the category icons at ${width}px`);
            assert.ok(await rail.evaluate(e=>e.scrollWidth<=e.clientWidth+1),`${section} categories fit without clipping or scrolling`);
            for(const item of await rail.locator('button,.playerAdmin_iconRailLabel').all())assert.ok(await item.evaluate(e=>{const r=e.getBoundingClientRect(),c=e.closest('.playerAdmin_iconRailItems').getBoundingClientRect();return r.left>=c.left&&r.right<=c.right+1}),`${section} category icons and label remain visible`);
          }
        }
        if(section==='Blueprints'){
          await page.getByRole('tab',{name:'Browse Blueprints'}).click();
          const group=page.locator('.community-blueprint-actions').first();
          await group.waitFor();
          for(const width of [390,1280,1440]){
            await page.setViewportSize({width,height:850});
            await checkPanelFit(page,'Community Blueprints');
            const widths=await group.locator('button').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().width));
            assert.equal(widths.length,2);
            assert.ok(Math.abs(widths[0]-widths[1])<1,'Details and Install have equal widths');
          }
        }
        if(section==='Inventory'){
          await profile.getByRole('button',{name:/Give Items$/}).first().click();
          await page.locator('.catalog-item-option').filter({hasText:'Plant Fiber'}).click();
          await page.getByRole('button',{name:'Add Item',exact:true}).click();
          const packageTable=page.locator('.playerAdmin_itemsTable table');
          await packageTable.getByRole('button',{name:'Edit',exact:true}).click();
          for(const [width,height]of sizes){
            await page.setViewportSize({width,height});
            await checkPanelFit(page,'Give Items '+width);
            if(width>=1280)assert.ok(await packageTable.evaluate(e=>e.offsetWidth<=e.parentElement.clientWidth+1),'Give Items draft fits its panel');
            for(const cell of await packageTable.locator('th').all())assert.ok(await cell.evaluate(e=>e.scrollWidth<=e.clientWidth+1),`Give Items ${await cell.textContent()} heading fits at ${width}px`);
            for(const control of await packageTable.locator('button,input,select').all())assert.ok(await control.evaluate(e=>{const r=e.getBoundingClientRect(),c=e.closest('td').getBoundingClientRect();return r.left>=c.left&&r.right<=c.right+1}),'Give Items edit controls stay in their cells');
          }
        }
      }
      await select(sections,'Admin');
      await profile.getByRole('tabpanel',{name:'Admin'}).waitFor();
      for(const [width,height]of sizes){
        await page.setViewportSize({width,height});
        assert.equal(await page.getByText('Could not load this section.',{exact:true}).count(),0,'Player Admin rendered');
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Player Admin fits ${width}px`);
        for(const control of await page.locator('.playerAdmin_content button,.playerAdmin_content input,.playerAdmin_content select').all()){
          if(!await control.isVisible())continue;
          assert.ok(await control.evaluate(e=>{const r=e.getBoundingClientRect(),c=e.closest('.playerAdmin_content').getBoundingClientRect();return r.left>=c.left&&r.right<=c.right+1}),'Player Admin controls stay inside the panel');
        }
      }
      await back.focus();
      await page.keyboard.press('Enter');
      await profile.waitFor({state:'hidden'});
      assert.ok(await main.locator('.sp-pl-row [data-player]:focus').count(),'return restores focus to the player');
    }
  }
  updatesFixture = false;
  await page.evaluate(()=>sessionStorage.setItem('dune-console:active-tab','Maps'));
  await page.reload();
  await main.getByRole('button',{name:'Modifiers for All Maps'}).click();
  for(const [width,height]of sizes){
    await page.setViewportSize({width,height});
    await checkPanelFit(page,'Modifiers '+width);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'modifier controls fit');
  }
  await closeDetails();
  for(const [name,selector]of [['Active Spice Fields','.spicefields-table'],['CHOAM Terminals','.choam-terminals-table']]){
    await main.getByRole('button',{name,exact:true}).click();
    const table=page.locator(selector);
    await table.locator('tbody tr').first().waitFor();
    for(const [width,height]of sizes){
      await page.setViewportSize({width,height});
      if(width>=1280)assert.ok(await table.evaluate(e=>e.offsetWidth<=e.parentElement.clientWidth+1),`${name} fits its panel`);
      for(const cell of await table.locator('th').all())assert.ok(await cell.evaluate(e=>e.scrollWidth<=e.clientWidth+1),`${name} heading fits`);
      for(const control of await table.locator('button,input,select').all())assert.ok(await control.evaluate(e=>{const r=e.getBoundingClientRect(),c=e.closest('td,th').getBoundingClientRect();return r.left>=c.left&&r.right<=c.right+1}),`${name} controls stay in their columns`);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${name} fits ${width}px`);
    }
    if(name==='CHOAM Terminals'){
      await page.getByRole('button',{name:'Set Position',exact:true}).click();
      for(const [width,height]of sizes){
        await page.setViewportSize({width,height});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`CHOAM position editor fits ${width}px`);
      }
    }
    await closeDetails();
  }
  firstRun=true;
  await page.reload();
  await page.locator('.setup-stage h2').waitFor();
  for(const [width,height]of sizes){
    await page.setViewportSize({width,height});
    if(width<=900){
      await checkPanelFit(page,'Setup '+width);
      const stepper=page.locator('.setup-stepper');
      assert.equal(await stepper.locator('.setup-step').count(),await stepper.locator('.setup-step-dot').count(),'every setup step keeps its dot');
      assert.ok((await stepper.boundingBox()).height<=120,'step bar leaves room for the active form');
      const actions=await page.locator('.setup-controls button').evaluateAll(es=>es.map(e=>e.getBoundingClientRect().y));
      assert.ok(Math.max(...actions)-Math.min(...actions)<1,'Back and Next share a row');
    }
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'setup fits the viewport');
  }
  assert.deepEqual(errors, []);
  console.log('PASS navigation, player details, table fit, headers, both Live Map choices, backup actions and controls at '+sizes.length+' viewport sizes');
} finally { await browser.close(); }
