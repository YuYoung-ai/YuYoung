const byId=id=>document.getElementById(id);
const status=byId('status'),download=byId('download'),viewer=byId('viewer');
const header=document.querySelector('header'),visual=window.visualViewport;
const previous=byId('previous'),next=byId('next');
const zoomOut=byId('zoom-out'),zoomIn=byId('zoom-in'),zoomFit=byId('zoom-fit');
const zoomLevels=[1,1.25,1.5,2,2.5];
const maxPagePixels=5500000,tileSide=896,tileBleed=2;
const token=window.BazAuth.token();
const transfer=new AbortController();
let expiryTimer;
const params=new URLSearchParams(location.search);
const requestId=params.get('request'),recordId=params.get('record');
const valid=id=>/^[A-Za-z0-9_-]{8,90}$/.test(id||'');
const pages=[];
let loading,pdf,fileUrl,activeTask,rendering=false,requested=false,frame=0,resizeTimer;
let pageNumber=1,zoomLevel=0,epoch=0,fitWidth=0,firstPaint=false,closed=false;

function requireLogin(){
  status.textContent='YuYoung에 로그인한 뒤 접수에서 다시 열어 주세요.';
  byId('login').hidden=false;
}

// Check the same session as auth.js, including while a rendered page is idle.
function sessionActive(){
  if(closed)return false;
  const expiry=Date.parse(window.BazAuth.expires?.()||'');
  if(!token||window.BazAuth.token()!==token||expiry<=Date.now()){
    clearSessionView();
    return false;
  }
  return true;
}

function watchSession(){
  clearTimeout(expiryTimer);
  if(!sessionActive())return;
  const remaining=Date.parse(window.BazAuth.expires?.()||'')-Date.now();
  if(Number.isFinite(remaining))expiryTimer=setTimeout(watchSession,Math.min(2147483647,Math.max(1,remaining)));
}

function updateControls(){
  previous.disabled=pageNumber<=1;
  next.disabled=pageNumber>=pages.length;
  zoomOut.disabled=zoomFit.disabled=zoomLevel===0;
  zoomIn.disabled=zoomLevel>=zoomLevels.length-1;
  zoomFit.textContent=`${zoomLevels[zoomLevel]*100}%`;
  const count=`${pageNumber} / ${pages.length}`;
  if(byId('page-count').textContent!==count)byId('page-count').textContent=count;
}

function viewBounds(){
  const rect=viewer.getBoundingClientRect();
  const left=visual?.offsetLeft||0,top=visual?.offsetTop||0;
  return {left:Math.max(left,rect.left),right:Math.min(left+(visual?.width||window.innerWidth),rect.right),
    top:Math.max(top,header.getBoundingClientRect().bottom),bottom:top+(visual?.height||window.innerHeight)};
}

function clip(rect,view){
  const left=Math.max(rect.left,view.left),right=Math.min(rect.right,view.right);
  const top=Math.max(rect.top,view.top),bottom=Math.min(rect.bottom,view.bottom);
  return right>left&&bottom>top?{left,right,top,bottom}:null;
}

function placePage(record){
  record.width=Math.round(fitWidth*zoomLevels[zoomLevel]);
  record.node.style.width=`${record.width}px`;
  record.node.style.height=`${Math.round(record.width*record.ratio)}px`;
}

function relayout(zoom=zoomLevel){
  const view=viewBounds(),record=pages[pageNumber-1];
  const before=record?.node.getBoundingClientRect(),visible=before&&clip(before,view);
  const x=visible?(visible.left+visible.right)/2:0,y=visible?(visible.top+visible.bottom)/2:0;
  const width=Math.max(1,viewer.clientWidth-16);
  if(zoom===zoomLevel&&width===fitWidth)return;
  zoomLevel=zoom;fitWidth=width;
  pages.forEach(placePage);
  if(visible){
    const after=record.node.getBoundingClientRect();
    viewer.scrollLeft+=after.left+(x-before.left)*after.width/before.width-x;
    window.scrollBy(0,after.top+(y-before.top)*after.height/before.height-y);
  }
  updateControls();
}

function releaseTile(tile){
  tile.canvas.width=tile.canvas.height=0;
  tile.node.remove();
}

function releaseLayer(layer){
  if(!layer)return;
  layer.tiles.forEach(releaseTile);
  layer.node.remove();
}

function clearPage(record){
  releaseLayer(record.front);releaseLayer(record.back);
  record.front=record.back=null;
  record.page?.cleanup();
}

function invalidate(){
  epoch++;
  activeTask?.cancel();
  queuePaint();
}

function queuePaint(){
  if(!pdf||closed)return;
  requested=true;
  if(!rendering&&!frame)frame=requestAnimationFrame(paint);
}

function useLayer(record,viewport){
  const width=Math.ceil(viewport.width),height=Math.ceil(viewport.height);
  if(record.front?.width===width&&record.front?.height===height)return record.front;
  if(record.front?.tiles.size){
    releaseLayer(record.back);record.back=record.front;
  }else releaseLayer(record.front);
  const node=document.createElement('div');
  node.className='pdf-layer';node.setAttribute('aria-hidden','true');
  record.node.appendChild(node);
  record.front={node,width,height,tiles:new Map()};
  return record.front;
}

