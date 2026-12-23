// Trusted BAZ server -> dedicated inventory Worker. Never forward user-supplied identities.
import { flushInventory, syncCorrection } from './inventory-outbox.mjs';

export function inventoryOptions(get) {
  const since = get('INVENTORY_SINCE') || '';
  return {
    inventoryEnabled:get('INVENTORY_ENABLED')==='true' && /^\d{4}-\d\d-\d\dT/.test(since) &&
      Number.isFinite(Date.parse(since)) && Date.parse(since) <= Date.now(),
    inventorySince:since
  };
}
export async function inventoryCall(get,accounts,actorId,action,payload,internal=false,transport=fetch) {
  if (!inventoryOptions(get).inventoryEnabled) throw new Error('재고관리가 비활성 상태입니다.');
  const secret = get('INVENTORY_SHARED_KEY'), endpoint = new URL(get('INVENTORY_WORKER_URL'));
  if (!secret || secret.length<32 || endpoint.protocol!=='https:' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || endpoint.pathname!=='/inventory/v1') throw new Error('재고 연결 설정을 확인하세요.');
  const encoder=new TextEncoder(), time=String(Date.now());
  const body=JSON.stringify({accounts,actorId,action,payload,internal});
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const signature=await crypto.subtle.sign('HMAC',key,encoder.encode(time+'.'+body));
  const hex=Array.from(new Uint8Array(signature),n=>n.toString(16).padStart(2,'0')).join('');
  const result=await transport(endpoint,{
    method:'POST',body,redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{'content-type':'application/json','X-Inventory-Time':time,'X-Inventory-Signature':hex}
  });
  if(result.redirected || (result.status>=300 && result.status<400))throw new Error('재고 연결 경로가 변경되었습니다.');
  const data=await result.json();
  if (!result.ok && ![400,409].includes(result.status)) throw new Error('재고 서버 응답 오류');
  return {status:result.status,body:data};
}

export async function inventoryJobs(kv,call,enqueue,publication) {
  const send=async(action,payload)=>{
    const result=await call(action,payload);
    if (!result.body.success) throw Object.assign(new Error('재고 반영 대기'),{status:result.status});
    return result.body.data;
  };
  const stats=await flushInventory(kv,async payload=>{
    const data=await send('cs.event',payload);
    if (data.accepted!==true) throw new Error('재고 수신 대기');
  },Date.now(),publication);
  const {notifications,corrections=[]}=await send('tick',{});
  const ids=[],corrected=[];
  for(const fix of corrections) if(await syncCorrection(kv,fix))corrected.push(fix.correctionId);
  for (const n of notifications) {
    const event={schema:2,id:'inv_'+n.id,kind:'inventory',recipientUid:n.recipientId,audience:'uid',
      hospitalName:n.title,summary:n.message,createdAt:n.at};
    if (await enqueue(event)) ids.push(n.id);
  }
  if (ids.length || corrected.length) await send('ack',{ids,corrected});
  if(ids.length)stats.notices=ids.length;
  return stats;
}
