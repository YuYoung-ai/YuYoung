// Read-only reconciliation. Compare the entire journal, not the recent UI page.
export function reconcile(balances, posted, tracked) {
  const index = new Map();
  function collect(list,key) {
    for (const row of list) {
      const id=JSON.stringify([row.variantId,row.locationId]);
      const entry=index.get(id) || {locationId:row.locationId,variantId:row.variantId,balance:0,ledger:0,sns:0};
      entry[key]+=row.qty;
      index.set(id,entry);
    }
  }
  collect(balances,'balance'); collect(posted,'ledger'); collect(tracked,'sns');
  const serialVariants=new Set(tracked.map(x=>x.variantId));
  const failures=[...index.values()].filter(x=>x.balance!==x.ledger ||
    (serialVariants.has(x.variantId)&&x.balance!==x.sns));
  return {checked:index.size,errors:failures.length,examples:failures.slice(0,20)};
}

export async function integrityReport(db) {
  const [balances,posted,tracked]=await db.batch([
    db.prepare("SELECT json_extract(body,'$.variantId') variantId,json_extract(body,'$.locationId') locationId,json_extract(body,'$.qty') qty FROM inventory_balances"),
    db.prepare("SELECT json_extract(body,'$.variantId') variantId,json_extract(body,'$.locationId') locationId,sum(json_extract(body,'$.delta')) qty FROM inventory_movements WHERE json_extract(body,'$.delta')<>0 GROUP BY 1,2"),
    db.prepare(`SELECT json_extract(body,'$.variantId') variantId,json_extract(body,'$.locationId') locationId,count(*) qty
      FROM inventory_serials WHERE json_extract(body,'$.status')='AVAILABLE' GROUP BY 1,2
      UNION ALL SELECT v.id,'office',0 FROM inventory_variants v JOIN inventory_items i
        ON json_extract(v.body,'$.itemId')=i.id WHERE json_extract(i.body,'$.serial')=1`)
  ]);
  return reconcile(balances.results,posted.results,tracked.results);
}
