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
  const overflow=await page.evaluate(()=>Array.from(document.querySelectorAll('table,[role="tablist"],.modifier-topics,.logs-service-list,.table-wrap,.market-details,.market-seller-list,.market-seller-values,.market-details-actions'))
    .map(el=>el.matches('table')?el.parentElement:el)
    .filter(el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth+1)
    .map(el=>[el.className, el.scrollWidth-el.clientWidth]));
  assert.deepEqual(overflow,[],`${label} fits its panel`);
}
// A fixed-layout table can report the correct width while its last cell clips
// all three operations. Test real geometry and hit targets without invoking them.
async function checkBackupActions(page,selector,label) {
  const table=page.locator(selector);
  await table.locator('tbody tr').last().waitFor();
  for(const [width,height] of sizes) {
    await page.setViewportSize({width,height});
    await checkPanelFit(page,`${label} at ${width}px`);
    const issues=await table.evaluate(t=>{
      const wrap=t.parentElement, errors=[];
      const inside=(outer,inner)=>inner.width>0 && inner.left>=outer.left-1 && inner.right<=outer.right+1;
      const rows=t.tBodies[0].rows;
      for(const row of [rows[0],rows[rows.length-1]]) {
        const cell=row.querySelector('.backup-table-actions');
        const controls=cell.querySelectorAll('button,a');
        if(controls.length!==3)errors.push('missing action');
        cell.scrollIntoView({block:'center',inline:'nearest'});
        const box=wrap.getBoundingClientRect(),bounds=cell.getBoundingClientRect();
        if(wrap.scrollLeft || !inside(box,bounds))errors.push('hidden action column');
        for(const control of controls) {
          const r=control.getBoundingClientRect();
          const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
          if(!inside(bounds,r)||!inside(box,r)||!control.contains(hit))errors.push(control.title);
        }
      }
      return errors;
    });
    assert.deepEqual(issues,[],`${label} actions are reachable at ${width}px`);
  }
}
async function checkCommunityButtons(page) {
  const artwork=await page.locator('.topbar-links a.community-button').evaluateAll(links=>links.map(el=>getComputedStyle(el).backgroundImage));
  assert.equal(artwork.filter(bg=>bg.includes('gradient')).length,2,'Discord and Support keep their colorful backgrounds');
  const buttons = await page.locator('.topbar-links .community-button:visible').evaluateAll(elements => elements.map(element => ({height:element.getBoundingClientRect().height,weight:getComputedStyle(element).fontWeight})));
  assert.equal(buttons.length,4,'language, layout, Discord and Support controls are present');
  assert.ok(Math.max(...buttons.map(button=>button.height))-Math.min(...buttons.map(button=>button.height))<=1,'community controls share the same height');
  assert.ok(buttons.every(button=>button.weight==='500'),'community controls share the medium label weight');
}
// Hold each lazy import so even a fast local build exercises the pending UI.
async function checkLauncherLoading(page) {
  const status = page.locator('.home-status-block');
  for (const name of ['Console Language', 'Skin & Layout Studio']) {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const module = /\/(LanguagePanel|SkinStudioModal)-[^/]+\.js$/;
    const delay = async route => { await pending; await route.fallback(); };
    await page.route(module, delay);
    const panel = page.locator('.tab-loading-panel');
    try {
      const before = await status.boundingBox();
      await page.getByRole('button', {name, exact:true}).click();
      await panel.waitFor();
      assert.equal((await status.boundingBox()).y, before.y, name + ' leaves Battlegroup Status in place');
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
let firstRun = false;
let cargoRefillQueued = false;
let updatesFixture = false;
try {
  const page = await browser.newPage({ hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if(message.type()==='error') errors.push(message.text()); });
  await page.addInitScript(() => { if(!sessionStorage.getItem('dune-console:active-tab')) sessionStorage.setItem('dune-console:active-tab', 'Settings'); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'console.test') return route.abort();
    if (url.pathname.startsWith('/api/')) {
      let body = { ok: true, stdout: '', items: [], keys: [], areas: [], addons: [], players: [], pending: [], byTarget: [], tasks: [] };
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
    const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root) || !existsSync(file)) return route.fulfill({ status: 404, body: '' });
    const contentType = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[extname(file)] || 'application/octet-stream';
    return route.fulfill({ contentType, body: readFileSync(file) });
  });
  await page.goto('http://console.test/');
  await page.getByRole('button', { name: 'Collapse Server Startup' }).waitFor();
  const tabs = page.getByRole('tablist', {name:'Settings sections'});
  const general = tabs.getByRole('tab',{name:'General'});
  await general.focus();
  await page.keyboard.press('ArrowRight');
  assert.ok(await tabs.getByRole('tab',{name:'Security'}).evaluate(e=>e===document.activeElement));
  assert.equal(await general.getAttribute('aria-selected'),'true','moving focus leaves the selected view intact');
  await page.keyboard.press('Home');
  await page.keyboard.press('End');
  assert.ok(await tabs.getByRole('tab',{name:'System'}).evaluate(e=>e===document.activeElement));
  await tabs.getByRole('tab',{name:'API & Integrations'}).click();
  const sections = await page.getByRole('button', { name: /^Expand / }).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  for (const name of sections) await page.getByRole('button', { name, exact: true }).click();
  await page.getByRole('button',{name:'Create Key',exact:true}).waitFor();
  const sidebarLayout = await page.evaluate(() => ({ minHeight: document.querySelector('.app-shell > main').style.minHeight, direction: document.documentElement.dir }));
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    for (const direction of ['ltr', 'rtl']) {
      await page.evaluate(direction => {
        document.documentElement.dir = direction;
        document.querySelector('.app-shell > main').style.minHeight = '3200px';
      }, direction);
      const gap = await page.evaluate(() => document.querySelector('.app-shell').getBoundingClientRect().bottom - document.querySelector('.sidebar').getBoundingClientRect().bottom);
      assert.ok(Math.abs(gap) < 1, `sidebar divider reaches the bottom of a long page at ${width}px (${direction})`);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const bottom = await page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().bottom);
      assert.ok(Math.abs(bottom - 800) < 1, 'sidebar divider remains visible at the bottom of the page');
    }
  }
  await page.evaluate(original => {
    document.querySelector('.app-shell > main').style.minHeight = original.minHeight;
    document.documentElement.dir = original.direction;
    window.scrollTo(0, 0);
  }, sidebarLayout);
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await checkCommunityButtons(page);
    const toggle = page.getByRole('button', { name: 'Open navigation' });
    if (width <= 900 && await toggle.isVisible()) {
      await toggle.click();
      await page.keyboard.press('Escape');
      assert.ok(await toggle.evaluate(e=>e===document.activeElement),'Escape returns focus to navigation');
      await toggle.tap();
    }
    for (const selector of ['.sidebar', '.sidebar-nav']) {
      assert.equal(await page.locator(selector).evaluate(el => getComputedStyle(el).overflowY), 'visible', `${selector} must not have its own scrolling area`);
    }
    const help = page.locator('.sidebar-nav').getByRole('link', { name: 'Get Help', exact: true });
    await help.scrollIntoViewIfNeeded();
    const bounds = await help.boundingBox();
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= height, `last navigation link reachable at ${width}x${height}`);
    assert.equal(await help.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), true, 'link is not clipped by the navigation');
    assert.equal(await page.locator('.sidebar-nav').evaluate(el => el.scrollTop), 0, 'navigation uses page scrolling');
    if (width <= 900) {
      await page.getByRole('button', { name: 'Close navigation' }).click();
      assert.equal(await page.locator('.sidebar-nav').isVisible(), false);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no page overflow');
  }
  for (const tab of ['Home', 'Addons', 'Live Map', 'Players', 'Guilds', 'Vehicles', 'Bases', 'Exchange', 'Care Package', 'Backups', 'Server Control', 'Logs', 'Admin Tools', 'Updates']) {
    console.log('Checking', tab);
    updatesFixture = tab === 'Updates';
    await page.evaluate(tab => sessionStorage.setItem('dune-console:active-tab', tab), tab);
    await page.reload();
    await page.locator('main h2').first().waitFor();
    if(tab==='Live Map') await page.getByRole('button',{name:'Deep Desert',exact:true}).waitFor();
    if(tab==='Addons')await page.locator('.addon-description-measure').waitFor({state:'attached'});
    if(tab==='Bases') await page.getByRole('button',{name:'Discard Queued Permission Changes',exact:true}).waitFor();
    if(tab==='Exchange'){
      await page.getByRole('button',{name:'Show Details for Advanced Desert Infantry Weapon'}).click();
      const detail=page.getByRole('complementary',{name:'Item Details'});
      await detail.getByText('Long Desert Traveller',{exact:true}).waitFor();
      for(const [width,height] of [[320,740],[390,844],[768,1024],[1440,900]]) {
        await page.setViewportSize({width,height});
        await checkPanelFit(page,`Market item details at ${width}px`);
        for(const name of ['Close Details','Edit Bot Price','View Transactions','Hide Seller Long Desert Traveller','Hide Seller Another Long Seller Name']) {
          const button=detail.getByRole('button',{name,exact:true});
          await button.scrollIntoViewIfNeeded();
          assert.ok(await button.evaluate((el)=>{
            const box=el.getBoundingClientRect(), outer=el.closest('.market-details').getBoundingClientRect();
            const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
            return box.width>=44 && box.left>=outer.left-1 && box.right<=outer.right+1 && el.contains(hit);
          }), `${name} is fully reachable at ${width}px`);
        }
      }
      await detail.getByRole('button',{name:'Close Details'}).click();
      await page.getByRole('tab',{name:'Instant Buyback',exact:true}).click();
      const buyback = page.locator('#exchange-panel-instant-buyback');
      await buyback.getByText('12,345 Player Listings').waitFor();
      for (const [width,height] of [[320,740],[390,844],[480,800],[844,390],[1024,600],[1440,900]]) {
        await page.setViewportSize({width,height});
        await checkPanelFit(page,`Instant Buyback at ${width}px`);
        const help = buyback.getByRole('button',{name:'How Instant Buyback Works'});
        await help.evaluate(el=>el.scrollIntoView({block:'center'}));
        await help.tap();
        const box = await page.locator('#instant-buyback-help').boundingBox();
        assert.ok(box.x >= 0 && box.x+box.width <= width+1,`Buyback help stays on screen at ${width}px`);
        await page.keyboard.press('Escape');
        for (const input of await buyback.getByRole('spinbutton').all()) {
          assert.ok(await input.evaluate(el=>el.scrollWidth<=el.clientWidth+1),`Buyback amount is readable at ${width}px`);
        }
        const remove = buyback.getByRole('button',{name:/^Remove /});
        await remove.evaluate(el=>el.scrollIntoView({block:'center'}));
        await remove.click({trial:true});
      }
      await page.getByRole('tab',{name:'Bot Items',exact:true}).click();
      await page.getByLabel('Advanced Desert Infantry Weapon Grade 3 Price',{exact:true}).waitFor();
    }
    if(tab==='Care Package')await page.getByRole('button',{name:'Edit',exact:true}).click();
    if(tab==='Admin Tools') await page.getByRole('tab',{name:'Restart Schedule',exact:true}).click();
    if (tab === 'Updates') {
      await page.locator('.stack-version-button').filter({ hasText: 'v1.4.82 > v1.4.83' }).waitFor();
      await page.locator('.updates-time').nth(11).waitFor();
      await page.getByRole('spinbutton', { name: 'Check for Updates Every' }).fill('30');
      await page.locator('.updates-save-bar').waitFor();
    }
    for (const [width,height] of sizes) {
      await page.setViewportSize({width,height});
      if(tab==='Addons'){
        await page.waitForFunction(()=>{const e=document.querySelector('.addon-description-measure');return (e.scrollWidth>e.clientWidth+1)===Boolean(document.querySelector('.addon-description-more'));});
        assert.equal(await page.locator('.addon-description-toggle').count(),0,'no icon disclosure remains');
        const more=page.getByRole('button',{name:'More',exact:true});
        if(await more.count()){
          assert.equal(await page.locator('.addon-description-text').evaluate(e=>getComputedStyle(e).textOverflow),'ellipsis');
          await more.click();
          assert.equal(await page.locator('.addon-description-text').evaluate(e=>getComputedStyle(e).whiteSpace),'normal');
          await page.getByRole('button',{name:'Less',exact:true}).click();
        }
      }
      assert.equal(await page.getByText('Could not load this section.', {exact:true}).count(),0,`${tab} rendered`);
      if (width<=560 && ['Players','Bases'].includes(tab)) {
        const pagination=page.locator('.database-pagination-controls').first();
        assert.ok((await pagination.boundingBox()).height<110,'phone pagination uses two compact rows');
        const buttons=await pagination.locator('button').all();
        const boxes=await Promise.all(buttons.map(button=>button.boundingBox()));
        assert.ok(Math.max(...boxes.map(r=>r.y))-Math.min(...boxes.map(r=>r.y))<2,'paging buttons remain on the same row');
        const search=page.locator(tab==='Players'?'.players-search-field':'.bases-search-row');
        assert.ok((await search.locator('input').boundingBox()).width>width*.7,'phone search field has readable width');
        for(const button of await search.locator('button').all())assert.ok((await button.boundingBox()).width>=100,'search actions retain readable captions');
      }
      if(tab==='Bases' && width<=1800){
        await checkPanelFit(page, 'Bases at ' + width + 'px');
        // Measure both edges in one frame after the table's ResizeObserver runs.
        const gap = await page.locator('.bases-table').evaluate(table =>
          table.tBodies[0].rows[0].getBoundingClientRect().top - table.tHead.getBoundingClientRect().bottom
        );
        assert.ok(gap >= -1, 'mobile table header never covers the first base at ' + width + 'px');
        assert.ok((await page.locator('.bases-table tbody tr').first().locator('td').nth(4).boundingBox()).width>=85,'base owner names have readable column width');
        for(const cell of await page.locator('.bases-table thead th').all()) assert.ok(await cell.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'base column headings never overlap');
      }
      if(tab==='Bases'){
        const cell=page.locator('.bases-actions-column').last();
        assert.equal(await cell.getByRole('button').count(),5,'all four queued controls and the download action are present');
        for(const button of await cell.getByRole('button').all()){
          const fits=await button.evaluate(e=>{const b=e.getBoundingClientRect(),c=e.closest('td').getBoundingClientRect();return b.left>=c.left&&b.right<=c.right&&b.top>=c.top&&b.bottom<=c.bottom});
          assert.ok(fits,'queued action remains inside its column');
          await button.scrollIntoViewIfNeeded();
          assert.ok(await button.evaluate(e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}),'queued action remains reachable after scrolling');
        }
      }
      await checkPanelFit(page,`${tab} at ${width}px`);
      if (tab === 'Updates') {
        assert.ok(await page.locator('.stack-version-button').evaluate(e => e.scrollWidth <= e.clientWidth + 1), `Both versions fit at ${width}px`);
        const updates = page.locator('.updates-panel');
        const overflow = await updates.locator('.updates-heading, .updates-setting > div, .updates-setting strong, .updates-flow li, button').evaluateAll(
          elements => elements.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.className || e.textContent)
        );
        assert.deepEqual(overflow, [], `Update settings and actions fit at ${width}px`);
        for (const name of ['Logout', 'Remove 60 min', 'Save Auto Updates']) {
          const action = updates.getByRole('button', { name, exact: true });
          await action.evaluate(e => e.scrollIntoView({ block: 'center' }));
          await action.click({ trial: true });
        }
      }
      if(['Players','Guilds','Vehicles','Bases'].includes(tab)){
        for(const th of await page.locator('.table-wrap').first().locator('thead th').all())assert.ok(await th.evaluate(e=>e.scrollWidth<=e.clientWidth+1),`${tab} heading ${await th.textContent()} fits at ${width}px`);
      }
      if(tab==='Live Map'){
        for(const map of ['Hagga Basin','Deep Desert']){
          await page.getByRole('button',{name:map,exact:true}).click();
          const controls=page.locator('.live-map-view-controls');
          const boxes=await controls.locator('button,select').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return {height:r.height,width:r.width,scroll:e.scrollWidth,client:e.clientWidth,whiteSpace:getComputedStyle(e).whiteSpace,tag:e.tagName}}));
          assert.equal(boxes.length,3,'both map buttons and the partition dropdown are exercised');
          assert.ok(Math.max(...boxes.map(r=>r.height))-Math.min(...boxes.map(r=>r.height))<=1,'map buttons match partition dropdown height');
          for(const box of boxes.filter(r=>r.tag==='BUTTON')){
            assert.equal(box.whiteSpace,'nowrap','map names stay on one line');
            assert.ok(box.scroll<=box.client,'map name is not clipped');
          }
        }
      }
      if(['Exchange','Care Package'].includes(tab)){
        const table=page.locator(tab==='Exchange'?'.market-bot-items':'.package-items-table table');
        if(width>=1280)assert.ok(await table.evaluate(e=>e.getBoundingClientRect().width<=e.parentElement.clientWidth+1),`${tab} table fits the panel`);
        for(const control of await table.locator('button,input,select').all()){
          assert.ok(await control.evaluate(e=>{const b=e.getBoundingClientRect(),c=e.closest('th,td').getBoundingClientRect();return b.left>=c.left&&b.right<=c.right+1}),`${tab} table controls stay inside their columns`);
        }
        if(tab==='Care Package')assert.equal(await table.getByRole('button').count(),3,'Save, Cancel and Remove are all visible while editing');
      }
      if(tab==='Backups'){
        await page.getByRole('tab',{name:'Funcom Backups',exact:true}).click();
        await page.locator('.backup-number-unit:visible').first().waitFor();
        for(const field of await page.locator('.backup-number-unit:visible').all()){
          const input=await field.locator('input').boundingBox(),unit=await field.locator('span').boundingBox();
          assert.ok(input.width>=90,'backup value remains readable');
          assert.ok(unit.x>=input.x+input.width && Math.abs(unit.y+unit.height/2-input.y-input.height/2)<2,'unit stays beside its value');
        }
      }
      if (tab === 'Home' || tab === 'Server Control') {
        const restart = page.getByRole('button', { name: 'Restart Battlegroup', exact: true });
        const fits = await restart.evaluate(button => {
          const range = document.createRange();
          range.selectNodeContents(button);
          const row = button.parentElement.getBoundingClientRect();
          const peers = Array.from(button.parentElement.querySelectorAll('button'), item => item.getBoundingClientRect());
          const columns = peers.filter(item => Math.abs(item.top - peers[0].top) <= 1).length;
          const box = button.getBoundingClientRect();
          return peers.length === 4 && peers.length % columns === 0
            && peers.every(item => Math.abs(item.width - box.width) <= 1)
            && range.getClientRects().length === 1 && button.scrollWidth <= button.clientWidth + 1
            && box.left >= row.left - 1 && box.right <= row.right + 1;
        });
        assert.ok(fits, tab + ' fits Restart Battlegroup on one line at ' + width);
      }
      if(tab==='Logs'){
        const stream=await page.getByRole('button',{name:'Live Stream',exact:true}).boundingBox();
        const refresh=await page.getByRole('button',{name:'Refresh Logs',exact:true}).boundingBox();
        assert.ok(Math.abs(stream.height-refresh.height)<=2,'adjacent log actions have matching heights');
        const header = page.locator('.logs-panel');
        const toggle = header.locator('.logs-timezone-toggle');
        const layout = await header.evaluate(el => {
          const rect = selector => el.querySelector(selector).getBoundingClientRect();
          const title = rect('.logs-heading h2'), clock = rect('.logs-heading .logs-timezone-toggle');
          const clear = rect('.logs-clear-button'), download = rect('a.button-link');
          return {
            centerOffset: Math.abs(title.y + title.height / 2 - clock.y - clock.height / 2),
            endOffset: Math.abs(clock.right - rect('.logs-layout').right),
            aboveServices: clock.bottom <= rect('.logs-layout').top,
            gap: clear.left - download.right,
            clockWidth: clock.width,
            maxButton: Math.max(...Array.from(el.querySelectorAll('.logs-action-row > *'), e => e.getBoundingClientRect().width))
          };
        });
        assert.ok(layout.centerOffset <= 1 && layout.endOffset <= 1 && layout.aboveServices, 'Local Time aligns with the Logs page title above the service panel');
        assert.ok(layout.clockWidth <= 240 && layout.maxButton <= 200, 'wide panels keep compact log controls');
        if (width >= 1280) assert.ok(layout.gap >= 24, 'separate Download and Clear');
        await toggle.click();
        assert.ok(Math.abs((await toggle.boundingBox()).width - layout.clockWidth) <= 1, 'clock width is stable when toggled');
      }
      if(tab==='Admin Tools'){
        for(const field of await page.locator('.schedule-action-line label.compact-select').all()){
          const label=await field.boundingBox(),input=await field.locator('input').boundingBox();
          assert.ok(input.x+input.width<=label.x+label.width+1,'schedule input stays inside its field and clear of adjacent actions');
        }
      }
      if(tab==='Server Control' && width<=560){
        const pairs=await page.locator('.action-row').evaluateAll(rows=>rows.flatMap(row=>{
          const buttons=[...row.children].filter(e=>e.tagName==='BUTTON').map(e=>e.getBoundingClientRect()).filter(r=>r.width&&r.height);
          return buttons.flatMap(a=>buttons.filter(b=>b.x>=a.right&&b.x-a.right<20&&Math.abs(a.y+a.height/2-b.y-b.height/2)<2).map(b=>[a.height,b.height]));
        }));
        if(width>=390)assert.ok(pairs.length>0,'server action row is exercised');
        for(const [a,b]of pairs)assert.ok(Math.abs(a-b)<=2,'adjacent action buttons match height when captions wrap');
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${tab} fits ${width}px`);
    }
    if (tab === 'Home') await checkLauncherLoading(page);
    if (tab === 'Vehicles') {
      await page.getByRole('button', { name: /^Show components for/ }).first().click();
      await page.getByRole('button', { name: 'View Contents' }).click();
      const cargo = page.locator('.bases-inventory-contents-scroll');
      await cargo.waitFor();
      for (const [width, height] of [[320, 568], [568, 320], [390, 350]]) {
        await page.setViewportSize({ width, height });
        assert.ok(await cargo.evaluate(e => e.clientHeight >= 144), 'cargo slots stay usable with limited height');
        await page.getByRole('button', { name: 'Close contents' }).click({ trial: true });
      }
      await page.keyboard.press('Escape');
    }
    if (tab === 'Live Map') {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.getByRole('button', { name: 'Hagga Basin', exact: true }).click();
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
      await checkBackupActions(page,'.backup-table','Funcom');
      await page.getByRole('tab',{name:'System Backups',exact:true}).click();
      await checkBackupActions(page,'.backup-system-backups table','System');
    }
    if (tab === 'Bases') {
      await page.getByRole('button', { name: 'Show details for Southern Basin Crafting Outpost' }).click();
      await page.getByRole('tab', { name: 'Water', exact: true }).click();
      const cargo = page.getByRole('region', { name: 'Vehicle Water Cargo' });
      const toggle = cargo.locator('label').filter({ hasText: 'Auto-Refill Cargo' });
      for (const actionName of ['Fill Cargo', 'Cancel Queued Refill']) {
        const action = cargo.getByRole('button', { name: actionName, exact: true });
        await action.waitFor();
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height });
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'expanded base controls stay in the table scrollport');
          const [switchBox, actionBox] = await Promise.all([toggle.boundingBox(), action.boundingBox()]);
          if (actionBox.y < switchBox.y + switchBox.height) {
            const centerGap = Math.abs((switchBox.y + switchBox.height / 2) - (actionBox.y + actionBox.height / 2));
            assert.ok(centerGap <= 1, `${actionName} aligns with the cargo switch at ${width}px`);
          } else {
            assert.ok(width <= 390 || actionName === 'Cancel Queued Refill', 'Fill Cargo fits beside the switch except at narrow widths');
          }
          for (const control of [toggle, action]) {
            assert.ok(await control.evaluate(element => {
              const bounds = element.getBoundingClientRect();
              const card = element.closest('.bases-card').getBoundingClientRect();
              return bounds.left >= card.left && bounds.right <= card.right + 1;
            }), `cargo control fits its card at ${width}px`);
          }
        }
        if (actionName === 'Fill Cargo') await action.click();
      }
    }
    if(tab==='Players'){
      const views = page.getByRole('tablist', { name: 'Players view' });
      const activePlayers = views.getByRole('tab', { name: 'Active Players' });
      await activePlayers.focus();
      await page.keyboard.press('End');
      assert.ok(await views.getByRole('tab', { name: 'Dungeon Runs' }).evaluate(el => el === document.activeElement));
      await page.keyboard.press('Home');
      assert.ok(await activePlayers.evaluate(el => el === document.activeElement));
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        const rects = await views.getByRole('tab').evaluateAll(tabs => tabs.map(tab => {
          const {x, y, width, height} = tab.getBoundingClientRect();
          return {x, y, width, height, fits: tab.scrollWidth <= tab.clientWidth + 1 && !!tab.querySelector('svg')};
        }));
        assert.equal(rects.length, 4);
        assert.ok(rects.every(r => r.fits && r.height >= 44 && r.x >= 0 && r.x + r.width <= width + 1), 'Player view tabs fit at ' + width);
        if (width <= 390) {
          assert.equal(rects[0].y, rects[1].y);
          assert.equal(rects[2].y, rects[3].y);
          assert.ok(rects[2].y >= rects[0].y + rects[0].height);
        }
        if (width >= 1920) {
          const box = await views.boundingBox();
          assert.ok(box.width < width / 2 && rects.every(r => r.y === rects[0].y), 'Player tabs stay compact on wide screens');
        }
      }
      await page.getByText('Desert Explorer With A Long Name',{exact:true}).first().click();
      await page.locator('.playerAdmin_tabs').waitFor();
      // Measure the resting layout before narrow-screen navigation scrolls to a section.
      await page.setViewportSize({width:2560,height:1440});
      await page.locator('.playerAdmin_dossier').evaluate(dossier => {
        for (let node = dossier; node; node = node.parentElement) node.scrollTo({top: 0, behavior: 'instant'});
      });
      const back = page.getByRole('button', { name: 'Back to Players', exact: true });
      assert.ok(await back.evaluate(button => {
        const nav = button.closest('.playerAdmin_navigation').getBoundingClientRect();
        const summary = document.querySelector('.playerAdmin_dossierMain').getBoundingClientRect();
        const bounds = button.getBoundingClientRect();
        const active = document.querySelector('.playerAdmin_sideNav button.active').getBoundingClientRect();
        return Math.abs(nav.top - summary.top) < 1 && bounds.top - nav.top >= 8 &&
          [bounds, active].every(rect => rect.left - nav.left >= 8 && nav.right - rect.right >= 8);
      }), 'player navigation aligns with the summary and keeps its controls inset');
      for(const [width,height] of [[320,740],[844,390],[1024,600],[1280,720]]) {
        await page.setViewportSize({width,height});
        const toggle=page.locator('.playerAdmin_sectionToggle');
        await toggle.tap();
        const menu=page.locator('.playerAdmin_tabs');
        assert.equal(await menu.getByRole('button').count(),13,'all player sections are available');
        await menu.getByRole('button',{name:'Admin',exact:true}).tap();
        await menu.waitFor({state:'hidden'});
        await page.waitForFunction(()=>{
          const header=document.querySelector('.playerAdmin_sectionHeader');
          const rect=header.getBoundingClientRect();
          return header.querySelector('h3').textContent==='Admin' && rect.top>=document.querySelector('.playerAdmin_sectionToggle').getBoundingClientRect().bottom && rect.top<innerHeight;
        },null,{timeout:3000});
        await toggle.tap();
        await page.keyboard.press('Escape');
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      }
      await page.setViewportSize({width:2560,height:1440});
      for (const section of ['Crafting', 'Research', 'Skills', 'Journey']) {
        await page.locator('.playerAdmin_tabs').getByRole('button', { name: section, exact: true }).click();
        const icons = page.locator('.playerAdmin_iconRailButton:has(img)');
        await icons.first().waitFor();
        await icons.last().hover();
        assert.ok(await icons.evaluateAll(buttons => buttons.every(button => {
          const style = getComputedStyle(button);
          return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.backgroundImage === 'none';
        })), section + ' icons have no square backplates, even when selected or hovered');
      }
      for(const [section,selector] of [['Character','.player-inventory-table'],['Crafting','.playerAdmin_craftingTable'],['Research','.playerAdmin_researchTable'],['Specialization','.playerAdmin_specializationTable'],['Blueprints','.blueprints-table']]){
        await page.locator('.playerAdmin_tabs').getByRole('button',{name:section,exact:true}).click();
        if(section==='Character')await page.getByRole('button',{name:/^Inventory \(/}).click();
        const table=page.locator(selector);
        await table.locator('tbody tr').first().waitFor();
        for(const [width,height]of sizes){
          await page.setViewportSize({width,height});
          await checkPanelFit(page,`${section} at ${width}px`);
          assert.ok(await table.evaluate(e=>e.getBoundingClientRect().width<=e.parentElement.clientWidth+1),`${section} uses the available panel width`);
          for(const control of await table.locator('button,input,select').all())assert.ok(await control.evaluate(e=>{const r=e.getBoundingClientRect(),c=e.closest('td,th').getBoundingClientRect();return r.left>=c.left&&r.right<=c.right+1}),`${section} controls are not clipped by their cells`);
          for(const cell of await table.locator('th').all())assert.ok(await cell.evaluate(e=>e.scrollWidth<=e.clientWidth+1),`${section} ${await cell.textContent()} heading fits at ${width}px`);
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${section} detail panel fits ${width}px`);
          assert.ok(await page.locator('.playerAdmin_dossierMain').evaluate(e=>e.scrollWidth<=e.clientWidth+1),`${section} content fits ${width}px`);
          if(section==='Research'){
            const states=await table.locator('.playerAdmin_stateActionButton').evaluateAll(buttons=>buttons.map(b=>[b.disabled,b.getBoundingClientRect().width]));
            assert.equal(new Set(states.map(([disabled])=>disabled)).size,2,'locked and unlocked fixtures');
            assert.equal(new Set(states.map(([,width])=>width)).size,1,'unlock state never changes the action width');
          }
          if (section === 'Specialization' && width >= 1280) {
            const positions = await page.locator('.specialization-header-actions > button')
              .evaluateAll(items => items.map(item => Math.round(item.getBoundingClientRect().top)));
            assert.equal(new Set(positions).size, 1, 'specialization actions fit on one line');
          }
          for(const rail of await page.locator('.playerAdmin_iconRailItems').all()){
            assert.ok(await rail.evaluate(items => {
              const rail = items.parentElement;
              const rule = getComputedStyle(rail, '::before');
              const icon = items.querySelector('button')?.getBoundingClientRect();
              const center = rail.getBoundingClientRect().top + parseFloat(rule.top);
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
        if(section==='Character'){
          await page.getByRole('button',{name:'Give Items',exact:true}).click();
          await page.locator('.catalog-item-option').filter({hasText:'Plant Fiber'}).click();
          await page.getByRole('button',{name:'Add Item',exact:true}).click();
          const packageTable=page.locator('.playerAdmin_itemsTable table');
          await packageTable.getByRole('button',{name:'Edit',exact:true}).click();
          for(const [width,height]of sizes){
            await page.setViewportSize({width,height});
            if(width>=1280)assert.ok(await packageTable.evaluate(e=>e.getBoundingClientRect().width<=e.parentElement.clientWidth+1),'Give Items draft fits its panel');
            for(const cell of await packageTable.locator('th').all())assert.ok(await cell.evaluate(e=>e.scrollWidth<=e.clientWidth+1),`Give Items ${await cell.textContent()} heading fits at ${width}px`);
            for(const control of await packageTable.locator('button,input,select').all())assert.ok(await control.evaluate(e=>{const r=e.getBoundingClientRect(),c=e.closest('td').getBoundingClientRect();return r.left>=c.left&&r.right<=c.right+1}),'Give Items edit controls stay in their cells');
          }
        }
      }
      const sectionToggle=page.locator('.playerAdmin_sectionToggle');
      if(await sectionToggle.isVisible())await sectionToggle.click();
      await page.locator('.playerAdmin_tabs').getByRole('button',{name:'Admin',exact:true}).click();
      await page.getByRole('combobox',{name:'Deleted character to recover'}).waitFor();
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
      await page.locator('.players-roster-name').first().waitFor();
      assert.ok(await page.locator('.players-roster-table tr.clickable:focus').count(), 'return restores focus to the player row');
    }
  }
  updatesFixture = false;
  await page.evaluate(()=>sessionStorage.setItem('dune-console:active-tab','Maps'));
  await page.reload();
  await page.getByRole('tab',{name:'Modifiers',exact:true}).click();
  const scope = page.locator('.modifier-scope-bar');
  await scope.waitFor();
  for (const [width, height] of sizes) {
    await page.setViewportSize({width, height});
    const measurements = await scope.evaluate(bar => {
      const center = selector => {
        const rect = bar.querySelector(selector).getBoundingClientRect();
        return rect.y + rect.height / 2;
      };
      return {
        select: center('select'), hint: center('.modifier-scope-hint'),
        search: center('input'), toggle: center('button'),
        overflow: bar.scrollWidth - bar.clientWidth
      };
    });
    assert.ok(measurements.overflow <= 1, `Modifier controls fit at ${width}px`);
    if (width >= 768) assert.ok(Math.abs(measurements.select - measurements.hint) <= 1, `Scope and description align at ${width}px`);
    if (width >= 1280) {
      assert.ok(Math.abs(measurements.select - measurements.search) <= 1, `Scope and search align at ${width}px`);
      assert.ok(Math.abs(measurements.search - measurements.toggle) <= 1, `Search and view toggle align at ${width}px`);
    }
  }
  for(const [name,selector]of [['Active Spice Fields','.spicefields-table'],['CHOAM Terminals','.choam-terminals-table']]){
    await page.getByRole('tab',{name,exact:true}).click();
    const table=page.locator(selector);
    await table.locator('tbody tr').first().waitFor();
    for(const [width,height]of sizes){
      await page.setViewportSize({width,height});
      if(width>=1280)assert.ok(await table.evaluate(e=>e.getBoundingClientRect().width<=e.parentElement.clientWidth+1),`${name} fits its panel`);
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
  }
  firstRun=true;
  await page.reload();
  await page.locator('.wizard h2').waitFor();
  for(const [width,height]of sizes){
    await page.setViewportSize({width,height});
    if(width<=900){
      const stepper=page.locator('.setup-stepper');
      assert.equal(await stepper.locator('.setup-step').count(),await stepper.locator('.setup-step-dot').count(),'every setup step keeps its dot');
      assert.ok((await stepper.boundingBox()).height<=120,'step bar leaves room for the active form');
      const actions=await page.locator('.wizard-controls button').evaluateAll(es=>es.map(e=>e.getBoundingClientRect().y));
      assert.ok(Math.max(...actions)-Math.min(...actions)<1,'Back and Next share a row');
    }
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'setup fits the viewport');
  }
  assert.deepEqual(errors, []);
  console.log('PASS navigation, pagination, populated table fit, headers, both Live Map choices, backup units and control heights at ten viewport sizes');
} finally { await browser.close(); }
