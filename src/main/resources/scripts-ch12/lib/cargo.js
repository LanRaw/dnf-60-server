// @kind library
// @name cargo
// @title 物品空间：背包/仓库/账号金库/穿戴
// @category 公共库
// @desc MOVE_ITEMSPACE（19）的全部移动规则：背包内交换/拆分/合并（A12 SwapBagItems）、穿戴（C# HandleMoveItem + A12 ReadEquipmentMove）、个人仓库（A12 Handle_CARGO_MOVE，网络 space 2，存 character_items space 1）、账号金库空间未确认。禁用暂定空间写入，使用 !vault 在城镇查询并确认存取。

'use strict';

const P = require('proto');

/** 个人仓库格数（A12 cargo_capacity 取值 8,24,...,120；新角色默认 8 格铁质金库，需通过金库升级工具逐步扩充到 120 格坚固的金刚石金库）。 */
const CARGO_DEFAULT = 8;
/** ch12 未开户没有容量。不得套用个人仓库的 120 格上限。 */
const VAULT_DEFAULT = 0;

function inv() { return require('inventory'); }

/** 个人仓库格数。 */
function cargoCapacity(s) {
  const c = Number(s.ch.kv.get('cargoCapacity', CARGO_DEFAULT));
  return c >= 8 && c <= 120 ? c : CARGO_DEFAULT;
}

/**
 * 只读兼容接口。未开户、非 A12 档位或记录异常均返回空视图。
 * 已有账号数据不迁移、不裁剪，也不把物品放入角色 space 2。
 */
function vaultData(s) {
  const empty = { capacity: VAULT_DEFAULT, items: [] };
  const kv = s && s.account && s.account.kv;
  if (!kv || typeof kv.get !== 'function') return empty;
  const v = kv.get('vault', null);
  if (!v || ![8, 16, 24, 32, 40, 48, 56].includes(v.capacity) || !Array.isArray(v.items)) return empty;
  const used = new Set();
  for (const r of v.items) {
    if (!r || !Number.isInteger(r.slot) || r.slot < 0 || r.slot >= v.capacity ||
        used.has(r.slot) || !Number.isInteger(r.itemId) || r.itemId < 1 ||
        !Number.isInteger(r.count) || r.count < 1) return empty;
    used.add(r.slot);
  }
  return JSON.parse(JSON.stringify(v));
}

// A12 未验证开户、扣费和金币协议。禁止通过兼容接口覆盖已有余额、物品或扩展字段。
function saveVault(s, v) { return false; }

function rowContainer(s, space, wire, slotOk) {
  return {
    wire, space,
    get(slot) { return inv().liveRow(s, space, slot); },
    put(slot, values) { return s.ch.items.put([space, slot], inv().putValues(values)); },
    remove(slot) { s.ch.items.remove(space, slot); },
    valid: slotOk,
    commit() {},
  };
}

function bagSlotOk(slot, itemId) {
  const I = inv();
  if (!itemId) return slot >= 3 && slot <= 168;
  const d = I.itemDef(itemId);
  if (!d) return false;
  if (I.isAvatarItem(itemId)) return false; // 时装只能放在时装栏（space 4）
  const [a, b] = I.rangeOf(itemId);
  if (slot >= a && slot <= b) return true;
  // 快捷栏 3..8：消耗品（C# 消耗品优先快捷栏）与装备（C# 背包满时溢出到快捷栏）
  return slot >= 3 && slot <= 8 && (a === I.SLOTS.CONSUMABLE[0] || d.isEquipment());
}

/**
 * 取网络空间号对应的容器，不支持返回 null。
 * @param {Session} s
 * @param {number} wire
 */
function container(s, wire) {
  const I = inv();
  if (wire === I.WIRE.BAG) return rowContainer(s, I.SPACE.BAG, wire, bagSlotOk);
  if (wire === I.WIRE.AVATAR) {
    return rowContainer(s, I.SPACE.AVATAR, wire, (slot, itemId) => slot >= I.SLOTS.AVATAR[0] && slot <= I.SLOTS.AVATAR[1] && (!itemId || I.isAvatarItem(itemId)));
  }
  if (wire === I.WIRE.CARGO) {
    const cap = cargoCapacity(s);
    return rowContainer(s, I.SPACE.STORAGE, wire, (slot, itemId) => slot >= 0 && slot < cap && !(itemId && I.isAvatarItem(itemId)));
  }
  // 暂定的账号空间不是可写容器。与其他未知空间一致，在转移物品前拒绝。
  return null;
}

