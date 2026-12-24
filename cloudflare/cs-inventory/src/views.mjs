import {check,clean} from './ledger.mjs';
import {initialCatalog,replacementText} from './catalog.mjs';
import {hpItemId,inspectionChoices,inspectionOwner} from './inspection-parts.mjs';

const preview=25;
const pageSize=100;
const status="json_extract(body,'$.status')";
const owner="json_extract(body,'$.ownerId')";
const location="json_extract(body,'$.locationId')";
const due="julianday(json_extract(body,'$.dueAt'))";
const active=status+" IN ('RETURN_PENDING','RECEIVED','REPAIRING')";
const waiting=status+" IN ('PENDING','REVIEW')";
const cs="json_extract(body,'$.source')='cs'";
const available=status+"='AVAILABLE'";
const prepare=(db,sql,args=[])=>args.length?db.prepare(sql).bind(...args):db.prepare(sql);
const parse=rows=>rows.map(r=>JSON.parse(r.body));
const visibleEvent=({pendingCorrection,...rest})=>({...rest,syncPending:!!pendingCorrection});
const visibleReturn=({previous,...rest})=>rest;
const visible=(kind,r)=>kind==='events'?visibleEvent(r):kind==='returns'?visibleReturn(r):r;

// Recheck the access level in the very same D1 batch as the rows. A role
// change between the directory read and this query must not expand access.
async function readBatch(db,me,queries,expected){
  const [head,role,...results]=await db.batch([
    db.prepare('SELECT revision FROM inventory_head'),
    db.prepare('SELECT body FROM inventory_roles WHERE id=?').bind(me.id),
    ...queries
  ]);
  const current=role.results.length?JSON.parse(role.results[0].body).role:'staff';
  check(me.role==='admin'||me.role===current,'권한이 변경되었습니다. 새로고침하세요.');
  const revision=head.results[0].revision;
  check(expected===undefined||expected===revision,'조회 중 재고가 변경되었습니다. 새로고침하세요.');
  return {revision,parts:results.map(r=>r.results)};
}

