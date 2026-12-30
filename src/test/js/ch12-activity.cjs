'use strict';
// Synthetic PVF, mailbox and game day. No network, live accounts or secret inputs.
const fs=require('node:fs'), vm=require('node:vm'), assert=require('node:assert/strict');
const script=k=>fs.readFileSync(__dirname+'/../../main/resources/scripts-ch12/lib/'+k+'.js','utf8');
const table=(k,a)=>['['+k+']',...a.map(x=>x.join(' ')),'[/'+k+']'].join('\n');
const actions=Array.from({length:119},(_,i)=>{
  const n=i+1,kind=n>34?5:n;
  const pts=kind===13?[4,2,1,0,0]:[1,0,0,0,0];
  return [n,kind===24?22:kind===22?21:kind>25?5:kind,kind,1,...pts,'``',kind===24?'`SUN`':'``',0,0,'`title`','`note`'];
});
const rules=[table('action point list',actions),
  table('action point today reward',[10,60,80,100].map((p,i)=>[i+1,p,1000,2680773+i,1])),
  table('action point medal reward',[[80,89,2680770,1],[90,99,2680771,1],[100,1000,2680772,1]])].join('\n');
const catalog=['[level section]','0 1 60','[/level section]','[level npc]','0 1002 10000','[/level npc]',
  '[dungeon npc]','3503 1000 10000','[/dungeon npc]','[npc] 1002','[level] 0 2',
  '501 0 20 0 1 10','502 0 30 0 1 10','[/level]','[/npc]'].join('\n');
const pvf={text:k=>k.includes('secretshop')?catalog:rules,items:{get:id=>({space:0,isEquipment:()=>false})},
  dungeons:{get:id=>({folderKey:id===3503?'counterattackarea':'ordinary'})}};
const packets=[],mails=new Map();
let day=21003;
const db={tx:cb=>cb(),exec(sql,cid,from,title,body,item,count){
  if(mails.has(cid+title))return 0;
  assert.equal(count,item?1:0);mails.set(cid+title,item);return 1;
},queryOne(sql,cid,from,title){if(sql.includes("FROM characters"))return {id:cid}; const item=mails.get(cid+title);return item===undefined?null:{item_id:item,item_count:item?1:0}}};
const libs={proto:{S2C:{CHAT:12}},mail:{notifyNew(){}},gm:{noticeBody:x=>x}};
const writer=()=>({u32(){return this},u8(){return this}});
for(const k of ['pvftext','fatigue','shop']){
  const ctx={util:{gbk:v=>Buffer.from(v)},module:{exports:{}},pvf,server:{gameDay:()=>day},db,writer,require:n=>libs[n],log:{error(msg,e){throw e}}};
  vm.runInNewContext(script(k),ctx);
  libs[k]=ctx.module.exports;
}
const ap=libs.fatigue,shop=libs.shop;
const s={ch:{id:101,level:40,expertJob:0,kv:new Map()},data:{inDungeon:true},notify:n=>packets.push(n)};
const get=()=>s.ch.kv.get('ap.a12.v1');
assert.equal(ap.apEvent(s,'login'),1);
assert.equal(ap.apEvent(s,'login'),1);
function enter(id){
  const d=s.data.dg={active:true,dungeonId:id,revivals:1,difficulty:0,basisLevel:20};
  shop.enterSecret(s,d);
  assert.equal(shop.openSecret(s,d),false);
  d.bossKilled=d.clearSent=true;
  const sale=shop.openSecret(s,d);
  assert.equal(shop.openSecret(s,d),false);
  ap.apClear(s,d,0);ap.apClear(s,d,0);
  return sale;
}
assert.equal(enter(3503),false);assert.equal(get().total,2);
for(const expected of [6,8,9,9]){
  assert.equal(enter(2),true);
  assert.equal(get().total,expected);
}
assert.equal(packets.filter(n=>n===283).length,4);
assert.equal(mails.size,0);
ap.apEvent(s,3);
assert.deepEqual([...mails.values()],[2680773]);
assert.ok(!packets.includes(12));
s.ch.kv.set('ap.a12.v1',{...get(),claimed:[]});
ap.apEvent(s,'login');
assert.equal(mails.size,1);
const brief=ap.apInbox(s);
assert.ok(brief.body.includes('10/100')&&!brief.body.includes('!ap'));
ap.apInbox(s);
assert.equal(mails.size,2);
s.ch.kv.set('ap.a12.v1',{...get(),total:90});
ap.apEvent(s,'login');
assert.deepEqual([...mails.values()],[2680773,0,2680774,2680775]);
day++;
assert.equal(ap.apEvent(s,'day'),1);
ap.apEvent(s,'login');ap.apEvent(s,'login');
assert.deepEqual([...mails.values()],[2680773,0,2680774,2680775,2680771]);
assert.equal(enter(3503),false);assert.equal(get().total,1);
console.log('AP Sunday, secret vendor, staged scoring, duplicate claims and next-day medal passed');

// The same completion may arrive more than once. Only the server-created run object counts.
const state=()=>s.ch.kv.get('ap.a12.v1');
const run=(fields={})=>({active:true,bossKilled:true,clearSent:true,dungeonId:2,followers:[],revivals:1,difficulty:0,...fields});
const once=d=>{ap.apClear(s,d,0);ap.apClear(s,d,0)};
for(let start=0;start<=100;start++){
  for(let clears=0;clears<=6;clears++){
    s.ch.kv.set('ap.a12.v1',{...state(),total:start,catchUpClears:0});
    for(let i=0;i<clears;i++)once(run());
    assert.equal(state().total,start<80?start:Math.min(100,start+clears*5));
    assert.ok(state().catchUpClears<=4);
  }
}
s.ch.kv.set('ap.a12.v1',{...state(),total:79,hits:{},catchUpClears:0});
once(run({revivals:0}));
assert.equal(state().total,80);
for(const opts of [{clearSent:false},{active:false},{tutorial:true},{bossKilled:false},{tower:true},{altar:true},{dungeonId:100},{dungeonId:3503}]){
  once(run(opts));assert.equal(state().total,80);
}
for(let i=0;i<4;i++)once(run());
assert.equal(state().total,100);
assert.equal(state().catchUpClears,4);
ap.apEvent(s,'claim',100);ap.apEvent(s,'claim',100);
assert.equal([...mails.values()].filter(i=>i===2680776).length,1);
day++;ap.apEvent(s,'login');
assert.equal(state().total,1);
assert.equal(state().catchUpClears,undefined);
assert.equal([...mails.values()].filter(i=>i===2680772).length,1);
console.log('707 catch-up scenarios, exclusions, duplicate clears, gold medal and game-day reset passed');