/**
 * 两个容器之间（或同一容器内）移动物品，规则：
 *  - 目标空：整格移动；可堆叠且 count < 数量时拆分。
 *  - 目标同物品可合并：合并到堆叠上限（A12 SwapBagItems stackLimit），返回实际移动数量。
 *  - 否则整格交换（双方都要适合对方槽位）。
 * @returns {number} 实际移动数量，失败 0
 */
function transfer(src, srcSlot, dst, dstSlot, count, expectItem) {
  const I = inv();
  if (src.wire === dst.wire && srcSlot === dstSlot) return 0;
  const a = src.get(srcSlot);
  if (!a || (expectItem && a.itemId !== expectItem)) return 0;
  if (!dst.valid(dstSlot, a.itemId)) return 0;
  const eq = I.isEquipment(a.itemId);
  const total = Number(a.count);
  let n = eq ? 1 : (count > 0 ? Math.min(Math.floor(count), total) : total);
  if (n <= 0) return 0;
  const b = dst.get(dstSlot);
  const va = I.copyFields(a);
  if (!b) {
    if (n === total || eq) {
      src.remove(srcSlot);
      dst.put(dstSlot, va);
      return eq ? 1 : total;
    }
    dst.put(dstSlot, Object.assign({}, va, { count: n }));
    a.count = total - n;
    return n;
  }
  if (!eq && b.itemId === a.itemId && !Number(a.expireAt || 0) && !Number(b.expireAt || 0) && !!a.seal === !!b.seal) {
    const room = I.stackLimit(a.itemId) - Number(b.count);
    const m = Math.min(n, room);
    if (m <= 0) return 0;
    b.count = Number(b.count) + m;
    if (m === total) src.remove(srcSlot); else a.count = total - m;
    return m;
  }
  // 交换：仅限同一容器内整格交换（DNF.exe sub_4B4700 0x4b481a：跨空间移动目标格有不同物品时直接返回 0，不支持交换）
  if (src.wire !== dst.wire) return 0;
  if (n !== total && !eq) return 0;
  if (!src.valid(srcSlot, b.itemId)) return 0;
  const vb = I.copyFields(b);
  src.put(srcSlot, vb);
  dst.put(dstSlot, va);
  return eq ? 1 : total;
}

/**
 * 解析 19 号请求（C# HandleMoveItem ≥14 字节分支 / A12 22 字节）：u8 源空间 + u16 源槽 + u32 源物品 + u32 数量 + u8 目标空间 + u16 目标槽 + u32 目标物品。
 * @param {PacketReader} pkt
 */
function readMove(pkt) {
  return {
    srcWire: pkt.u8(), srcSlot: pkt.u16(), srcItem: pkt.u32(), count: pkt.u32(),
    dstWire: pkt.u8(), dstSlot: pkt.u16(), dstItem: pkt.u32(),
  };
}

/**
 * 执行一次 MOVE_ITEMSPACE。
 * @param {Session} s
 * @param {Object} m readMove 结果
 * @returns {{ok:boolean, srcWire:number, srcSlot:number, count:number, dstWire:number, dstSlot:number, worn:boolean}}
 */
