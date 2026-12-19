import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PlayerDetailTab } from './PlayerDetailTab';
import { playersApi } from '../../api/players';
vi.mock('../../api/admin',()=>({adminApi:{itemCatalog:vi.fn().mockResolvedValue({rows:[]})}}));
vi.mock('../../api/players',async(importOriginal)=>{const actual=await importOriginal<typeof import('../../api/players')>();return {...actual,playersApi:{...actual.playersApi,updateInventoryItem:vi.fn().mockResolvedValue({supported:true})}};});
const row={id:'18492071',item_name:'Plant Fiber',template_id:'PlantFiber',stack_size:150,quality_level:0,position_index:0,current_durability:null,max_durability:null,augments:[]};
function show(variant:'standard'|'schematics'='standard'){
 return render(<PlayerDetailTab playerId="101" data={{capabilities:{inventory:true}}} rows={[row]} emptyMessage="No items" onReload={vi.fn()} onError={vi.fn()} confirmAction={vi.fn().mockResolvedValue(false)} formatMutationResult={()=>''} variant={variant}/>);
}
describe('inventory template information',()=>{
 it.each(['standard','schematics'] as const)('uses a portal tooltip for %s items, with keyboard and touch access',async variant=>{
  show(variant);
  const trigger=screen.getByRole('button',{name:'About Plant Fiber'});
  expect(trigger).toHaveAttribute('aria-expanded','false');
  fireEvent.focus(trigger);
  await waitFor(()=>expect(trigger).toHaveAttribute('aria-expanded','true'));
  const tooltip=screen.getByRole('tooltip');
  expect(tooltip).toHaveTextContent('Template ID: PlantFiber');
  expect(tooltip.parentElement).toBe(document.body);
  expect(trigger).toHaveAttribute('aria-describedby',tooltip.id);
  fireEvent.keyDown(document,{key:'Escape'});
  expect(trigger).toHaveAttribute('aria-expanded','false');
  fireEvent.pointerEnter(trigger.parentElement!,{pointerType:'touch'});
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded','true');
  fireEvent.pointerDown(document.body);
  expect(trigger).toHaveAttribute('aria-expanded','false');
 });
});

// Fork issue #1646: the inventory edit cell follows the same item rule as the give. The API says per row
// whether the item takes a grade and whether the game's table gives it durability.
function showRow(item:Record<string,unknown>){
 return render(<PlayerDetailTab playerId="101" data={{capabilities:{inventory:true}}} rows={[item]} emptyMessage="No items" onReload={vi.fn()} onError={vi.fn()} confirmAction={vi.fn().mockResolvedValue(false)} formatMutationResult={()=>''} variant="standard"/>);
}
function gradeSelect(){
 const label=screen.getByText('Grade',{selector:'label'});
 return label.querySelector('select') as HTMLSelectElement;
}
describe('inventory edit cell follows the give rule',()=>{
 it('offers only grade 0 for an item that takes no grade',()=>{
  showRow({...row,takes_grade:false,takes_durability:false});
  fireEvent.click(screen.getByRole('button',{name:'Edit item'}));
  const select=gradeSelect();
  expect([...select.options].map(option=>option.value)).toEqual(['0']);
 });
 it('lets an old row already at a grade keep it or clear it to 0, but offers no other grade',()=>{
  showRow({...row,quality_level:5,takes_grade:false,takes_durability:false});
  fireEvent.click(screen.getByRole('button',{name:'Edit item'}));
  const select=gradeSelect();
  expect([...select.options].map(option=>option.value)).toEqual(['0','5']);
  expect(select.value).toBe('5');
 });
 it('offers grades 0 to 5 for an item that takes a grade',()=>{
  showRow({...row,item_name:'Sword',template_id:'AtreLMG1',takes_grade:true,takes_durability:true,current_durability:100,max_durability:100});
  fireEvent.click(screen.getByRole('button',{name:'Edit item'}));
  expect([...gradeSelect().options].map(option=>option.value)).toEqual(['0','1','2','3','4','5']);
 });
 it('disables the current durability field for an item the table gives no durability',()=>{
  showRow({...row,takes_grade:false,takes_durability:false,current_durability:100,max_durability:100});
  fireEvent.click(screen.getByRole('button',{name:'Edit item'}));
  const field=screen.getByText('Current Durability',{selector:'label'}).querySelector('input') as HTMLInputElement;
  expect(field).toBeDisabled();
 });
 it('the grade dropdown follows the choice, and the chosen grade is what is sent (M2)',async()=>{
  const confirmAction=vi.fn().mockResolvedValue(true);
  render(<PlayerDetailTab playerId="101" data={{capabilities:{inventory:true}}} rows={[{...row,quality_level:5,takes_grade:false,takes_durability:false,current_durability:120,max_durability:100}]} emptyMessage="No items" onReload={vi.fn()} onError={vi.fn()} confirmAction={confirmAction} formatMutationResult={()=>''} variant="standard"/>);
  fireEvent.click(screen.getByRole('button',{name:'Edit item'}));
  expect(gradeSelect().value).toBe('5');
  fireEvent.change(gradeSelect(),{target:{value:'0'}});
  expect(gradeSelect().value).toBe('0');
  fireEvent.click(screen.getByRole('button',{name:'Save Item'}));
  await waitFor(()=>expect(playersApi.updateInventoryItem).toHaveBeenCalled());
  const values=vi.mocked(playersApi.updateInventoryItem).mock.calls.at(-1)![2] as Record<string,unknown>;
  expect(Number(values.quality_level)).toBe(0);
  expect(values).not.toHaveProperty("current_durability");
 });
 it('keeps full controls when the API says null (an item it does not judge)',()=>{
  showRow({...row,takes_grade:null,takes_durability:null,current_durability:100,max_durability:100});
  fireEvent.click(screen.getByRole('button',{name:'Edit item'}));
  expect([...gradeSelect().options].map(option=>option.value)).toEqual(['0','1','2','3','4','5']);
  const field=screen.getByText('Current Durability',{selector:'label'}).querySelector('input') as HTMLInputElement;
  expect(field).not.toBeDisabled();
 });
 it('keeps the old behaviour when the API does not say (older server)',()=>{
  showRow({...row});
  fireEvent.click(screen.getByRole('button',{name:'Edit item'}));
  expect([...gradeSelect().options].map(option=>option.value)).toEqual(['0','1','2','3','4','5']);
 });
});
