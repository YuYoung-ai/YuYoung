// Shared by the combined inspection form and the server-side stock dispatcher.
// A document contains one 교환품 selection per device. Only HP has SN fields.
import {excludedParts,lookupLegacy,partKey,replacementText} from './catalog.mjs';

export const hpItemId='item-HP';
export const inspectionSn=value=>String(value||'').normalize('NFKC').trim().toUpperCase();
export const stockPart=part=>!!partKey(part)&&!excludedParts.some(x=>partKey(x)===partKey(part));

export function inspectionOwner(people,engineer) {
  const name=String(engineer||'').trim();
  const matches=people.filter(person=>name&&(person.engineer||person.name)===name);
  return matches.length===1?matches[0]:null;
}

export function inspectionChoices(view,ownerId,{includeEmpty=false}={}) {
  const items=new Map(view.items.filter(i=>i.active&&i.csEnabled).map(i=>[i.id,i]));
  const available=new Map(view.balances.filter(b=>b.locationId===ownerId&&b.qty>0).map(b=>[b.variantId,b.qty]));
  const parts=new Map(),hp=new Map(),serials=[];
  for(const v of view.variants){
    const item=items.get(v.itemId);
    if(!item||!v.active||v.openingDeferred||(!includeEmpty&&!available.has(v.id)))continue;
    if(item.serial&&item.id!==hpItemId)continue;
    const {name,detail}=replacementText(item,v);
    const group=parts.get(name)||{name,qty:0,itemId:item.id,terms:[item.code,item.category,...(item.aliases||[])]};
    group.qty+=available.get(v.id)??0;
    group.terms.push(v.sku,detail);
    parts.set(name,group);
    if(item.id===hpItemId&&item.serial&&available.has(v.id))hp.set(v.id,{name,detail,variant:v});
  }
  for(const unit of view.serials){
    const item=hp.get(unit.variantId);
    if(item&&unit.locationId===ownerId&&unit.status==='AVAILABLE'&&unit.sn)
      serials.push({...item,sn:inspectionSn(unit.sn)});
  }
  return {parts,serials};
}

function inspectionVariants(view,part) {
  return lookupLegacy(view.items,view.variants.filter(v=>!v.openingDeferred),part);
}

export function isInspectionHp(view,part) {
  const matches=inspectionVariants(view,part);
  return matches.length>0&&matches.every(v=>v.itemId===hpItemId);
}

export function matchInspectionPart(view,ownerId,fields) {
  const review=reviewReason=>({ownerId,reviewReason,lines:[]});
  const matches=inspectionVariants(view,fields.part);
  if(!matches.length)return review('교환품의 등록 여부와 품목명을 확인하세요.');
  const handpiece=matches.every(v=>v.itemId===hpItemId);
  const line={id:'exchange',qty:1};
  if(handpiece){
    const sn=inspectionSn(fields.hpIn),outSn=inspectionSn(fields.hpOut);
    const inVersion=String(fields.uVer||'').trim(),outVersion=String(fields.wVer||'').trim();
    const checkHp=reason=>({...review(reason),reviewHp:{
      hpIn:fields.hpIn||'',hpOut:fields.hpOut||'',uVer:inVersion,wVer:outVersion
    }});
    if(!sn||[sn,outSn].some(s=>s.length>96||/[,;\s/|、，\x00-\x1f\x7f]/u.test(s))||
        [inVersion,outVersion].some(v=>v.length>40||/[\x00-\x1f\x7f]/u.test(v))||sn===outSn||(!outSn&&outVersion))
      return checkHp('HP 교체품·회수품 S/N과 버전을 확인하세요.');
    const found=inspectionChoices(view,ownerId).serials.filter(s=>s.sn===sn&&matches.some(v=>v.id===s.variant.id));
    if(found.length!==1)return checkHp('담당자가 보유한 HP 교체품 S/N을 확인하세요.');
    const {variant}=found[0];
    if(inVersion&&variant.version!==inVersion)return checkHp('HP 교체품 버전이 보유 재고와 다릅니다.');
    Object.assign(line,{variantId:variant.id,sn,inVersion:variant.version||'',outSn,outVersion});
  }else{
    if(matches.length!==1||view.items.find(i=>i.id===matches[0].itemId)?.serial)
      return review('교환품의 세부 품목을 확인하세요.');
    line.variantId=matches[0].id;
  }
  return {ownerId,reviewReason:'',lines:[line]};
}
