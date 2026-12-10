import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src=fs.readFileSync(new URL('../radar-prices-v1.js',import.meta.url),'utf8');
const start=src.indexOf(' async function autoAll(single=null){');
const end=src.indexOf('\n const report=',start);
assert.ok(start>=0&&end>start);
function harness(count, handler){
 const items=Array.from({length:count},(_,i)=>({description:'Item '+(i+1),unit:'un',refs:[],autoMore:false}));
 const called=[],autoStatus={},reportStatus={};let scrolls=0;
 const env={items,autoBusy:false,autoStop:false,autoAttempted:new WeakSet(),logged:()=>true,autoBatch:{},stopSearch:{},autoStatus,reportStatus,report:{scrollIntoView(){scrolls++}},autoOne:async it=>{called.push(items.indexOf(it));return handler?handler(it,env):false}};
 vm.runInNewContext(src.slice(start,end)+'\nthis.run=autoAll;',env);
 return {env,items,called,autoStatus,reportStatus,scrolls:()=>scrolls};
}
test('incomplete first five items cannot starve later items',async()=>{
 const h=harness(7);
 await h.env.run(); assert.deepEqual(h.called,[0,1,2,3,4]);
 assert.match(h.autoStatus.textContent,/2 ainda não consultado/);
 await h.env.run(); assert.deepEqual(h.called,[0,1,2,3,4,5,6]);
 await h.env.run(); assert.deepEqual(h.called,[0,1,2,3,4,5,6,0,1,2,3,4]);
 assert.equal(h.scrolls(),0);
});
test('interrupting does not mark unvisited items as attempted',async()=>{
 let first=true;
 const h=harness(6,(_it,env)=>{if(first){first=false;env.autoStop=true}return false});
 await h.env.run(); assert.deepEqual(h.called,[0]);
 await h.env.run(); assert.deepEqual(h.called,[0,1,2,3,4,5]);
});
test('completed research reveals export without premature scrolling',async()=>{
 const h=harness(1,it=>{it.refs=[1,2,3];return true});
 await h.env.run(); assert.equal(h.scrolls(),1);assert.match(h.reportStatus.textContent,/Baixe o PDF/);
});
test('single item can be retried without displacing batch order',async()=>{
 const h=harness(6);
 await h.env.run(h.items[5]); await h.env.run();
 assert.deepEqual(h.called,[5,0,1,2,3,4]);
});


test('a single search continues beyond four rounds to retrieve all three distinct references',async()=>{
 let n=0;const h=harness(1,it=>{n++;it.autoMore=n<7;if(n===5||n===6||n===7)it.refs.push(n);return it.refs.length===3});
 await h.env.run();assert.equal(h.called.length,7);assert.equal(h.items[0].refs.length,3);assert.equal(h.scrolls(),1);
});
