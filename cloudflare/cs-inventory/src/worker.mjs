import { execute } from './service.mjs';

const response = (body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const bytes = new TextEncoder();

async function authenticate(request,text,secret) {
  const at = request.headers.get('X-Inventory-Time') || '';
  const signature = request.headers.get('X-Inventory-Signature') || '';
  if (!/^\d{13}$/.test(at) || Math.abs(Date.now()-Number(at))>60000 ||
      !/^[a-f0-9]{64}$/.test(signature) || typeof secret!=='string' || secret.length<32) return false;
  const key = await crypto.subtle.importKey('raw',bytes.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  return crypto.subtle.verify('HMAC',key,Uint8Array.from(signature.match(/../g),pair=>parseInt(pair,16)),bytes.encode(at+'.'+text));
}

export default {
  async fetch(request,env) {
    if (request.method!=='POST' || new URL(request.url).pathname!=='/inventory/v1' || env.INVENTORY_ENABLED!=='true')
      return response({success:false},404);
    const refuse=()=>response({success:false},403);
    if (!request.body || !request.headers.has('X-Inventory-Signature')) return refuse();
    const reader=request.body.getReader(), decoder=new TextDecoder();
    let length=0, text='';
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      length+=value.length;
      if (length>512000) {await reader.cancel();return response({success:false},413);}
      text+=decoder.decode(value,{stream:true});
    }
    text+=decoder.decode();
    if (!await authenticate(request,text,env.INVENTORY_SHARED_KEY)) return refuse();
    try {
      const data=await execute(env.DB,JSON.parse(text));
      return response({success:true,data});
    } catch (error) {
      const msg=String(error?.message || '');
      if (msg.includes('INVENTORY_CONFLICT')) return response({success:false,error:'동시 변경이 발생했습니다. 다시 조회해 주세요.'},409);
      if (/[가-힣]/.test(msg) && !/D1_|SQLITE|\n/.test(msg)) return response({success:false,error:msg.slice(0,300)},400);
      return response({success:false,error:'재고 처리에 실패했습니다. 다시 시도해 주세요.'},503);
    }
  }
};
