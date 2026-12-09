const byId=id=>document.getElementById(id);
const status=byId('status'),download=byId('download'),canvas=byId('page');
const previous=byId('previous'),next=byId('next'),viewer=byId('viewer');
const token=window.BazAuth.token();
const params=new URLSearchParams(location.search);
const requestId=params.get('request'),recordId=params.get('record');
const valid=id=>/^[A-Za-z0-9_-]{8,90}$/.test(id||'');
let loading,pdf,pageNumber=0,fileUrl;

function requireLogin(){
  status.textContent='YuYoung에 로그인한 뒤 접수에서 다시 열어 주세요.';
  byId('login').hidden=false;
}

async function render(number){
  previous.disabled=next.disabled=true;
  let page;
  try{
    if(window.BazAuth.token()!==token)throw Error('Session changed');
    page=await pdf.getPage(number);
    const size=page.getViewport({scale:1});
    const width=Math.min(920,viewer.clientWidth-16);
    const viewport=page.getViewport({scale:Math.max(1,width*Math.min(window.devicePixelRatio||1,2)/size.width)});
    canvas.width=Math.ceil(viewport.width);
    canvas.height=Math.ceil(viewport.height);
    canvas.style.width=Math.min(width,size.width*1.5)+'px';
    await page.render({canvas,viewport}).promise;
    if(window.BazAuth.token()!==token)throw Error('Session changed');
    pageNumber=number;
    canvas.setAttribute('aria-label',`점검 내역서 ${number}페이지`);
    canvas.hidden=false;
    byId('page-count').textContent=`${number} / ${pdf.numPages}`;
    byId('pages').hidden=pdf.numPages===1;
    status.textContent='점검 내역서';
    window.scrollTo(0,0);
  }catch(error){
    canvas.hidden=true;
    if(window.BazAuth.token()!==token){download.hidden=true;requireLogin();}
    else status.textContent='이 페이지를 표시하지 못했습니다. 다시 시도하거나 PDF를 내려받아 주세요.';
  }finally{
    page?.cleanup();
    previous.disabled=pageNumber<=1;
    next.disabled=pageNumber>=pdf.numPages;
  }
}

previous.onclick=()=>render(pageNumber-1);
next.onclick=()=>render(pageNumber+1);

async function openReport(){
  if(!token){requireLogin();return;}
  if(!valid(requestId)||!valid(recordId)){status.textContent='접수에서 AS보고서를 다시 열어 주세요.';return;}
  try{
    const res=await fetch('https://yuyoung-production.coaptation.workers.dev',{
      method:'POST',cache:'no-store',headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify({action:'work_inspection_private_pdf',token,requestId,recordId})
    });
    if(!res.ok)throw Object.assign(Error(),{status:res.status});
    if(!/^application\/pdf(?:;|$)/i.test(res.headers.get('content-type')||''))throw Error();
    const file=await res.blob();
    if(window.BazAuth.token()!==token){requireLogin();return;}
    if(!file.size)throw Error();
    fileUrl=URL.createObjectURL(file);
    download.href=fileUrl;download.download='점검 내역서.pdf';download.hidden=false;
    status.textContent='점검 내역서 첫 페이지를 표시하고 있습니다.';
    const renderer=new URL('./vendor/pdfjs-6.5.438/',import.meta.url);
    const pdfjs=await import(new URL('pdf.min.mjs',renderer));
    pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdf.worker.min.mjs',renderer).href;
    loading=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer()),useWasm:false,enableXfa:false});
    pdf=await loading.promise;
    await render(1);
  }catch(error){
    if(error.status===401){requireLogin();}
    else if(error.status===403||error.status===404)status.textContent='이 접수에서 열 수 있는 PDF를 찾지 못했습니다.';
    else status.textContent=fileUrl?'미리보기를 표시하지 못했습니다. PDF를 내려받아 주세요.':'저장된 PDF를 불러오지 못했습니다. 다시 열어 주세요.';
  }
}

window.addEventListener('pagehide',event=>{
  if(event.persisted)return;
  if(fileUrl)URL.revokeObjectURL(fileUrl);
  loading?.destroy().catch(()=>{});
});
window.addEventListener('pageshow',event=>{
  if(event.persisted&&window.BazAuth.token()!==token){canvas.hidden=true;download.hidden=true;location.reload();}
});
openReport();
