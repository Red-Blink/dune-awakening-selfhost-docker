// Sample data for Backups → Server Transfer Import in the preview build. The
// analysis mirrors a real AMP → Dune Docker comparison: one player that exists
// on both servers (same FLS id), one new player, a free base and a base that
// overlaps an existing one.
import type { TransferAnalysis, TransferPlan, TransferReport } from '../../src/api/serverTransfer';

const item=(id:string,templateId:string,stackSize:string,inventoryType:number,inventory:string)=>({id,templateId,stackSize,quality:0,inventoryType,inventory});

export const sampleTransferDefaults={source:{host:'127.0.0.1',port:15532,database:'dune',user:'postgres'}};

export const sampleTransferAnalysis:TransferAnalysis={
 ok:true,
 compatibility:{compatible:true,source:{patchesChecksum:'17a4c1091ddc43e32c1e541fd51366ec',appliedPatches:954},target:{patchesChecksum:'17a4c1091ddc43e32c1e541fd51366ec',appliedPatches:954}},
 summary:{players:14,existingPlayers:1,newPlayers:13,previouslyTransferredPlayers:1,bases:2,overlappingBases:1,previouslyTransferredBases:0},
 players:[
  {fls:'A1B2C3D4E5F60718',characterName:'Ashar Vey',controllerId:'17',pawnId:'19',online:false,
   lastLogin:'2026-12-10 18:42:00',
   existing:{characterName:'Ashar',pawnId:'6',controllerId:'4',online:false,lastLogin:'2026-12-09 21:05:00'},
   previousTransfer:{at:'2026-12-02 19:30:00',mode:'create'},transferredItems:14,
   sync:{changes:31,sourceNewer:true,summary:{
    items:{added:3,updated:0,kept:14},progression:{added:0,updated:2,kept:0},research:{added:4,updated:1,kept:25},
    recipes:{added:2,updated:0,kept:12},customizations:{added:0,updated:0,kept:9},journeys:{added:11,updated:2,kept:240},
    mapAreas:{added:2,updated:0,kept:7},lore:{added:1,updated:0,kept:0},dialogue:{added:0,updated:0,kept:31},
    tutorials:{added:0,updated:1,kept:18},factions:{added:0,updated:1,kept:2},specializations:{added:0,updated:0,kept:3},
    buildingSets:{added:1,updated:0,kept:74},currency:{added:0,updated:1,kept:1},lessons:{added:0,updated:0,kept:0}}},
   items:[
    item('1756575','PlantFiber','72',0,'Backpack'),item('1756577','Stone','167',0,'Backpack'),item('1756603','ScrapMetal','38',0,'Backpack'),
    item('1756640','Ammo','239',0,'Backpack'),item('1756669','SolarisCoin','251',0,'Backpack'),item('1756670','AzuriteOre','167',0,'Backpack'),
    item('1756684','FremenComponent2','13',0,'Backpack'),item('1756693','FremenComponent1','4',0,'Backpack'),
    item('1756596','Combat_Nati_SandtroutLeathers01_Helmet','1',1,'Worn gear'),item('1756600','Combat_Nati_SandtroutLeathers01_Top','1',1,'Worn gear'),
    item('1756598','Combat_Nati_SandtroutLeathers01_Bottom','1',1,'Worn gear'),item('1756542','Powerpack','1',1,'Worn gear'),
    item('1756536','ScrapMetalKnife','1',15,'Loadout'),item('1756543','MiningTool_1h_Standard','1',15,'Loadout'),item('1756653','ChoamSda1','1',15,'Loadout'),
    item('1756556','Emote_ShakeOffSand_01','1',14,'Emotes'),item('1756563','Emote_IxianSecret_01','1',14,'Emotes')
   ],
   progression:{xp:774,skillPoints:3,unspentSkillPoints:2,skillsLearned:3,intel:6,specializations:[],keystones:0,buildingSets:74}},
  {fls:'5A1E00C0FFEE0042',characterName:'Kira Sand',controllerId:'31',pawnId:'33',online:false,existing:null},
  {fls:'5A1E00C0FFEE0100',characterName:'Arvael',controllerId:'60',pawnId:'80',online:false,existing:null},
  {fls:'5A1E00C0FFEE0101',characterName:'Brannoc',controllerId:'61',pawnId:'81',online:false,existing:null},
  {fls:'5A1E00C0FFEE0102',characterName:'Celis Thorn',controllerId:'62',pawnId:'82',online:false,existing:null},
  {fls:'5A1E00C0FFEE0103',characterName:'Dario Venn',controllerId:'63',pawnId:'83',online:true,existing:null},
  {fls:'5A1E00C0FFEE0104',characterName:'Elsha',controllerId:'64',pawnId:'84',online:false,existing:null},
  {fls:'5A1E00C0FFEE0105',characterName:'Faro Quill',controllerId:'65',pawnId:'85',online:false,existing:null},
  {fls:'5A1E00C0FFEE0106',characterName:'Garrett Sol',controllerId:'66',pawnId:'86',online:false,existing:null},
  {fls:'5A1E00C0FFEE0107',characterName:'Hesra',controllerId:'67',pawnId:'87',online:false,existing:null},
  {fls:'5A1E00C0FFEE0108',characterName:'Ilyan Dusk',controllerId:'68',pawnId:'88',online:false,existing:null},
  {fls:'5A1E00C0FFEE0109',characterName:'Jorund',controllerId:'69',pawnId:'89',online:false,existing:null},
  {fls:'5A1E00C0FFEE0110',characterName:'Kaela Mire',controllerId:'70',pawnId:'90',online:false,existing:null},
  {fls:'5A1E00C0FFEE0111',characterName:'Lorn Vash',controllerId:'71',pawnId:'91',online:false,existing:null}
 ],
 bases:[
  {totemId:'23',buildingId:'24',name:'Totem_Small_Placeable',map:'HaggaBasin',partitionMap:'Survival_1',dimensionIndex:0,
   location:{x:59600.5,y:301704.8,z:903.9},claimRadius:6491,footprint:6491,owner:{controllerId:'17',fls:'A1B2C3D4E5F60718',name:'Ashar Vey'},
   pieces:22,placeables:3,overlaps:[],suggested:{x:59600.5,y:301704.8,z:903.9,moved:0,offset:{x:0,y:0}},
   targetPartition:{partitionId:'1',map:'Survival_1',dimensionIndex:0},ownerOnTarget:{characterName:'Ashar',pawnId:'6'},exportable:true},
  {totemId:'41',buildingId:'42',name:'Kira Outpost',map:'HaggaBasin',partitionMap:'Survival_1',dimensionIndex:0,
   location:{x:-60010,y:302400,z:1480},claimRadius:6491,footprint:6491,owner:{controllerId:'31',fls:'5A1E00C0FFEE0042',name:'Kira Sand'},
   pieces:58,placeables:7,overlaps:[{totemId:'12',name:'Totem_Small_Placeable',origin:'target',distance:3786,required:12982}],
   suggested:{x:-50922.42,y:298216.07,z:1480,moved:10000,offset:{x:9087.58,y:-4183.93}},
   targetPartition:{partitionId:'1',map:'Survival_1',dimensionIndex:0},ownerOnTarget:null,exportable:true}
 ]
};

