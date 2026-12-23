// Same authenticated BAZ endpoint as work requests. The browser never contacts D1.
export const inventoryEnabled = () => globalThis.BAZ_INVENTORY_ENABLED === true;
let revision, account, uid;
const reads=new Set(['snapshot','cs.form','collection','ledger','usage','integrity','receipt','queue.status','queue.health']);
async function digest(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
// Persist only the operation identity, action and base revision. Never store form values.
const prefix=async id=>'cs.inventory.pending.v1.'+await digest(id)+'.';
function outstanding(root){
  const records=[];
  for(let i=0;i<localStorage.length;i++){
    const key=localStorage.key(i);
    if(!key?.startsWith(root))continue;
    const entry=JSON.parse(localStorage.getItem(key));
    if(entry?.opId)records.push({...entry,key});
  }
  return records;
}
export async function inventoryRequest(action, payload = {}) {
  if (!inventoryEnabled()) throw new Error('재고관리 기능이 비활성 상태입니다.');
  const api = globalThis.BazWorkAPI, auth = globalThis.BazAuth;
  if (!api || !auth?.token()) throw new Error('BAZ 로그인이 필요합니다.');
  const user=auth.name();
  if (user!==account) {account=user;uid=revision=undefined;}
  const verify=()=>{if(user!==auth.name()||user!==account)throw new Error('계정이 변경되었습니다. 새로고침하세요.');};
  async function send(act,input,key){
    verify();
    const result=await api.post('inventory_api',{inventoryAction:act,payload:input},{includeStatus:true});
    verify();
    if(!result.success){
      if(key && [400,409].includes(result.httpStatus))localStorage.removeItem(key);
      throw new Error(result.error || '저장 결과를 확인하지 못했습니다. 같은 내용으로 재시도하세요.');
    }
    const next=result.data;
    if(act!=='cs.form' && next.me && Number.isSafeInteger(next.revision)){
      if(uid && uid!==next.me.id)throw new Error('다시 로그인하세요.');
      uid=next.me.id;
      revision=next.revision;
      if(key)localStorage.removeItem(key);
      try{
        next.pendingWrites=outstanding(await prefix(uid)).map(({key,...item})=>item);
      }catch{next.storageBlocked=true;}
    }
    return next;
  }
  if(reads.has(action))return send(action,payload);
  if(action.startsWith('queue.'))return send(action,{...payload,opId:api.id()});
  if(!uid)await inventoryRequest('snapshot');
  const id=uid, root=await prefix(id);
  if(action==='checkReceipt'){
    const record=outstanding(root).find(r=>r.opId===payload.opId);
    if(!record)throw new Error('다른 창에서 이미 확인했습니다. 다시 조회하세요.');
    const {receipt}=await send('receipt',{accountId:id,opId:record.opId});
    if(!receipt)throw new Error('아직 반영 영수증이 없습니다. 원장을 확인한 후 같은 내용으로 다시 제출하세요.');
    const next=await send('snapshot',{});
    localStorage.removeItem(record.key);
    next.pendingWrites=next.pendingWrites.filter(r=>r.opId!==record.opId);
    return {...next,recovered:true};
  }
  const key=root+await digest([action,payload]);
  async function submit(){
    verify();
    if(id!==uid)throw new Error('계정을 확인하세요.');
    let record;
    try{
      record=JSON.parse(localStorage.getItem(key));
      if(!record){
        record={action,opId:api.id(),expectedRevision:revision,at:new Date().toISOString()};
        localStorage.setItem(key,JSON.stringify(record));
      }else{
        const {receipt}=await send('receipt',{accountId:id,opId:record.opId});
        if(receipt)return inventoryRequest('checkReceipt',{opId:record.opId});
      }
    }catch(error){
      if(error instanceof DOMException || error instanceof SyntaxError || !record)
        throw new Error('저장 확인용 브라우저 기록을 사용할 수 없습니다. 저장소 설정을 확인하세요.');
      throw error;
    }
    return send(action,{...payload,accountId:id,opId:record.opId,expectedRevision:record.expectedRevision},key);
  }
  return globalThis.navigator?.locks? navigator.locks.request(key,submit):submit();
}
