import { inventoryEnabled, inventoryRequest } from './baz-inventory-api.mjs';
import { startInventory } from './cs-inventory.mjs';

function authorize() {
  if (window.BazAuth) return;
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='auth.js?v=443';
    script.onload=resolve;
    script.onerror=()=>reject(new Error('BAZ 인증 모듈을 불러오지 못했습니다.'));
    document.head.append(script);
  });
}
startInventory({enabled:inventoryEnabled,request:inventoryRequest,authorize});