export async function readView(db,me,people,{form=false,recordId='',focusId='',manualId='',syncId='',inspectionEngineer=null}={}){
  // The signed picker has a narrower base view even for managers. The only
  // extra rows are for the engineer verified against this specific request.
  const inspection=form&&inspectionEngineer!==null;
  const assigned=inspection&&inspectionOwner(people,inspectionEngineer);
  const manage=!inspection&&['admin','manager'].includes(me.role);
  const team=manage||(!form&&me.role==='lead');
  const queries=[], keys=[];
  const add=(name,sql,args=[])=>{keys.push(name);queries.push(prepare(db,sql,args));};
  const scoped=(name,sql,field,tail='',condition='',args=[])=>{
    const clauses=[condition,team?'':field+'=?'].filter(Boolean);
    add(name,sql+(clauses.length?' WHERE '+clauses.join(' AND '):'')+' '+tail,team?args:[...args,me.id]);
  };
  for(const table of ['items','variants'])add(table,'SELECT body FROM inventory_'+table+' ORDER BY seq');
  const bal='SELECT body FROM inventory_balances';
  if(team)add('balances',bal);
  else add('balances',bal+' WHERE '+location+(form?'=?':" IN (?,'office')"),[me.id]);
  const units="SELECT json_extract(body,'$.sn') sn,json_extract(body,'$.variantId') variantId,"+location+" locationId,'AVAILABLE' status FROM inventory_serials";
  if(assigned&&assigned.id!==me.id){
    add('assigned',bal+' WHERE '+location+'=?',[assigned.id]);
    add('assignedHp',units+' WHERE '+location+'=? AND '+available+
      " AND json_extract(body,'$.variantId') IN (SELECT id FROM inventory_variants WHERE json_extract(body,'$.itemId')=?)",
      [assigned.id,hpItemId]);
  }
  scoped('units',units,location,'',available);
  if(form){
    if(recordId)scoped('events','SELECT body FROM inventory_events',owner,'',
      cs+" AND json_extract(body,'$.recordId')=?",[clean(recordId,160)]);
  }else{
    for(const table of ['policies','settings','alerts','stocktakes','transfers',...(team?['orders']:[]),...(manage?['batches','audit']:[])]){
      let where='',args=[];
      if(!team&&table==='transfers'){
        where=" WHERE ? IN (json_extract(body,'$.from'),json_extract(body,'$.to'))";args=[me.id];
      }else if(!manage&&table==='stocktakes'){
        where=" WHERE ? IN (json_extract(body,'$.actorId'),"+location+")";args=[me.id];
      }else if(!manage&&table==='alerts'){
        where=" WHERE EXISTS (SELECT 1 FROM json_each(body,'$.recipientIds') WHERE value=?)";args=[me.id];
      }
      add(table,'SELECT body FROM inventory_'+table+where+(table==='audit'?' ORDER BY seq DESC LIMIT 250':' ORDER BY seq'),args);
    }
    for(const table of ['movements','events','returns','serials']){
      scoped(table,'SELECT seq,body FROM inventory_'+table,['events','returns'].includes(table)?owner:location,
        'ORDER BY seq DESC LIMIT '+(preview+1));
    }
    scoped('owners','SELECT '+owner+' ownerId,count(*) n FROM inventory_returns',owner,'GROUP BY 1',active);
    scoped('pending','SELECT body FROM inventory_events',owner,'ORDER BY seq DESC LIMIT 5',waiting);
    scoped('counts',`SELECT count(*) FILTER(WHERE ${waiting}) waiting,
      count(*) FILTER(WHERE ${cs} AND ${status}='APPLIED') applied,
      count(*) FILTER(WHERE ${cs} AND ${status}='PENDING' AND json_extract(body,'$.appliedCount')>0) partial,
      count(*) FILTER(WHERE ${cs} AND ${status}='REVIEW') review,
      count(*) FILTER(WHERE json_extract(body,'$.pendingCorrection') IS NOT NULL) syncing FROM inventory_events`,owner);
    if(focusId||manualId)scoped('focus','SELECT body FROM inventory_events',owner,'',
      focusId?'id=?':"json_extract(body,'$.source')='manual' AND json_extract(body,'$.recordId')=?",[focusId||manualId]);
  }
  const {revision,parts}=await readBatch(db,me,queries);
  const rows=Object.fromEntries(keys.map((key,i)=>[key,parts[i]]));
  const result={me,revision,people:form&&!manage?[me]:people,items:parse(rows.items),variants:parse(rows.variants),balances:parse(rows.balances)};
  if(revision===0)Object.assign(result,initialCatalog());
  const deferred=result.variants.filter(v=>v.openingDeferred);
  if(deferred.length){
    const hidden=new Set(deferred.map(v=>v.itemId));
    result.variants=result.variants.filter(v=>!v.openingDeferred);
    for(const v of result.variants)hidden.delete(v.itemId);
    if(manage&&!form)result.deferredVariants=deferred.map(v=>({
      id:v.id,sku:v.sku,name:replacementText(result.items.find(i=>i.id===v.itemId),v).full
    }));
    result.items=result.items.filter(i=>!hidden.has(i.id));
  }
  if(assigned){
    const same=assigned.id===me.id;
    const stock=same?null:inspectionChoices({...result,balances:parse(rows.assigned),serials:rows.assignedHp},assigned.id);
    result.assignedStock={engineer:inspectionEngineer,same,
      parts:stock?[...stock.parts.values()].map(({name,qty})=>({name,qty})):[],
      serials:stock?stock.serials.map(({name,sn,detail,variant})=>({name,sn,detail,version:variant.version||''})):[]};
  }
  if(form)return {...result,serials:rows.units,events:parse(rows.events||[]).map(visibleEvent)};
  Object.assign(result,{serverReports:true,units:rows.units,windows:{},summary:{...rows.counts[0],owners:rows.owners,
    pending:parse(rows.pending).map(visibleEvent)}});
  for(const table of ['settings','policies','transfers','alerts','stocktakes','orders','audit','batches']){
    if(table==='batches'&&!manage)continue;
    result[table]=parse(rows[table]||[]);
  }
  result.audit.reverse();
  if(!manage)for(const table of ['policies','alerts'])result[table]=result[table].map(({recipientIds,...rest})=>rest);
  for(const table of ['movements','events','returns','serials']){
    const window=rows[table].slice(0,preview);
    if(rows[table].length>preview)result.windows[table]=window.at(-1).seq;
    result[table]=parse(window.reverse()).map(r=>visible(table,r));
  }
  if(rows.focus?.length){
    const event=JSON.parse(rows.focus[0].body);
    result.focusEvent=visibleEvent(event);
    if(manage&&syncId===event.id)result.sync=event.pendingCorrection;
  }
  return result;
}

