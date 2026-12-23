import { initialCatalog } from './catalog.mjs';
import { check } from './ledger.mjs';

const tables = ["items","variants","balances","serials","movements","transfers","returns","events","audit","roles","policies","alerts","orders","stocktakes","settings","notifications"];
tables.push('batches');
const append = new Set(['movements','audit','batches']);
const filters = {
  movements:'ORDER BY seq DESC LIMIT 1000',
  audit:'ORDER BY seq DESC LIMIT 250',
  batches:'ORDER BY seq DESC',
  notifications:"WHERE json_extract(body,'$.deliveredAt') IS NULL ORDER BY seq"
};

// Ordinary receipts and new CS work only depend on these slices. Other writes
// (including corrections, handovers and counts) still read the full working set.
// commit compares only what this transaction loaded and never deletes unseen rows.
function mutationScope(action,p,now) {
  if(!['receive','cs.event','tick','ack'].includes(action))return {};
  const cs=action==='cs.event', jobs=action==='tick'||action==='ack';
  const sns=(Array.isArray(p.lines)?p.lines:[]).flatMap(l=>[l?.sn,l?.outSn]).filter(Boolean)
    .map(x=>String(x).normalize('NFKC').trim().toUpperCase());
  const pending="json_extract(body,'$.status') IN ('PENDING','REVIEW')";
  const target="(json_extract(body,'$.source')='cs' AND json_extract(body,'$.recordId')=?)";
  return {
    transfers:null,stocktakes:null,
    orders:["WHERE json_extract(body,'$.status') IN ('APPROVED','PARTIAL')"],
    serials:jobs?null:["WHERE json_extract(body,'$.status')='AVAILABLE'"+
      (sns.length?" OR json_extract(body,'$.sn') IN (SELECT value FROM json_each(?))":''),...(sns.length?[JSON.stringify(sns)]:[])],
    returns:["WHERE json_extract(body,'$.status') IN ('RETURN_PENDING','REPAIRING') AND julianday(json_extract(body,'$.dueAt'))<=julianday(?)",now],
    events:["WHERE "+pending+(cs?' OR '+target:jobs?" OR json_extract(body,'$.pendingCorrection') IS NOT NULL":''),
      ...(cs?[String(p.recordId||'').normalize('NFKC').trim()]:[])]
  };
}

export async function load(db, operation, mutation) {
  const scope=mutation?mutationScope(mutation.action,mutation.p,mutation.now):{};
  if(mutation){
    scope.audit=null;
    if(!mutation.action.startsWith('stocktake.'))scope.movements=null;
    if(['opening.sheet','opening.owners'].includes(mutation.action))scope.movements=['LIMIT 1'];
    if(!['opening.sheet','opening.owners','opening.batch','return.import'].includes(mutation.action))scope.batches=null;
    if(mutation.action==='receive'&&mutation.p.type==='OPENING')
      scope.batches=['WHERE id=?','opening.sheet'];
  }
  const selected=tables.filter(t=>scope[t]!==null);
  const statements = [
    db.prepare('SELECT revision FROM inventory_head'),
    db.prepare('SELECT fingerprint FROM inventory_receipts WHERE operation=?').bind(operation),
    ...selected.map(t=>{
      const [clause,...args]=scope[t]||[filters[t]||'ORDER BY seq'];
      const sql=db.prepare('SELECT body FROM inventory_'+t+' '+clause);
      return args.length?sql.bind(...args):sql;
    })
  ];
  const [head,receipt,...parts] = await db.batch(statements);
  const revision = head.results[0].revision, state = {}, before = {};
  for (const t of tables) {
    const i=selected.indexOf(t);
    const rows = i<0?[]:parts[i].results;
    if (append.has(t)) rows.reverse();
    state[t] = rows.map(r => JSON.parse(r.body));
    before[t] = new Map(state[t].map((r,i)=>[r.id,rows[i].body]));
  }
  if (revision === 0) Object.assign(state,initialCatalog());
  return {revision,state,before,fingerprint:receipt.results[0]?.fingerprint};
}

function groups(rows) {
  const result = [];
  let bytes = 0, batch = [];
  for (const row of rows) {
    check(row.length < 320000,'기록이 너무 큽니다. 수량을 나누어 등록하세요.');
    if (bytes + row.length > 100000 && batch.length) {result.push(batch);batch=[];bytes=0;}
    batch.push(row); bytes += row.length;
  }
  if (batch.length) result.push(batch);
  return result;
}