function tilesInView(layer,rect,region){
  const {width,height}=layer;
  if(width*height<=maxPagePixels&&Math.max(width,height)<=4096)return [{x:0,y:0,width,height,key:'page'}];
  const x0=Math.floor((region.left-rect.left)*width/rect.width/tileSide)*tileSide;
  const y0=Math.floor((region.top-rect.top)*height/rect.height/tileSide)*tileSide;
  const xEnd=(region.right-rect.left)*width/rect.width,yEnd=(region.bottom-rect.top)*height/rect.height;
  const tiles=[];
  for(let y=y0;y<Math.min(yEnd,height);y+=tileSide){
    for(let x=x0;x<Math.min(xEnd,width);x+=tileSide){
      tiles.push({x,y,width:Math.min(tileSide,width-x),height:Math.min(tileSide,height-y),key:`${x}:${y}`});
    }
  }
  // Show the point under the user's focus before filling the surrounding area.
  const centerX=(x0+xEnd)/2,centerY=(y0+yEnd)/2;
  return tiles.sort((a,b)=>Math.hypot(a.x+a.width/2-centerX,a.y+a.height/2-centerY)-Math.hypot(b.x+b.width/2-centerX,b.y+b.height/2-centerY));
}

async function drawTile(record,layer,viewport,tile,revision){
  const bleed=tile.key==='page'?0:tileBleed;
  const canvas=document.createElement('canvas');
  canvas.width=tile.width+2*bleed;canvas.height=tile.height+2*bleed;
  let complete=false;
  try{
    activeTask=record.page.render({canvas,viewport,transform:[1,0,0,1,bleed-tile.x,bleed-tile.y]});
    await activeTask.promise;
    if(revision!==epoch||!sessionActive())return;
    const node=document.createElement('div');node.className='pdf-tile';
    const percent=(part,whole)=>`${part*100/whole}%`;
    Object.assign(node.style,{left:percent(tile.x,layer.width),top:percent(tile.y,layer.height),width:percent(tile.width,layer.width),height:percent(tile.height,layer.height)});
    Object.assign(canvas.style,{left:percent(-bleed,tile.width),top:percent(-bleed,tile.height),width:percent(canvas.width,tile.width),height:percent(canvas.height,tile.height)});
    node.appendChild(canvas);layer.node.appendChild(node);
    layer.tiles.set(tile.key,{canvas,node});complete=true;
    if(!firstPaint){firstPaint=true;status.textContent='점검 내역서';byId('zoom').hidden=false;byId('pages').hidden=pages.length===1;}
  }finally{
    activeTask=null;
    if(!complete)canvas.width=canvas.height=0;
  }
}

async function paint(){
  frame=0;
  if(rendering||closed)return;
  requested=false;rendering=true;
  const revision=epoch;
  try{
    if(!sessionActive())return;
    const view=viewBounds(),near={...view,top:view.top-180,bottom:view.bottom+180};
    const visible=[];
    for(const record of pages){
      const rect=record.node.getBoundingClientRect();
      if(!clip(rect,near)){if(record.front||record.back)clearPage(record);continue;}
      const seen=clip(rect,view);
      visible.push({record,area:seen?(seen.right-seen.left)*(seen.bottom-seen.top):0});
    }
    visible.sort((a,b)=>b.area-a.area);
    if(visible[0]?.area){pageNumber=visible[0].record.number;updateControls();}
    for(const {record} of visible){
      if(revision!==epoch||requested||closed)return;
      record.page??=await pdf.getPage(record.number);
      if(revision!==epoch||requested||closed)return;
      const size=record.page.getViewport({scale:1});
      const ratio=size.height/size.width;
      if(record.ratio!==ratio){record.ratio=ratio;placePage(record);}
      const rect=record.node.getBoundingClientRect(),region=clip(rect,view)||clip(rect,near);
      if(!region)continue;
      const density=Math.min(8,Math.max(2,window.devicePixelRatio||1)*Math.max(1,visual?.scale||1));
      const viewport=record.page.getViewport({scale:record.width*density/size.width});
      const layer=useLayer(record,viewport),tiles=tilesInView(layer,rect,region);
      // Keep only the current view plus a small margin while panning.
      const nearby=clip(rect,{left:view.left-160,right:view.right+160,top:near.top,bottom:near.bottom});
      if(nearby){
        const keep=new Set(tilesInView(layer,rect,nearby).map(tile=>tile.key));
        for(const [key,tile] of layer.tiles)if(!keep.has(key)){releaseTile(tile);layer.tiles.delete(key);}
      }
      for(const tile of tiles){
        if(revision!==epoch||requested||closed)return;
        if(!layer.tiles.has(tile.key))await drawTile(record,layer,viewport,tile,revision);
      }
      if(revision===epoch&&tiles.every(tile=>layer.tiles.has(tile.key))){releaseLayer(record.back);record.back=null;}
    }
    sessionActive();
  }catch(error){
    if(!closed&&revision===epoch&&error.name!=='RenderingCancelledException'){
      status.textContent='미리보기를 표시하지 못했습니다. PDF를 내려받아 주세요.';
    }
  }finally{
    rendering=false;if(requested)queuePaint();
  }
}

