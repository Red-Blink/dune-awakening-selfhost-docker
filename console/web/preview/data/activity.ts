// Fixtures for Logs and Server Activity. Fictional, like everything in this folder.
import mapCatalog from './mapCatalog.json';
import { ago, people } from './shared';

const sources:[string,string][]=[['LogDuneServer','Display: Server tick 29.4 ms, 3 players, 4612 actors'],['LogPersistence','Saved 34 actors in 32 ms'],['LogInventory','Aster Vale moved 39 x Steel Ingot'],['LogPersistence','Saved 12 actors in 18 ms'],['LogNet','Warning: Client RTT 267 ms is above 150 ms'],['LogDuneServer','Display: Server tick 28.9 ms, 3 players, 4587 actors'],['LogInventory','Mira Sandwalker moved 12 x Cobalt Paste'],['LogSandworm','Verbose: Threat level 12 in sector D4'],['LogStreaming','Level streaming finished for cell 44_61'],['LogPersistence','Saved 21 actors in 24 ms'],['LogInventory','Kellan Voss moved 58 x Plant Fiber']];
const stamp=(at:number)=>new Date(at).toISOString().replace(/^(\d+)-(\d+)-(\d+)T(\d+):(\d+):(\d+)\.(\d+)Z$/,'$1.$2.$3-$4.$5.$6:$7');
/** A game server log of the last minutes, ending with the note that this is sample data. */
export const sampleLogText=()=>[...Array.from({length:90},(_,index)=>{const [source,text]=index===61?['LogRMQ','Error: Publish to exchange chat.map failed, retrying in 2 s']:sources[index*7%sources.length];return `[${stamp(Date.now()-(92-index)*4300)}][ 12]${source}: ${text}`;}),`[${stamp(Date.now())}][ 12]LogDuneServer: Display: Sample log, no live server is connected`].join('\n')+'\n';
const services=['postgres','rmq-admin','rmq-game','text-router','director','gateway','survival-1','overmap','orchestrator','autoscaler','coriolis','console',...mapCatalog.map(row=>row.map.toLowerCase().replaceAll('_','-')).filter(map=>!['survival-1','overmap'].includes(map)).map(map=>'dune-server-'+map)];

const account=(index:number)=>String(5+index),name=(index:number)=>people[index].character_name;
const session=(index:number,hoursAgo:number,hours:number|null)=>({account_id:account(index),name:name(index),started_at:ago(hoursAgo),last_seen_at:hours===null?ago(0):ago(hoursAgo-hours),ended_at:hours===null?null:ago(hoursAgo-hours),active_seconds:Math.round((hours??hoursAgo)*3600),active:hours===null});
const profile=(credits:number,items:number)=>({wallet:[{currency:'Solaris',balance:String(credits)}],coins:'1000',augmentedItems:items,gear:items?[{template:'Adept Dirk',augments:[{name:'Edge',grade:3,rolls:[0.62,0.48],review:false}]}]:[]});
const death=(index:number,cause:string,hours:number)=>({source:'game',time:ago(hours),map:'Survival_1',partitionId:'1',coordinates:{x:-62220.41,y:304371.08,z:-1687.5},cause,damage:null,killer:null,victim:name(index),playerId:people[index].actor_id,npcDeaths:{count:14,partial:false}});
const wallet=(index:number,hours:number,before:number,delta:number,extra:Record<string,unknown>={})=>({account_id:account(index),name:name(index),sampled_at:ago(hours),previous_at:ago(hours+1),previous:String(before),credits:String(before+delta),delta:String(delta),recordedTransfer:false,admin_adjustment:null,exchange:null,soleAccountId:null,...extra});