function move(s, m) {
  const I = inv();
  const fail = { ok: false, srcWire: m.srcWire, dstWire: m.dstWire };
  const W = I.WIRE;
  // ---- 穿戴 / 卸下（背包 0 / 时装栏 1 ↔ 穿戴栏 3） ----
  const holds = (w) => w === W.BAG || w === W.AVATAR;
  if ((holds(m.srcWire) && m.dstWire === W.WORN) || (m.srcWire === W.WORN && holds(m.dstWire))) {
    const equipping = m.srcWire !== W.WORN;
    const wire = equipping ? m.srcWire : m.dstWire;
    const holdSlot = equipping ? m.srcSlot : m.dstSlot;
    const equipSlot = equipping ? m.dstSlot : m.srcSlot;
    const wantHeld = equipping ? m.srcItem : m.dstItem;
    const wantWorn = equipping ? m.dstItem : m.srcItem;
    if (equipSlot > 22) return fail;
    let wornRow = I.liveRow(s, I.SPACE.WORN, equipSlot);
    if (wantWorn && wornRow && wornRow.itemId !== wantWorn) return fail;
    // 卸下的时装一律回时装栏（客户端把它拖到背包页签时也一样）
    let space = I.wireToSpace(wire);
    let slotLo = wire === W.AVATAR ? I.SLOTS.AVATAR[0] : 3;
    let slotHi = wire === W.AVATAR ? I.SLOTS.AVATAR[1] : 168;
    let slot = holdSlot;
    if (!equipping && wornRow && I.isAvatarItem(wornRow.itemId)) {
      space = I.SPACE.AVATAR; slotLo = I.SLOTS.AVATAR[0]; slotHi = I.SLOTS.AVATAR[1];
      if (wire !== W.AVATAR || slot < slotLo || slot > slotHi) slot = I.firstEmptyIn(s.ch, I.SPACE.AVATAR, slotLo, slotHi);
      if (slot < 0) return fail;
    }
    if (slot < slotLo || slot > slotHi) return fail;
    let heldRow = I.liveRow(s, space, slot);
    // C#：源格没有该物品时按物品编号在源空间里找（客户端界面与服务端槽位不同步时）
    if (equipping && wantHeld && (!heldRow || heldRow.itemId !== wantHeld)) {
      const alt = s.ch.items.where(space).find(r => r.itemId === wantHeld && r.slot >= slotLo && !I.isExpired(r));
      if (!alt) return fail;
      heldRow = alt;
    }
    if (!heldRow && !wornRow) return fail;
    // 霸王之契约有效期内放宽穿戴等级（客户端详情面板同样会把需求等级显示为降低后的绿色数值）。
    if (heldRow && require('equip').wearError(s.ch, heldRow.itemId, equipSlot, require('equip').monarchLevelAllowance(s.account))) return fail;
    if (wornRow && space === I.SPACE.BAG && !bagSlotOk(heldRow ? heldRow.slot : slot, wornRow.itemId)) return fail;
    const realSlot = heldRow ? heldRow.slot : slot;
    s.ch.items.move([space, realSlot], [I.SPACE.WORN, equipSlot]);
    // C# 0x413140：回包固定为 (背包/时装栏, 槽) ↔ (3, 穿戴槽)
    return { ok: true, srcWire: I.spaceToWire(space), srcSlot: realSlot, count: 1, dstWire: W.WORN, dstSlot: equipSlot, worn: true };
  }
  const src = container(s, m.srcWire);
  const dst = m.dstWire === m.srcWire ? src : container(s, m.dstWire);
  if (!src || !dst) return fail;
  // 仓库/金库只能在城镇操作（A12 Handle_CARGO_MOVE：不在副本）
  if ((src.wire !== W.BAG || dst.wire !== W.BAG) && P.inDungeon(s)) return fail;
  // 仓库/金库之间不直接互转（A12 只支持 背包↔仓库、仓库内）
  if (src.wire !== W.BAG && dst.wire !== W.BAG && src.wire !== dst.wire) return fail;
  // 时装栏只能在栏内整理，不与背包/仓库互转（时装进出只通过穿戴栏）
  if ((src.wire === W.AVATAR || dst.wire === W.AVATAR) && src.wire !== dst.wire) return fail;
  // A12 实测同容器移动（如背包内 28→36）客户端发送的是 (空目标槽, 0, count=0, 非空源槽, 源物品)；
  // 当 src 为空而 dst 有物品时自动对调端点，并按对称顺序回包（sub_41C1C0 调用 sub_1E97982 对调）。
  let sSlot = m.srcSlot, sItem = m.srcItem, dSlot = m.dstSlot, dItem = m.dstItem;
  if (src.wire === dst.wire && sSlot !== dSlot && !src.get(sSlot) && dst.get(dSlot)) {
    sSlot = m.dstSlot; sItem = m.dstItem;
    dSlot = m.srcSlot; dItem = m.srcItem;
  }
  const n = transfer(src, sSlot, dst, dSlot, m.count, sItem);
  if (!n) return fail;
  src.commit();
  if (dst !== src) dst.commit();
  return { ok: true, srcWire: m.srcWire, srcSlot: sSlot, count: n, dstWire: m.dstWire, dstSlot: dSlot, worn: false };
}

function syncBody(wire, capacity, rows) {
  const I = inv();
  const w = writer().u8(wire).u16(capacity).u16(rows.length);
  for (const r of rows) I.writeRow(w, r);
  return w;
}

/**
 * 个人仓库全量 0:13（A12 BuildInventorySync space 2：u8 2 + u16 格数 + u16 数量 + N×21 字节）。
 * @param {Session} s
 */