export async function commit(db,view,operation,fingerprint,now) {
  const {state,before,revision} = view;
  // D1 batch is atomic. A stale snapshot aborts at the first statement.
  const out = [db.prepare('UPDATE inventory_head SET revision=? WHERE singleton=1').bind(revision+1)];
  if (operation) out.push(db.prepare('INSERT INTO inventory_receipts VALUES(?,?,?,?)').bind(operation,fingerprint,revision+1,now));
  for (const t of tables) {
    const changed = [], seen = new Set();
    for (const row of state[t]) {
      const body = JSON.stringify(row);
      check(typeof row.id === 'string' && row.id && !seen.has(row.id),'잘못된 행 식별자입니다.');
      seen.add(row.id);
      if (before[t].get(row.id) !== body) changed.push(body);
    }
    const removed = [...before[t].keys()].filter(k=>!seen.has(k));
    if (removed.length) {
      check(!append.has(t),'원장 변경은 허용되지 않습니다.');
      out.push(db.prepare('DELETE FROM inventory_'+t+' WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(removed)));
    }
    for (const group of groups(changed)) {
      const merge = append.has(t) ? '' : ' ON CONFLICT(id) DO UPDATE SET body=excluded.body';
      out.push(db.prepare('INSERT INTO inventory_'+t+"(id,body) SELECT json_extract(value,'$.id'),value FROM json_each(?) WHERE true"+merge).bind('['+group.join(',')+']'));
    }
  }
  if (!operation && out.length === 1) return false;
  await db.batch(out);
  return true;
}

export async function ledgerPage(db, options, locationId) {
  const cursor=Number(options.before || Number.MAX_SAFE_INTEGER);
  check(Number.isSafeInteger(cursor) && cursor>0,'조회 기준이 잘못되었습니다.');
  const sn = String(options.sn || '').normalize('NFKC').trim().toUpperCase();
  const args = [cursor];
  let sql = 'SELECT seq,body FROM inventory_movements WHERE seq < ?';
  if(locationId){sql+=" AND json_extract(body,'$.locationId')=?";args.push(locationId);}
  if(options.variantId){sql+=" AND json_extract(body,'$.variantId')=?";args.push(String(options.variantId));}
  if (sn) {sql+=" AND json_extract(body,'$.sn')=?";args.push(sn);}
  const {results}=await db.prepare(sql+' ORDER BY seq DESC LIMIT 501').bind(...args).all();
  const rows=results.slice(0,500);
  return {movements:rows.map(r=>JSON.parse(r.body)),before:results.length>500?rows.at(-1).seq:null};
}

export async function usageReport(db,locationId,now){
  const day=new Date(Date.parse(now)+32400000).toISOString().slice(0,10);
  const where=locationId?" WHERE json_extract(body,'$.locationId')=?":"";
  const args=locationId?[locationId]:[];
  const date="COALESCE(NULLIF(json_extract(body,'$.businessDate'),''),date(json_extract(body,'$.at'),'+9 hours'))";
  // Group by the indexed location and variant first. Team history then needs
  // only the minimum of those first days, without decoding every ledger body.
  const earliest=`SELECT json_extract(body,'$.variantId') AS variantId,min(${date}) AS firstDay
    FROM inventory_movements${where}`;
  const first=db.prepare(locationId ? earliest+' GROUP BY 1' :
    `SELECT variantId,min(firstDay) AS firstDay FROM (
      ${earliest} GROUP BY json_extract(body,'$.locationId'),1
    ) GROUP BY variantId`);
  // A personal report has one fixed location. Group in covering index order.
  const dimensions=locationId?'1,4,3':'1,2,3,4';
  const [history,usage,head]=await db.batch([
    locationId?first.bind(locationId):first,
    db.prepare(`SELECT json_extract(body,'$.variantId') AS variantId,json_extract(body,'$.locationId') AS locationId,
      json_extract(body,'$.type') AS type,${date} AS businessDate,sum(json_extract(body,'$.delta')) AS delta
      FROM inventory_movements${where} ${where?'AND':'WHERE'} json_extract(body,'$.type') IN ('USE','REVERSAL')
      AND ${date} BETWEEN date(?,'-6 months','start of month') AND ? GROUP BY ${dimensions}`).bind(...args,day,day),
    db.prepare('SELECT revision FROM inventory_head')
  ]);
  return {history:history.results,usage:usage.results,asOf:day,asOfRevision:head.results[0].revision};
}