function serverActivity(url:URL):unknown {
 const view=url.searchParams.get('view'),chosen=url.searchParams.get('account')||'0',q=(url.searchParams.get('q')||'').toLowerCase();
 const players=people.map((person,index)=>({id:account(index),name:person.character_name})).filter(player=>player.name.toLowerCase().includes(q));
 const mine=(row:{account_id:string|null})=>chosen==='0'||row.account_id===chosen;
 if(view==='characters')return {players};
 if(view==='sessions')return {
  days:[4,6,5,4,5,4,7].map((peak,index)=>({day:ago(index*24).slice(0,10),logins:[12,11,8,7,9,6,12][index],average_seconds:[8520,9420,7260,7980,7080,7560,9840][index],peak_online:chosen==='0'?peak:null})),
  sessions:[session(3,0.15,null),session(2,0.9,null),session(1,2,null),session(0,2.9,null),session(4,7.4,2.4),session(5,7.5,1.5),session(6,9,2),session(7,9.6,1.6),session(8,12.4,3.4),session(9,12.2,2.2),session(10,13.9,2.9),session(11,15.4,3.4),session(0,24.7,3.5),session(2,27.4,2.5),session(5,30,4),session(7,23.2,4.8)].filter(mine),
  players,progression:chosen==='0'?[]:Array.from({length:24},(_,index)=>({sampled_at:ago(index*3),credits:String(52000-index*310),xp:String(90000-index*800),level:45,xp_change:'800',credits_change:'310'}))};
 if(view==='economy')return {
  samples:Array.from({length:30},(_,index)=>({sampled_at:ago(29-index),credits:String(chosen==='0'?[1021,1021,1021,1024,1024,1024,1021,1021,1024,997,997,998,998,998,998,998,998,1001,1001,1003,1003,1003,1002,1002,1062,1060,1056,1050,1050,1063][index]*1000:48000+index*320)})),
  alerts:[wallet(2,0.6,48900,14000,{exchange:{events:2,value:'14010'}}),wallet(6,5,92300,61400,{recordedTransfer:true}),wallet(9,20.7,141350,-27000,{admin_adjustment:'-20000'})].filter(mine),players,threshold:'10000',canConfigure:true};
 if(view==='arrival'){const old=url.searchParams.get('id')==='21';
  const arrival={name:name(6),level:old?46:52,xp:old?'25990':'31840',coins:'210',wallet:[{currency:'Solari Credit',balance:old?'12400':'48200'}],inventory:[{template:'MaulaPistol',name:'Maula Pistol',quantity:'1',equipped:true,augments:[{name:'Damage Augment',grade:3,rolls:[12,8],review:false}]},{template:'SteelIngot',name:'Steel Ingot',quantity:'180',equipped:false,augments:[]},{template:'Literjon',name:'Literjon',quantity:'1',equipped:false,augments:[]}],skills:['Scout','Suspensor Blast'],research:['Maula Pistol','Advanced Fabrication'],truncated:[]};
  return {id:old?'21':'42',count:old?1:2,detected_at:ago(old?200:5.7),captured_at:ago(old?200:5.69),arrival,current:{...arrival,level:53,xp:'33120',coins:'540',wallet:[{currency:'Solari Credit',balance:'62900'}],inventory:arrival.inventory.slice(0,2),skills:[...arrival.skills,'Bindu Sprint']},previous_id:old?null:'21',next_id:old?'42':null};}
 if(view==='transfers')return {entries:[{id:'sample-transfer',recorded_at:ago(5.7),game_build:'26324834',player_count:1,base_count:1}],next:null,ledger:[{kind:'character',name:name(6),mode:'Merge',target_ref:null,transferred_at:ago(5.7)}],gameCounts:[{name:name(6),count:2,detected_at:ago(5.7),arrival_status:'captured',arrival_id:'42',previous_arrival_id:'21'},{name:name(10),count:1,detected_at:null,arrival_status:null}]};
 if(view==='receipt')return {players:[{character:name(6),action:'merged',source:profile(61400,1),before:profile(92300,0),after:profile(153700,1),insertedItems:86}],bases:[{name:'Silas Outpost',placement:'Original Position',coins:'200'}],next:null};
 if(view==='cheat-flags'){
  const flag=(id:string,hours:number,index:number,type:string,severity:string,context:unknown)=>({id,event_time:ago(hours),fls_id:people[index].fls_id,type,severity,account_id:account(index),name:name(index),death:context});
  const flags=[flag('4',0.4,1,'player_undermeshed','review',death(1,'Environment',0.4)),flag('3',6.2,5,'player_died','info',death(5,'ShaiHulud',6.2)),flag('2',20.2,9,'item_dup_on_store_vbt','high',null),flag('1',24.9,10,'forced_respawn','info',null)]
   .filter(mine).filter(row=>!url.searchParams.get('severity')||row.severity==='high'||row.severity===url.searchParams.get('severity')).filter(row=>!url.searchParams.get('type')||row.type===url.searchParams.get('type'));
  return {supported:true,flags,types:[{type:'player_undermeshed',count:1,severity:'review'},{type:'player_died',count:1,severity:'info'},{type:'item_dup_on_store_vbt',count:1,severity:'high'},{type:'forced_respawn',count:1,severity:'info'}],total:flags.length,next:null,players};
 }
 return undefined;
}
const said:[number,string,string,number,string][]=[[141,'Map','HaggaBasin.0',0,'Morning. Anyone heading north for plastone today?'],[112,'Map','HaggaBasin.0',1,'I can bring the buggy, give me ten minutes.'],[111,'Map','HaggaBasin.0',1,'Need fuel cells though, I am down to three.'],[109,'Map','HaggaBasin.0',0,'Got plenty at Dawnspire Outpost, come by.'],[95,'Guild','1',0,'Taxes for the outpost are paid until Sunday.'],[49,'Map','HaggaBasin.0',2,'Back online. Is the expedition still on?'],[47,'Map','HaggaBasin.0',1,'Yes, 19:45 at the outpost'],[46,'Map','HaggaBasin.0',2,'Perfect, I just sold my steel so I can stock up.'],[33,'Proximity','',0,'Is that your sandbike?'],[32,'Proximity','',2,'Yes, please do not park on it'],[22,'Map','HaggaBasin.0',1,'Uh, I just fell through the ground near the wreck. Lost my stillsuit body.'],[20,'Map','HaggaBasin.0',0,'Same spot as last week? An admin should look at that.'],[19,'Map','HaggaBasin.0',1,'Same spot, yes'],[8,'Map','DeepDesert.0',3,'Storm front is moving in from the west, watch out.'],[7,'Guild','1',3,'I will scout the Deep Desert before the expedition.'],[6,'Guild','1',1,'Bring back spice sand please'],[5,'Map','DeepDesert.0',3,'Large spice field at F4 if anyone wants to join'],[600,'Guild','2',6,'Import of my old character is planned for noon.']];
function chatHistory(url:URL){
 const read=(name:string)=>url.searchParams.get(name)||'',page=Number(read('page')),limit=Number(read('limit')||50),q=read('q').toLowerCase();
 const all=said.map(([minutes,channel,context,index,text],id)=>({id:'preview-chat-'+id,capturedAt:ago(minutes/60),channel,sender:people[index].fls_id,senderName:name(index),context,contextName:channel==='Guild'?people[index].guild_name:'',text})).sort((a,b)=>b.capturedAt.localeCompare(a.capturedAt));
 const rows=all.filter(row=>(!read('channel')||row.channel===read('channel'))&&(!read('context')||row.context===read('context'))&&(!q||(row.text+' '+row.senderName).toLowerCase().includes(q)));
 return {settings:{enabled:true,retentionDays:7},state:'recording',lastCheckedAt:null,maxRows:5000,maxBytes:10485760,channels:['Map','Guild','Proximity'],canConfigure:true,rows:rows.slice(page*limit,(page+1)*limit),total:rows.length,page,limit};
}
export function activityData(url:URL):unknown|undefined {
 if(url.pathname==='/api/logs/services')return {services};
 if(/^\/api\/logs\/[^/]+$/.test(url.pathname))return {stdout:sampleLogText(),stderr:'',exitCode:0};
 if(url.pathname==='/api/chat/history')return chatHistory(url);
 if(url.pathname==='/api/server-activity')return serverActivity(url);
 return undefined;
}