function sendCargo(s) {
  if (!s.ch) return;
  const I = inv();
  const rows = s.ch.items.where(I.SPACE.STORAGE).filter(r => r.itemId > 0 && !I.isExpired(r));
  s.notify(P.S2C.ITEM_LIST, syncBody(I.WIRE.CARGO, cargoCapacity(s), rows));
}

/** 保留调用接口，禁止按个人仓库格式猜测账号金库同步。 */
function sendVault(s) { return false; }

function sendAll(s) {
  sendCargo(s);
}

/**
 * 整理个人仓库（A12 CompactMainBag space 2）：按物品编号排序压缩到 0..n-1。
 * @param {Session} s
 */
function sortCargo(s) {
  const I = inv();
  const rows = s.ch.items.where(I.SPACE.STORAGE).filter(r => r.itemId > 0).map(r => Object.assign({ slot: r.slot }, I.copyFields(r)));
  rows.sort((a, b) => a.itemId - b.itemId || a.slot - b.slot);
  for (const r of s.ch.items.where(I.SPACE.STORAGE)) s.ch.items.remove(I.SPACE.STORAGE, r.slot);
  rows.forEach((r, i) => s.ch.items.put([I.SPACE.STORAGE, i], I.putValues(r)));
}

module.exports = {
  CARGO_DEFAULT, VAULT_DEFAULT, cargoCapacity, vaultData, saveVault, container, transfer, readMove, move,
  sendCargo, sendVault, sendAll, sortCargo, bagSlotOk,
};


