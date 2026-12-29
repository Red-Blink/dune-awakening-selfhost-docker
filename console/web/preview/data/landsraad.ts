import { ago, later, capabilities, people } from './shared';

// Public game house names and reward scales checked against the local server.
// IDs, progress and dates below are fictional; no player contributions are copied.
const houses=['Ecaz','Novebruns','Argosaz','Richese','Sor','Tseida','Wydras','Hagal','Thorvald','Wallach','Vernius','Varota','Moritani','Dyvetz','Lindaren','Mikkarol','Maros','Wayku','Hurata','Mutelli','Taligari','Kenola','Spinette','Alexin','Imota'];
export const landsraadThresholds=[700,3500,7000,10500,14000];
export const landsraadTasks=houses.map((house,index)=>({task_id:String(601+index),board_index:index,house_name:'DA_House'+house,display_name:house,goal_amount:56000,faction_progress:12000+index*1400,completed:[0,4,11,15,20,3,10,19].includes(index),winning_faction:[0,4,11,15,20].includes(index)?'Atreides':[3,10,19].includes(index)?'Harkonnen':'',sysselraad:false}));
export const landsraadRewards=landsraadTasks.flatMap((task,index)=>landsraadThresholds.map((threshold,tier)=>({row_locator:`(${index},${tier+1})`,task_id:task.task_id,threshold,template_id:['SolarisCoin','SandbikeEngine_Unique_Speed_5_Schematic','T6IndustrialPump','Stillsuit_Unique_Efficient_06_Boots_Schematic','Alexin_Placeables_Swatch'][tier],amount:[10000,1,50,1,1][tier]})));
// Fictional race: how far each faction got, in percent of the goal.
const atreides=[100,44,61,23,100,38,72,19,84,52,31,100,47,12,66,100,28,55,9,41,100,33,76,21,58],harkonnen=[62,57,40,100,71,35,78,44,20,61,100,53,39,48,60,12,36,81,30,100,26,45,69,34,17];
const decreePool=[['ExperienceRateIncrease',false],['RangedDamageIncreased',true],['MeleeDamageIncreased',false],['CraftingCostReduced',true],['DropInventoryOnDefeatActive',false],['RepairAndRefiningTimes',true]] as const;
export function landsraadData(url:URL):unknown|undefined {
 if(url.pathname==='/api/admin/landsraad/board')return {termId:'42',startsAt:ago(72),endsAt:later(96),
  factions:landsraadTasks.flatMap((task,index)=>[{taskId:task.task_id,faction:'Atreides',amount:560*atreides[index]},{taskId:task.task_id,faction:'Harkonnen',amount:560*harkonnen[index]}]),
  contributors:landsraadTasks.flatMap((task,index)=>people.slice(0,6).map((person,place)=>({taskId:task.task_id,playerId:person.actor_id,name:person.character_name,faction:place%2?'Harkonnen':'Atreides',amount:Math.round(560*(place%2?harkonnen:atreides)[index]*[.5,.45,.3,.35,.2,.2][place])})).sort((a,b)=>b.amount-a.amount)),
  lastVote:{termId:'41',decrees:[{name:'ExperienceRateIncrease',votes:46},{name:'MeleeDamageIncreased',votes:33},{name:'DropInventoryOnDefeatActive',votes:21}]}};
 if(url.pathname==='/api/admin/landsraad/decrees')return {capabilities,term:42,rotation:decreePool.filter(([,rotation])=>rotation).map(([name])=>name),decrees:decreePool.map(([name,inRotation],index)=>({name,weight:1,disabled:false,inRotation,active:index===0,elected:false}))};
 if(url.pathname==='/api/admin/landsraad')return {capabilities:{...capabilities,landsraad:true,decrees:true,factionContributions:true,playerContributions:true,guildContributions:true},term:{term_id:42,start_time:ago(72),end_time:later(96),test_term:false,reigning_faction:'Atreides',active_decree:'ExperienceRateIncrease',elected_decree:'',winning_faction:''},decrees:['ExperienceRateIncrease','RangedDamageIncreased','MeleeDamageIncreased','CraftingCostReduced','DropInventoryOnDefeatActive','RepairAndRefiningTimes'].map((name,index)=>({id:index+1,name,weight:1,disabled:false})),tasks:landsraadTasks,rewards:landsraadRewards};
 if(url.pathname==='/api/admin/landsraad/milestone-preset')return {preset:{enabled:true,goalAmount:56000,thresholds:landsraadThresholds,lastAppliedTermId:'42',lastAppliedAt:ago(72),lastResult:'Applied Successfully'}};
}