// A dry-run style report built from the plan the page sends.
export function sampleTransferReport(plan:TransferPlan):TransferReport{
 const players=sampleTransferAnalysis.players;
 return {
  ok:true,dryRun:plan.dryRun!==false,backupCreated:plan.dryRun===false,
  players:plan.players.filter(p=>p.mode!=='skip').map(p=>{
   const info=players.find(x=>x.fls===p.fls)!;
   if(p.mode==='create')return {fls:p.fls,action:'created' as const,characterName:info.characterName};
   if(p.mode==='sync'){
    const summary=Object.fromEntries(Object.entries(info.sync?.summary||{}).filter(([category])=>(p.sync.categories as string[]).includes(category)));
    const changes=Object.values(summary).reduce((sum,c)=>sum+(c?.added||0)+(c?.updated||0),0);
    return {fls:p.fls,action:'synced' as const,characterName:info.existing?.characterName,sourceNewer:info.sync?.sourceNewer,
     sync:{changes,summary,notes:[]},
     items:{transferred:p.sync.categories.includes('items')?(info.items||[]).slice(0,3).map(i=>({templateId:i.templateId,stackSize:i.stackSize,inventory:i.inventory})):[],skipped:[]}};
   }
   const chosen=(info.items||[]).filter(i=>p.merge.itemIds.includes(i.id));
   return {fls:p.fls,action:'merged' as const,characterName:info.existing?.characterName,
    items:{transferred:chosen.filter(i=>i.inventoryType!==14).map(i=>({templateId:i.templateId,stackSize:i.stackSize,inventory:i.inventory})),
     skipped:chosen.filter(i=>i.inventoryType===14).map(i=>({templateId:i.templateId,reason:'Already unlocked on the target character.'}))},
    progression:p.merge.progression?{skills:true,intel:true}:undefined,
    specializations:p.merge.specializations?{tracks:0,keystones:0}:undefined,
    buildingSets:p.merge.buildingSets?{sourceSets:74}:undefined};
  }),
  bases:plan.bases.map(b=>{
   const base=sampleTransferAnalysis.bases.find(x=>x.totemId===b.totemId)!;
   const moved=b.placement==='world'?base.suggested!.moved:0;
   return {totemId:b.totemId,name:base.name,owner:b.owner,pieces:base.pieces,placement:b.placement,backupId:b.placement==='backup'?901:null,
    position:b.placement==='world'?{x:base.suggested!.x,y:base.suggested!.y,z:base.suggested!.z}:undefined,moved,
    warnings:moved?[`Moved ${Math.round(moved/100)} m from its original position to avoid an overlap. The height was kept; check the base in-game in case the terrain differs.`]:[]};
  }),
  warnings:plan.dryRun===false?['Restart the affected map server so it spawns the bases placed in the world.']:[]
 };
}