// A12 command fallback. Never treat an unverified client item space as writable.
// db.tx and the role flush use the same Spring transaction. Lock the account
// before reading its current balance, including when no account_kv row exists.
const VKEY='ch12.shared.v1', VSTAMP='ch12.shared.receipt';
function vaultRules() {
  const t=require('pvftext').tokenize(pvf.text('etc/accountcargo.etc')||'');
  const a=t.indexOf('[upgrade info]'), b=t.indexOf('[/upgrade info]');
  const level=Number(t[t.indexOf('[required level]')+1]);
  const material=Number(t[t.indexOf('[required item]')+1]);
  if (a<0 || b-a!==29 || level!==60 || material!==3299) throw Error('vault rules');
  const tiers=[];
  for (let i=a+1;i<b;i+=4) {
    const [capacity,cap,cost,fee]=t.slice(i,i+4).map(Number);
    if (capacity!==(tiers.length+1)*8 || cap!==100000000+tiers.length*50000000 ||
        cost!==[0,50,75,100,125,150,175][tiers.length] || fee!==(tiers.length?0:2000000)) throw Error('vault tier');
    tiers.push({capacity,cap,cost,fee});
  }
  return {level,material,tiers};
}
function vaultTell(s,text) {
  s.notify(P.S2C.CHAT,require('gm').noticeBody('[账号金库] '+text));
}
function vaultAssert(ok,msg) {
  if (!ok) {const e=Error('vault rejected');e.vaultReason=msg;throw e;}
}
function vaultAllowed(r) {
  const I=inv(),d=r&&I.itemDef(r.itemId);
  return !!(d && Number.isSafeInteger(r.count) && r.count>=1 && r.count<=I.stackLimit(r.itemId) &&
    d.space===0 && !d.isQuestItem && !I.isAvatarItem(r.itemId) && !I.isTowerItem(r.itemId) &&
    !I.isLocked(r) && !Number(r.expireAt||0) && ['[free]','[trade]'].includes(String(d.attachType)) &&
    (!d.isEquipment() || r.count===1));
}
function vaultLoad(s,rules,write) {
  const account=s.accountId;
  if (write) {
    const owner=db.queryOne('SELECT id FROM accounts WHERE id=? FOR UPDATE',account);
    const role=db.queryOne('SELECT id FROM characters WHERE id=? AND account_id=? AND deleted=0 FOR UPDATE',s.ch.id,account);
    vaultAssert(owner&&role,'角色归属异常。');
  }
  const row=db.queryOne("SELECT v FROM account_kv WHERE account_id=? AND k=?"+(write?' FOR UPDATE':''),account,VKEY);
  if (!row) {
    vaultAssert(!db.queryOne("SELECT 1 AS present FROM account_kv WHERE account_id=? AND k='vault'",account),'检测到旧金库，请管理员核对，不自动覆盖。');
    return {capacity:0,gold:0,items:[],rev:0};
  }
  const v=JSON.parse(String(row.v)),tier=rules.tiers.find(t=>t.capacity===v.capacity);
  vaultAssert(tier && Number.isSafeInteger(v.rev) && v.rev>0 && Number.isSafeInteger(v.gold) &&
    v.gold>=0 && v.gold<=tier.cap && Array.isArray(v.items) && v.items.length<=v.capacity,'金库记录异常。');
  const used=new Set();
  for(const r of v.items) {
    vaultAssert(r && Number.isInteger(r.slot) && r.slot>=1 && r.slot<=v.capacity && !used.has(r.slot) &&
      Number.isInteger(r.itemId) && r.itemId>0 && Number.isInteger(r.count) && r.count>0,'格子记录异常。');
    used.add(r.slot);
  }
  return v;
}
function vaultPlan(s,v,rules,parts,apply) {
  const I=inv(),ch=s.ch,[op,x,y]=parts,slot=Number(x),qty=Number(y);
  const tier=rules.tiers.find(t=>t.capacity===v.capacity);
  const need=(ok,msg)=>vaultAssert(ok,msg||'输入 !vault help 查看命令。');
  let label='',updated=[],cost=0;
  if (op==='open') {
    need(parts.length===1 && !tier,'已开户或参数错误。');
    need(ch.level>=rules.level,'需60级角色开户。');
    const t=rules.tiers[0];cost=t.fee;
    label='开户 '+t.capacity+' 格，消耗 '+cost+' 金币';
    if (apply) v.capacity=t.capacity;
  } else {
    need(tier,'请先 !vault open 开户。');
    if (op==='upgrade') {
      const t=rules.tiers[v.capacity/8];
      need(parts.length===1 && t,'已满级或参数错误。');
      const rows=ch.items.where(0).filter(r=>r.itemId===rules.material && r.slot>=3 && !I.isLocked(r) && !r.expireAt && r.count>0);
      need(rows.reduce((a,r)=>a+r.count,0)>=t.cost,'升级需要 '+t.cost+' 个未锁定的材料 #'+rules.material);
      label='扩充至 '+t.capacity+' 格，消耗 #'+rules.material+' ×'+t.cost;
      if(apply){
        let left=t.cost;
        for(const r of rows){
          if(!left)break;
          const n=Math.min(left,r.count),change=I.takeFrom(s,0,r.slot,n);
          need(change,'材料已改变。');updated.push(change);left-=n;
        }
        need(!left);v.capacity=t.capacity;
      }
    } else if (op==='deposit'||op==='withdraw') {
      need(parts.length===2 && Number.isSafeInteger(slot)&&slot>0);
      cost=op==='deposit'?slot:-slot;
      need(v.gold+cost>=0 && v.gold+cost<=tier.cap,'金库余额不足或超出容量。');
      label=(cost>0?'存入':'取出')+slot+' 金币';
      if(apply)v.gold+=cost;
    } else {
      need((op==='put'||op==='get') && parts.length===3 && Number.isInteger(slot) && Number.isInteger(qty)&&qty>0);
      const put=op==='put';
      const r=put?ch.items.get(0,slot):v.items.find(it=>it.slot===slot);
      need(r && (!put || slot>=3) && vaultAllowed(r) && qty<=r.count,'仅允许足量、可交易、永久且未锁定的普通物品。');
      const fields=I.copyFields(r);
      const mark=JSON.stringify(fields);
      fields.count=qty;
      label=(put?'存入':'取出')+(I.itemDef(r.itemId).name||'物品')+' #'+r.itemId+' ×'+qty+'，来源格 '+slot;
      if(put){
        need(v.items.length<v.capacity,'金库已满。');
        if(apply){
          let free=1;while(v.items.some(i=>i.slot===free))free++;
          const change=I.takeFrom(s,0,slot,qty);
          need(change,'物品已改变。');updated.push(change);
          v.items.push(Object.assign({slot:free},fields));
        }
      }else if(apply){
        const [start,end]=I.rangeOf(r.itemId);
        const free=I.firstEmpty(ch,start,end);
        need(free>0,'对应背包栏需要一个空格。');
        const result=ch.items.put([0,free],I.putValues(fields));
        need(result && JSON.stringify(I.copyFields(result))===JSON.stringify(fields),'物品字段不一致。');
        updated.push(result);
        if(r.count===qty)v.items=v.items.filter(i=>i.slot!==slot);else r.count-=qty;
      }
      return {label,updated,mark};
    }
  }
  need(I.gold(s)>=cost && I.gold(s)-cost<=I.LIMIT.GOLD,'角色金币不足或超出上限。');
  if(apply&&cost)need(I.addGold(s,-cost),'金币变动失败。');
  return {label,updated,mark:label};
}
function vaultCommand(s,text) {
  const I=inv();
  let message;
  try {
    vaultAssert(s && s.ch && s.account && s.accountId>0 && !s.closed && !P.inDungeon(s) &&
      !s.data.inSelect && !s.data.pstore && !s.data.pstoreSetup && !server.sharedGet('trade.s.'+s.id,null),'请退出副本、交易或摆摊，回城后操作。');
    const rules=vaultRules(),parts=text.trim().toLowerCase().split(/\s+/).slice(1);
    const op=parts[0]||'list',cid=s.ch.id,aid=s.accountId;
    const pending=s.data.vaultPreview;s.data.vaultPreview=null;
    if(op==='help'){
      vaultTell(s,'!vault open 开户，upgrade 扩容，list 金库，bag 背包。列表可加页码。');
      vaultTell(s,'!vault put 背包格 数量 / !vault get 金库格 数量');
      vaultTell(s,'!vault deposit 金额 / !vault withdraw 金额。预览后 !vault ok 确认。');return;
    }
    if(op!=='ok'){
      const v=vaultLoad(s,rules,false);
      if(op==='bag'||op==='list'){
        const rows=(op==='bag'?s.ch.items.where(0).filter(r=>r.slot>=3&&vaultAllowed(r)):v.items).slice().sort((a,b)=>a.slot-b.slot);
        const page=Number(parts[1]||1),pages=Math.max(1,Math.ceil(rows.length/5));
        vaultAssert(Number.isInteger(page)&&page>=1&&page<=pages,'页码无效。');
        const t=rules.tiers.find(a=>a.capacity===v.capacity);
        vaultTell(s,(op==='bag'?'可存背包':t?'已用 '+rows.length+'/'+v.capacity+'，金币 '+v.gold+'/'+t.cap:'未开户，!vault open')+' 第'+page+'/'+pages+'页，!vault help');
        for(const r of rows.slice((page-1)*5,page*5))vaultTell(s,r.slot+' 格 '+(I.itemDef(r.itemId)||{}).name+' #'+r.itemId+' ×'+r.count);
        return;
      }
      const req=vaultPlan(s,v,rules,parts,false);
      s.data.vaultPreview={cid,aid,rev:v.rev,parts,mark:req.mark,until:server.unix+60};
      vaultTell(s,req.label+'。60秒内发送 !vault ok 确认。');return;
    }
    vaultAssert(parts.length===1 && pending && pending.cid===cid && pending.aid===aid && pending.until>server.unix,'请重新预览操作。');
    const snap=I.snapshot(s),prev=s.ch.kv.get(VSTAMP,0);
    let result;
    try {
      db.tx(()=>{
        const v=vaultLoad(s,rules,true);
        vaultAssert(v.rev===pending.rev,'金库已变化，请重新查询。');
        result=vaultPlan(s,v,rules,pending.parts,true);
        vaultAssert(result.mark===pending.mark,'预览后物品已改变。');
        v.rev++;
        const receipt=String(cid)+'-'+String(v.rev);
        s.ch.kv.set(VSTAMP,receipt);
        s.flush();
        const stamp=db.queryOne('SELECT v FROM character_kv WHERE character_id=? AND k=?',cid,VSTAMP);
        vaultAssert(stamp && JSON.parse(String(stamp.v))===receipt,'角色存档未确认。');
        const json=JSON.stringify(v);
        const n=v.rev===1?db.exec('INSERT INTO account_kv(account_id,k,v) VALUES (?,?,?)',aid,VKEY,json):
          db.exec('UPDATE account_kv SET v=? WHERE account_id=? AND k=?',json,aid,VKEY);
        vaultAssert(n===1,'金库写入失败。');
        return true;
      });
    } catch(e) {
      snap.restore();s.ch.kv.set(VSTAMP,prev);throw e;
    }
    message=result.label+'，已完成。';
    try{I.sendChanged(s,result.updated,true);}catch(e){message+='请重登刷新。';}
  } catch(e){message=e.vaultReason||'未确认成功，请查看金库后再操作。';if(!e.vaultReason)log.error('vault command failed',e);}
  vaultTell(s,message);
}
module.exports.vaultCommand=vaultCommand;
