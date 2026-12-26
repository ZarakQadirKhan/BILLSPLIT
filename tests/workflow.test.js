import test from 'node:test';
import assert from 'node:assert/strict';
import {frequentFirst,nextAssignment,historyStatus,groupByDay} from '../src/workflow.js';

test('friends rank by unique participation in my published bills only',()=>{
  const people=['rare','often','me'].map(id=>({id}));
  const b={creatorId:'me',status:'published',participants:['me','often']};
  const ranked=frequentFirst(people,[b,b,{...b,participants:['rare','rare']},{...b,status:'draft',participants:['rare']},{...b,creatorId:'rare',participants:['rare']}],'me');
  assert.deepEqual(ranked.map(p=>p.id),['me','often','rare']);
  assert.equal(people[0].id,'rare');
});

test('advance on completion only, skipping done items and wrapping to earlier items',()=>{
  const item={quantity:2,id:'meal',allocations:[]};
  const full={allocations:[{quantity:1.5},{quantity:.5}]};
  const done={...item,id:'done',...full},last={...item,id:'last'};
  const items=[item,done,last];
  assert.equal(nextAssignment(items,item,{allocations:[{quantity:1}]}),undefined);
  assert.equal(nextAssignment(items,item,full),'last');
  assert.equal(nextAssignment(items,last,full),'meal');
  assert.equal(nextAssignment([item,done],item,full),undefined);
});
test('bill history distinguishes claim drafts, pending and settled bills',()=>{
  const b={status:'published'};
  assert.equal(historyStatus({status:'draft',claimCode:'example'},[]),'claims');
  assert.equal(historyStatus({status:'draft'},[]),'draft');
  assert.equal(historyStatus(b,[{amount:500,pending_amount:500}]),'open');
  assert.equal(historyStatus(b,[{amount:500,paid_amount:500}]),'settled');
  assert.equal(historyStatus({...b,hasOpenDebts:true},[]),'open');
});
test('local date groups start on Monday and keep yesterday across week boundaries',()=>{
  const dates=['2026-12-20','2026-12-27','2026-12-21','2026-12-26'];
  assert.deepEqual(groupByDay(dates,d=>d,new Date(2026,11,27)).map(([label])=>label),['Today','Yesterday','This week','Earlier']);
  assert.equal(groupByDay(['2026-12-27'],d=>d,new Date(2026,11,28))[0][0],'Yesterday');
});
