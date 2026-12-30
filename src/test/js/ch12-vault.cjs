'use strict';
// Isolated test for server-side deposits and withdrawals with two roles on one account.
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const script=k=>fs.readFileSync(__dirname+'/../../main/resources/scripts-ch12/lib/'+k+'.js','utf8');
const messages=[],tables=[new Map(),new Map(),new Map()];
const db={
 tx(cb){
  const prev=tables.map(m=>new Map(m));
  try{return cb()}catch(e){tables.splice(0,3,...prev);throw e;}
 },
 queryOne(q,id,key){
  if(q.includes('FROM accounts'))return {id};
  if(q.includes('FROM characters'))return (id===900021?900002:900001)===key?{id}:null;
  const map=tables[q.includes('character_kv')?1:0];
  if(q.includes("k='vault'"))return null;
  return map.has(id)?{v:map.get(id)}:null;
 },
 exec(q,a,b,c){
  if(q.startsWith('INSERT INTO character_kv'))tables[1].set(a,c);
  else if(q.startsWith('UPDATE characters'))tables[2].set(b,a);
  else if(q.startsWith('INSERT INTO account_kv'))tables[0].set(a,c);
  else if(q.startsWith('UPDATE account_kv'))tables[0].set(b,a);
  else assert.fail('unexpected SQL');
  return 1;
 }
};
const rules=['[required level]',60,'[required item]',3299,'[upgrade info]',
 ...[0,50,75,100,125,150,175].flatMap((n,i)=>[8*(i+1),1e8+5e7*i,n,i?0:2e6]),'[/upgrade info]'].map(String);
const libs={proto:{inDungeon:s=>s.data.inDungeon,S2C:{CHAT:12,ITEM_LIST:13}},
 pvftext:{tokenize:()=>rules},gm:{noticeBody:v=>v}};
const ctx={require:k=>libs[k],server:{unix:100,sharedGet:()=>null},db,
 pvf:{text:()=>'',items:{get:id=>({name:'test',isEquipment:()=>id===27602,space:0,attachType:'[free]',
   slotStart:id===27602?9:73,slotEnd:id===27602?40:104,stackLimit:1000})}},
 log:{error(){}},messages,module:{exports:{}}};
vm.runInNewContext(script('inventory'),ctx);
libs.inventory=ctx.module.exports;
libs.inventory.sendChanged=()=>{};
ctx.module={exports:{}};
vm.runInNewContext(script('cargo')+'\n'+`function user(cid,aid){
  const bag=new Map(),kv=new Map(),items={list:()=>Array.from(bag.values()),where:k=>items.list().filter(x=>x.space===k),get:(a,b)=>bag.get(a+':'+b),has:(a,b)=>bag.has(a+':'+b),put:([space,slot],obj)=>{const r={space,slot,...obj};bag.set(space+':'+slot,r);return r},remove:(x,y)=>bag.delete(x+':'+y)};
  return {id:cid,accountId:aid,account:{},ch:{id:cid,level:60,gold:3000000,kv,items},data:{},notify(){},flush(){
    if(this.noFlush)return;
    db.exec("INSERT INTO character_kv(character_id,k,v) VALUES(?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)",cid,VSTAMP,JSON.stringify(kv.get(VSTAMP)));
    db.exec("UPDATE characters SET gold=? WHERE id=?",this.ch.gold,cid);
    if(this.fail)throw Error('injected failure');
  }};
}
const a=user(900011,900001),b=user(900012,900001),c=user(900021,900002);
const raw=s=>vaultLoad(s,vaultRules(),false);
let tests=0;
function ok(v,why){if(!v)throw Error(why+' '+messages.slice(-1));tests++}
function cmd(s,x){vaultCommand(s,'!vault '+x)}
function run(s,x){cmd(s,x);cmd(s,'ok')}
const add=(s,slot,itemId,count,extra={})=>s.ch.items.put([0,slot],{itemId,count,...extra});
ok(raw(a).capacity===0,'new');
a.ch.level=59;run(a,'open');ok(raw(a).capacity===0,'under level');
a.ch.level=60;cmd(a,'open');ok(a.ch.gold===3000000&&raw(a).capacity===0,'no charge on preview');
cmd(a,'ok');ok(raw(a).capacity===8&&a.ch.gold===1000000,'open');
cmd(a,'ok');ok(a.ch.gold===1000000,'duplicate');
ok(raw(c).capacity===0,'other account');
add(a,73,3037,55);add(a,74,3299,50);add(a,75,3037,8,{locked:1});add(a,76,3037,3,{expireAt:999999999});
run(a,'put 75 5');run(a,'put 76 2');ok(!raw(a).items.length,'locked or expiring');
run(a,'put 73 24');ok(raw(b).items[0].count===24&&a.ch.items.get(0,73).count===31,'store');
run(b,'get 1 13');ok(raw(a).items[0].count===11&&b.ch.items.get(0,73).count===13,'take');
cmd(b,'ok');ok(raw(a).items[0].count===11,'repeat');
run(c,'get 1 1');ok(c.ch.items.list().length===0,'other account get');
cmd(a,'put 73 4');a.ch.items.get(0,73).count=28;cmd(a,'ok');ok(raw(a).items.length===1&&a.ch.items.get(0,73).count===28,'changed');
cmd(a,'deposit 20000');run(b,'deposit 30000');cmd(a,'ok');ok(raw(b).gold===30000&&a.ch.gold===1000000,'stale preview');
run(a,'withdraw 20000');ok(raw(a).gold===10000&&a.ch.gold===1020000,'gold');
a.fail=true;run(a,'deposit 1000');a.fail=false;
ok(raw(b).gold===10000&&a.ch.gold===1020000,'rollback');
a.noFlush=true;run(a,'deposit 2000');a.noFlush=false;
ok(raw(a).gold===10000&&a.ch.gold===1020000,'no flush');
a.data.inDungeon=true;run(a,'upgrade');a.data.inDungeon=false;ok(raw(a).capacity===8,'dungeon');
run(a,'upgrade');ok(raw(a).capacity===16&&!a.ch.items.has(0,74),'upgrade');
add(a,9,27602,1,{upgrade:12,amplifyType:2,amplifyValue:12,enchantCard:301,grade:4,durability:20,extra:[4,5,0]});
run(a,'put 9 1');ok(!a.ch.items.has(0,9)&&raw(b).items[1].upgrade===12,'weapon deposit');
run(b,'get 2 1');const weapon=b.ch.items.get(0,9);
ok(weapon.upgrade===12&&weapon.enchantCard===301&&weapon.amplifyValue===12&&weapon.extra[1]===5&&raw(b).items.length===1,'weapon receipt');
for(let slot=74;slot<=104;slot++)add(b,slot,3033,1);
run(b,'get 1 11');ok(raw(b).items[0].count===11,'full');
run(b,'withdraw 10001');ok(raw(a).gold===10000,'overdraw');
run(b,'deposit 50000000');ok(raw(a).gold===10000,'insufficient funds');
for(const n of [75,100,125,150,175]){add(a,74,3299,n);run(a,'upgrade');}
ok(raw(b).capacity===56&&!a.ch.items.has(0,74),'max tier');
cmd(a,'upgrade');ok(!a.data.vaultPreview,'no extra tier');
ok(raw(c).capacity===0,'no side effect');

console.log(tests+' vault checks passed');`,{...ctx,console});