const kinds=['events','returns','serials','movements'];
export async function collection(db,me,p,now){
  const {kind,offset=0}=p;
  check(kinds.includes(kind)&&Number.isSafeInteger(offset)&&offset>=0,'목록과 조회 위치를 확인하세요.');
  const ledger=kind==='movements', state=ledger?"json_extract(body,'$.type')":status;
  const clauses=[],args=[],field=kind==='serials'||ledger?location:owner;
  if(!['admin','manager','lead'].includes(me.role)){clauses.push(field+'=?');args.push(me.id);}
  if(p.ownerId){clauses.push(field+'=?');args.push(clean(p.ownerId,160));}
  const search=clean(p.search,200).toLowerCase(),filter=clean(p.filter,60);
  if(kind==='serials' && p.lookup && search){
    clauses.push("instr(lower(json_extract(body,'$.sn')),?)>0");
    const sql="SELECT DISTINCT json_extract(body,'$.variantId') variantId FROM inventory_serials WHERE "+clauses.join(' AND ');
    const {parts:[matches]}=await readBatch(db,me,[prepare(db,sql,[...args,search])],p.expectedRevision);
    return {variants:matches.map(r=>r.variantId)};
  }
  if(kind==='serials' && p.replacedBy){
    clauses.push("json_extract(body,'$.replacedBy')=?");args.push(clean(p.replacedBy,96));
  }
  if(search){
    const fields=ledger?['sn','documentId','recordId','delta','at','businessDate','reason']:
      kind==='returns'?['hospitalName','recordId','requestId','sn','outVersion','qty','dueAt']:
      kind==='events'?['recordId','error','lines','updatedAt','businessDate']:['sn','replacedBy'];
    const values=fields.map(k=>"coalesce(json_extract(body,'$."+k+"'),'')").join("||' '||");
    const matches=['instr(lower('+values+'),?)>0'];args.push(search);
    for(const [list,column] of [[p.variants,'variantId'],[p.people,'person'],[p.statuses,'status']]){
      if(!Array.isArray(list)||!list.length)continue;
      check(list.length<=5000,'검색 범위를 줄여 주세요.');
      const set='(SELECT value FROM json_each(?))';
      matches.push(column==='person'?field+' IN '+set:column==='status'?state+' IN '+set:
        kind==='events'?"EXISTS (SELECT 1 FROM json_each(body,'$.lines') l WHERE json_extract(l.value,'$.variantId') IN "+set+')':
        "json_extract(body,'$.variantId') IN "+set);
      args.push(JSON.stringify(list));
      if(ledger&&column==='person'){
        matches.push("json_extract(body,'$.actorId') IN "+set);args.push(JSON.stringify(list));
      }
    }
    clauses.push('('+matches.join(' OR ')+')');
  }
  const source=' FROM inventory_'+kind+' WHERE '+(clauses.join(' AND ')||'1');
  const overdue=status+" IN ('RETURN_PENDING','REPAIRING') AND "+due+'<=julianday(?)';
  const isReturn=kind==='returns';
  // Keep the overdue boundary stable across pages, including CSV export.
  if(isReturn&&p.asOf){
    check(Number.isFinite(Date.parse(p.asOf)),'조회 시각을 확인하세요.');
    now=new Date(p.asOf).toISOString();
  }
  const stats='SELECT '+state+' state,count(*) n'+(isReturn?',sum(CASE WHEN '+overdue+' THEN 1 ELSE 0 END) late':'')+source+' GROUP BY 1';
  const subset=isReturn&&filter==='open'?active:isReturn&&filter==='closed'?'NOT ('+active+')':
    isReturn&&filter==='overdue'?overdue:filter?state+'=?':'1';
  const order=isReturn?'CASE WHEN '+overdue+' THEN 0 WHEN '+active+' THEN 1 ELSE 2 END, CASE WHEN '+overdue+' THEN '+due+' END, ':'';
  const query='SELECT body'+source+' AND '+subset+' ORDER BY '+order+'seq DESC LIMIT '+pageSize+' OFFSET ?';
  const params=filter&&!(isReturn&&['open','closed'].includes(filter))?[isReturn&&filter==='overdue'?now:filter]:[];
  const {parts:[counts,rows],revision}=await readBatch(db,me,[
    prepare(db,stats,[...(isReturn?[now]:[]),...args]),
    prepare(db,query,[...args,...params,...(isReturn?[now,now]:[]),offset])
  ],p.expectedRevision);
  const groups=Object.assign(Object.create(null),{open:0,closed:0,overdue:0});
  let total=0;
  for(const {state,n,late} of counts){
    groups[state]=n;total+=n;
    if(isReturn){groups[['RECEIVED','RETURN_PENDING','REPAIRING'].includes(state)?'open':'closed']+=n;groups.overdue+=late;}
  }
  return {kind,offset,asOf:now,asOfRevision:revision,counts:groups,total:filter?groups[filter]||0:total,
    rows:parse(rows).map(r=>visible(kind,r))};
}