function goToPage(number){
  const node=pages[number-1]?.node;
  if(!node)return;
  window.scrollBy(0,node.getBoundingClientRect().top-header.getBoundingClientRect().bottom-8);
  queuePaint();
}

function changeZoom(level){
  if(level<0||level>=zoomLevels.length||level===zoomLevel)return;
  relayout(level);invalidate();
}

previous.onclick=()=>goToPage(pageNumber-1);
next.onclick=()=>goToPage(pageNumber+1);
zoomOut.onclick=()=>changeZoom(zoomLevel-1);
zoomIn.onclick=()=>changeZoom(zoomLevel+1);
zoomFit.onclick=()=>changeZoom(0);

function scheduleViewportRender(){
  clearTimeout(resizeTimer);
  resizeTimer=setTimeout(()=>{if(pdf&&!closed){relayout();invalidate();}},150);
}

window.addEventListener('scroll',queuePaint,{passive:true});
viewer.addEventListener('scroll',queuePaint,{passive:true});
window.addEventListener('resize',scheduleViewportRender);
visual?.addEventListener('resize',scheduleViewportRender);
visual?.addEventListener('scroll',queuePaint,{passive:true});

async function showDocument(){
  const first=await pdf.getPage(1),size=first.getViewport({scale:1});
  if(!sessionActive())return;
  const fragment=document.createDocumentFragment();
  for(let number=1;number<=pdf.numPages;number++){
    const node=document.createElement('section');node.className='pdf-page';
    node.setAttribute('role','img');node.setAttribute('aria-label',`점검 내역서 ${number}페이지`);
    pages.push({number,node,ratio:size.height/size.width,page:number===1?first:null});fragment.appendChild(node);
  }
  viewer.appendChild(fragment);relayout();queuePaint();
}

async function openReport(){
  watchSession();
  if(closed)return;
  if(!valid(requestId)||!valid(recordId)){status.textContent='접수에서 AS보고서를 다시 열어 주세요.';return;}
  try{
    const res=await fetch('https://yuyoung-production.coaptation.workers.dev',{
      method:'POST',cache:'no-store',signal:transfer.signal,headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify({action:'work_inspection_private_pdf',token,requestId,recordId})
    });
    if(!res.ok)throw Object.assign(Error(),{status:res.status});
    if(!/^application\/pdf(?:;|$)/i.test(res.headers.get('content-type')||''))throw Error();
    const file=await res.blob();
    if(!sessionActive())return;
    if(!file.size)throw Error();
    fileUrl=URL.createObjectURL(file);
    download.href=fileUrl;download.download='점검 내역서.pdf';download.hidden=false;
    status.textContent='점검 내역서 첫 페이지를 표시하고 있습니다.';
    const renderer=new URL('./vendor/pdfjs-6.5.438/',import.meta.url);
    const pdfjs=await import(new URL('pdf.min.mjs',renderer));
    if(!sessionActive())return;
    pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdf.worker.min.mjs',renderer).href;
    const data=new Uint8Array(await file.arrayBuffer());
    if(!sessionActive())return;
    loading=pdfjs.getDocument({data,useWasm:false,enableXfa:false});
    pdf=await loading.promise;
    if(!sessionActive())return;
    await showDocument();
  }catch(error){
    if(!sessionActive())return;
    if(error.status===401)clearSessionView();
    else if(error.status===403||error.status===404)status.textContent='이 접수에서 열 수 있는 PDF를 찾지 못했습니다.';
    else status.textContent=fileUrl?'미리보기를 표시하지 못했습니다. PDF를 내려받아 주세요.':'저장된 PDF를 불러오지 못했습니다. 다시 열어 주세요.';
  }
}

function dispose(){
  if(closed)return;
  closed=true;clearTimeout(expiryTimer);clearTimeout(resizeTimer);cancelAnimationFrame(frame);
  transfer.abort();
  activeTask?.cancel();
  if(fileUrl)URL.revokeObjectURL(fileUrl);
  download.removeAttribute('href');
  for(const record of pages)clearPage(record);
  pages.length=0;
  loading?.destroy().catch(()=>{});
}

function clearSessionView(){
  dispose();viewer.replaceChildren();download.hidden=true;byId('pages').hidden=byId('zoom').hidden=true;
  requireLogin();
}

window.addEventListener('pagehide',event=>{if(!event.persisted)dispose();});
window.addEventListener('pageshow',watchSession);
window.addEventListener('focus',watchSession);
window.addEventListener('baz-auth-logout',clearSessionView);
window.addEventListener('baz-auth-login',watchSession);
document.addEventListener('visibilitychange',watchSession);
openReport();
