const space = 'inspection-publication-v1';
export const handoverArchiveRecordPrefix='000000ca-';
const idPattern = /^[A-Za-z0-9_-]{8,90}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const isId = value => typeof value === 'string' && idPattern.test(value);
const isHash = value => typeof value === 'string' && hashPattern.test(value);
const publicationResult = job => ({
  requestId: job.requestId, recordId: job.recordId, state: job.state, pdf: job.pdf, completedAt: job.completedAt,
  driveSavedAt: job.driveSavedAt, commentAttachedAt: job.commentAttachedAt,
  ...(job.sheet?.notice?{notice:job.sheet.notice}:{}),
});

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

// The adapters operate on one record or one reserved file. An adapter must
// return the existing receipt if its previous write succeeded without an ACK.
export function createInspectionPublication(kv, adapters, {now=Date.now,leaseMs=180000,gasWrite=false,rowOnly=false,independent=false}={}) {
  const keyFor = (requestId, operationId) => [space, requestId, operationId];
  const sequenceKey = [space, 'sheet-marker-sequence'];
  const cleanupPrefix = [space, 'sheet-marker-cleanup'];

  async function reserve(input) {
    const { requestId, operationId, actorId, actorName, inputHash, pdfHash, sheetInputHash, prepare } = input;
    if (!isId(requestId) || !isId(operationId) || typeof actorId !== 'string' || !actorId || !actorName ||
        (prepare ? !gasWrite || !isHash(sheetInputHash) : !isHash(inputHash) || !isHash(pdfHash))) {
      throw fail('INVALID_PUBLICATION', '접수, 발행 작업 및 PDF 정보를 확인하세요.');
    }
    const key = keyFor(requestId, operationId);
    for (let attempt = 0; attempt < 8; attempt++) {
      const [current, sequence] = await Promise.all([kv.get(key), gasWrite ? null : kv.get(sequenceKey)]);
      const { value } = current;
      if (value) {
        if(input.existingSheet && value.recordId!==input.existingSheet.source.recordId)
          throw fail('PUBLICATION_CHANGED','기존 시트 기록이 다른 발행과 연결돼 있습니다.');
        if (!gasWrite && value.actorId !== actorId) throw fail('PUBLICATION_OWNER', '발행을 시작한 계정으로 확인하세요.');
        if (value.parallel) {
          if (value.sheetInputHash !== sheetInputHash || value.deviceSlot !== input.deviceSlot)
            throw fail('PUBLICATION_CHANGED', '같은 발행 작업의 시트 입력은 변경할 수 없습니다.');
          if (!prepare && !value.pdfHash) {
            if ((await kv.atomic().check(current).set(key,{...value,inputHash,pdfHash}).commit()).ok) return kv.get(key);
            continue;
          }
        }
        if (prepare) return current;
        if (value.inputHash !== inputHash || value.pdfHash !== pdfHash) {
          throw fail('PUBLICATION_CHANGED', '같은 발행 작업의 시트 입력과 PDF는 변경할 수 없습니다.');
        }
        return current;
      }
      const sheetMarkerId = (sequence?.value ?? 1000000000) + 1;
      if (!Number.isInteger(sheetMarkerId) || sheetMarkerId > 2147483647) throw fail('SHEET_MARKER_LIMIT', '시트 저장 번호를 확인하세요.');
      const created = {
        requestId, operationId, actorId, actorName, inputHash, pdfHash, recordId: crypto.randomUUID(), ...(gasWrite?{}:{sheetMarkerId}),
        state: 'pending', createdAt: new Date(now()).toISOString(),
        ...(input.existingSheet?{recordId:input.existingSheet.source.recordId,sheet:input.existingSheet,sourceLinked:true}:{}),
        ...(prepare?{parallel:true,sheetInputHash,deviceSlot:input.deviceSlot,...(rowOnly?{rowOnly:true}:{})}:{}),
      };
      if(prepare&&rowOnly&&independent&&!created.sheet)
        created.sheetRecordId=handoverArchiveRecordPrefix+crypto.randomUUID().slice(9);
      const tx=kv.atomic().check(current).set(key,created);
      if(prepare&&!created.sheet){
        const sheetKey=['inspection-publication-sheet',requestId,operationId];
        const dueKey=['inspection-publication-sheet-due',now()+(created.sheetRecordId?0:25000),requestId,operationId];
        tx.set(sheetKey,{fields:input.sheetFields,dueKey}).set(dueKey,true);
        if(created.sheetRecordId)tx.set(['inspection-sheet-only',created.sheetRecordId],true);
      }
      if(sequence)tx.check(sequence).set(sequenceKey,sheetMarkerId);
      if ((await tx.commit()).ok) {
        return kv.get(key);
      }
    }
    throw fail('PUBLICATION_BUSY', '발행 작업 등록 결과를 다시 확인해 주세요.');
  }

  async function runParallelSheet(job) {
    if (!job.parallel || job.sheet) return;
    const key=['inspection-publication-sheet',job.requestId,job.operationId];
    const writerKey=['inspection-publication-sheet-writer'];
    const [entry,writer]=await Promise.all([kv.get(key),kv.get(writerKey)]),work=entry.value;
    if(!work||work.receipt||work.terminal||work.leaseUntil>now()||writer.value?.leaseUntil>now())return;
    const lease=crypto.randomUUID();
    const leaseUntil=now()+(job.rowOnly?35000:110000);
    if(!(await kv.atomic().check(entry,writer).set(writerKey,{lease,leaseUntil})
      .set(key,{...work,lease,leaseUntil,attempted:true}).commit()).ok)return;
    let receipt, error;
    const ids={recordId:job.sheetRecordId||job.recordId,requestId:job.requestId,createdAt:job.createdAt,actorName:job.actorName,rowOnly:job.rowOnly};
    try{
      if(work.attempted&&!job.rowOnly)receipt=await adapters.recoverSheetRecord?.(ids,work.fields);
      if(!receipt){
        try{receipt=await adapters.ensureSheetRecord(ids,work.fields);}
        catch(e){if(!job.rowOnly)receipt=await adapters.recoverSheetRecord?.(ids,work.fields);if(!receipt)throw e;}
      }
      if(receipt?.recordId!==ids.recordId || !receipt.sourceVersion)
        throw fail('SHEET_RECEIPT_MISMATCH','같은 발행의 시트 저장 결과를 확인하지 못했습니다.');
    }catch(e){error=typeof e.code==='string'?e.code:'SHEET_WRITE_PENDING';}
    const [latest,currentWriter]=await Promise.all([kv.get(key),kv.get(writerKey)]);
    if(latest.value?.lease!==lease||currentWriter.value?.lease!==lease)return;
    let tx=kv.atomic().check(latest,currentWriter).delete(writerKey).delete(work.dueKey);
    let notify=false;
    if(receipt && !error){
      const result={recordedAt:receipt.recordedAt||new Date(now()).toISOString(),notice:receipt.notice};
      tx.set(key,{receipt:result});
      if(job.sheetRecordId&&adapters.sheetNotice)({tx,notify}=await adapters.sheetNotice(tx,job,work.fields,true));
    }else if(job.rowOnly&&['SHEET_WRITE_CONFLICT','SHEET_COLUMNS_CHANGED','INVALID_PUBLICATION','SHEET_MODE_UNAVAILABLE'].includes(error)){
      tx.set(key,{terminal:true,lastError:error,fields:work.fields,attempts:work.attempts});
      if(job.sheetRecordId&&adapters.sheetNotice)({tx,notify}=await adapters.sheetNotice(tx,job,work.fields,false));
    }else{
      const attempts=(work.attempts||0)+1;
      const dueKey=['inspection-publication-sheet-due',now()+Math.min(300000,5000*attempts),job.requestId,job.operationId];
      tx.set(key,{fields:work.fields,dueKey,attempts,attempted:true,lastError:error}).set(dueKey,true);
    }
    return (await tx.commit()).ok&&notify;
  }

  async function run(input) {
    const entry = await reserve(input);
    const key = entry.key;
    let job = entry.value;
    if (job.state === 'complete') return publicationResult(job);
    if (job.leaseUntil > now()) throw fail('PUBLICATION_BUSY', '같은 PDF 발행이 진행 중입니다.');

    const lease = crypto.randomUUID();
    job = { ...job, lease, leaseUntil: now() + leaseMs };
    if (!(await kv.atomic().check(entry).set(key, job).commit()).ok) {
      throw fail('PUBLICATION_BUSY', '같은 PDF 발행이 진행 중입니다.');
    }

    // The short D1 transactions never hold a database lock while awaiting
    // Google. Renew the claim and save a receipt after each confirmed step.
    async function checkpoint(update, cleanup) {
      const current = await kv.get(key);
      if (current.value?.lease !== lease) throw fail('PUBLICATION_BUSY', '발행 처리 상태를 다시 확인해 주세요.');
      const next = { ...current.value, ...update, leaseUntil: now() + leaseMs };
      let write=kv.atomic().check(current);
      if (gasWrite && (input.acceptOnly || adapters.background) && update.pdf && !job.queueKey) {
        next.queueKey = ['inspection-publication-due',now(),job.requestId,job.operationId];
        next.submission = {fields:input.sheetFields,slot:input.deviceSlot};
        write.set(next.queueKey,true);
      }
      if (update.state === 'complete') {
        if(job.queueKey)write.delete(job.queueKey);
        delete next.queueKey;
        delete next.submission;
        delete next.lastError;
      }
      if(cleanup)write=write.set([...cleanupPrefix,now()+15*60_000,job.sheetMarkerId],{sheetMarkerId:job.sheetMarkerId,recordId:job.recordId});
      if (!(await write.set(key,next).commit()).ok) {
        throw fail('PUBLICATION_BUSY', '발행 처리 상태를 다시 확인해 주세요.');
      }
      job = next;
    }
    async function saveSource(){
      if (!job.sheet) {
        const ids={recordId:job.recordId,requestId:job.requestId,sheetMarkerId:job.sheetMarkerId,
          createdAt:job.createdAt,actorName:job.actorName,inputHash:job.inputHash};
        let sheet;
        if(gasWrite){
          if(job.sheetAttempted)sheet=await adapters.recoverSheetRecord?.(ids,input.sheetFields);
          if(!sheet&&!job.sheetAttempted)await checkpoint({sheetAttempted:true});
        }
        if(!sheet){
          try{sheet=await adapters.ensureSheetRecord(ids,input.sheetFields);}
          catch(error){
            if(!gasWrite)throw error;
            sheet=await adapters.recoverSheetRecord?.(ids,input.sheetFields);
            if(!sheet)throw error;
          }
        }
        if (sheet?.recordId !== job.recordId || !sheet.sourceVersion) {
          throw fail('SHEET_RECEIPT_MISMATCH', '같은 기록의 시트 저장을 확인하지 못했습니다.');
        }
        await checkpoint({ state: 'sheet_saved', sheet: { sourceVersion: sheet.sourceVersion,...(sheet.notice?{notice:sheet.notice}:{}),
          ...(sheet.source?{source:sheet.source}:{}),...(sheet.recordedAt?{recordedAt:sheet.recordedAt}:{}) } },!gasWrite);
      }
      if (!job.sourceLinked) {
        await adapters.linkSource(job,input);
        await checkpoint({ sourceLinked: true });
      }
    }
    try {
      if(!gasWrite)await saveSource();
      if (!job.fileId) {
        const fileId = await adapters.reserveDriveId(job);
        if (!isId(fileId)) throw fail('DRIVE_ID_REQUIRED', 'PDF의 Drive 파일 ID를 확인하지 못했습니다.');
        await checkpoint({ fileId });
      }
      if (!job.pdf) {
        const pdf = await adapters.ensureDrivePdf(job, input);
        if (pdf?.fileId !== job.fileId || pdf.sha256 !== job.pdfHash ||
            !new RegExp('^https://drive\\.google\\.com/file/d/' + job.fileId + '/view(?:\\?resourcekey=[A-Za-z0-9_-]+)?$').test(pdf.url || '')) {
          throw fail('PDF_RECEIPT_MISMATCH', '같은 PDF의 Drive 저장을 확인하지 못했습니다.');
        }
        await checkpoint({ state: 'drive_saved', pdf,driveSavedAt:new Date(now()).toISOString() });
      }
      if(gasWrite && input.acceptOnly && !job.parallel){
        if(!job.queueKey)await checkpoint({pdf:job.pdf});
        return {...publicationResult(job),accepted:true};
      }
      if(job.parallel && !job.sourceLinked){
        await adapters.linkSource(job,input);
        await checkpoint({sourceLinked:true});
      }else if(gasWrite && !job.parallel)await saveSource();
      // Only the Cloudflare document/attachment registry receives the PDF URL.
      const comment = await adapters.ensureCommentAttachment(job,input);
      if (comment?.requestId !== job.requestId || comment.recordId !== job.recordId ||
          comment.fileId !== job.fileId || comment.sha256 !== job.pdfHash) {
        throw fail('COMMENT_RECEIPT_MISMATCH', '기존 접수의 PDF 댓글 첨부를 확인하지 못했습니다.');
      }
      await checkpoint({state:'complete',commentAttachedAt:comment.attachedAt||new Date(now()).toISOString(),completedAt:new Date(now()).toISOString()});
      return publicationResult(job);
    } finally {
      // If releasing the claim fails, it expires. Preserve the actual save result.
      try {
        const current = await kv.get(key);
        if (current.value?.lease === lease) {
          const { lease: released, leaseUntil, ...rest } = current.value;
          await kv.atomic().check(current).set(key, rest).commit();
        }
      } catch { /* Another attempt can acquire this claim after leaseUntil. */ }
    }
  }
  async function cleanupSheetMarkers(){
    const entries=[];
    for await(const entry of kv.list({prefix:cleanupPrefix},{limit:75})){
      if(entry.key[2]>now())break;
      entries.push(entry);
    }
    if(!entries.length)return 0;
    await adapters.deleteSheetMarkers(entries.map(entry=>entry.value));
    let tx=kv.atomic().check(...entries);
    for(const entry of entries)tx=tx.delete(entry.key);
    return (await tx.commit()).ok?entries.length:0;
  }
  async function prepare(input){return publicationResult((await reserve({...input,prepare:true})).value);}
  return {run,prepare,runParallelSheet,cleanupSheetMarkers};
}
