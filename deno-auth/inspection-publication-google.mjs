const markerKey = 'bazInspectionPublication';
const encoder = new TextEncoder();
export const inspectionSourceFields = ['date','hospitalName','engineer','sn','gubun','cat','type','part','cost','detail','result','remark',
  'nozzleReuse','nsFill','nsAmt','jet'];
export const inspectionSheetFields = [...inspectionSourceFields,'hpIn','hpOut','uVer','wVer','eqKind','verUI','verHP','nozzleDate','code'];
const idPattern = /^[A-Za-z0-9_-]{8,100}$/;
const responseFields = 'id,name,mimeType,size,sha256Checksum,parents,resourceKey,trashed';
export const inspectionSha256 = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
  byte=>byte.toString(16).padStart(2,'0')).join('');
const failure = (code,message,status) => Object.assign(new Error(message),{code,status});
const outbound=(request,url,init)=>request(url,{...init,signal:AbortSignal.timeout(60_000),redirect:'error'});

// Credentials and column positions come from the deployment, never the request.
// The folder's inherited access is checked at setup. There is no permissions
// endpoint in the publishing path.
export function createInspectionGoogleWriters({
  spreadsheetId, sheetId, tableId, folderId, recordColumn, originalColumn, excludedColumns, columnByField, sheetsRequest, driveRequest,
}) {
  if (!idPattern.test(spreadsheetId || '') || !idPattern.test(folderId || '') || !Number.isInteger(sheetId) || sheetId < 0 ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(tableId || '') ||
      typeof sheetsRequest !== 'function' || typeof driveRequest !== 'function' || !Array.isArray(excludedColumns) ||
      !inspectionSourceFields.every(name=>Number.isInteger(columnByField?.[name]))) {
    throw failure('PUBLICATION_CONFIG','점검 발행의 시트·Drive 연결 설정을 확인하세요.');
  }
  const columns = [['recordId',recordColumn],['original',originalColumn],...Object.entries(columnByField)];
  const indices = columns.map(([,index])=>index);
  if (new Set(indices).size !== indices.length || indices.some(index=>!Number.isInteger(index) || index < 0 ||
      index >= 128 || excludedColumns.includes(index)) || Object.keys(columnByField).some(name=>!inspectionSheetFields.includes(name))) {
    throw failure('PUBLICATION_CONFIG','시트 열 매핑과 PDF 링크 제외 설정을 확인하세요.');
  }
  const sheets = 'https://sheets.googleapis.com/v4/spreadsheets/'+spreadsheetId;

  async function ensureSheetRecord({recordId,sheetMarkerId,createdAt,actorName,inputHash}, input) {
    if (!idPattern.test(recordId || '') || !Number.isInteger(sheetMarkerId) || sheetMarkerId < 1) {
      throw failure('SHEET_RECORD_REQUIRED','기록 ID와 시트 작업 번호를 확인하세요.');
    }
    const source = Object.fromEntries(inspectionSourceFields.map(name=>[name,input?.[name] ?? '']));
    if (inspectionSourceFields.some(name=>typeof source[name]!=='string') || !source.hospitalName ||
        !/^\d{4}-\d{2}-\d{2}$/.test(source.date) || !['A/S','점검'].includes(source.gubun)) {
      throw failure('SHEET_RECORD_REQUIRED','현장 기록의 병원, 처리일, 장비 정보를 확인하세요.');
    }
    const sourceBytes = encoder.encode(JSON.stringify({...source,schemaVersion:2}));
    if (sourceBytes.length > 48000) throw failure('SHEET_RECORD_SIZE','현장 기록이 너무 큽니다.');
    const sourceVersion = (await inspectionSha256(sourceBytes)).slice(0,24);
    const original = JSON.stringify({recordId,createdAt,createdBy:actorName,operationFingerprint:inputHash,committed:true});
    const values = Array.from({length:Math.max(...indices)+1},()=>({}));
    for(const [name,index] of columns){
      const value = name==='recordId' ? recordId : name==='original' ? original : input[name];
      if(value)values[index]={userEnteredValue:{stringValue:value}};
    }
    const marker = {
      metadataId:sheetMarkerId, metadataKey:markerKey, metadataValue:recordId, visibility:'PROJECT', location:{sheetId},
    };
    const response = await outbound(sheetsRequest,sheets+':batchUpdate',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requests:[
        {createDeveloperMetadata:{developerMetadata:marker}},
        {appendCells:{tableId,rows:[{values}],fields:'userEnteredValue'}},
      ]}),
    });
    if(response.ok)return {recordId,sourceVersion};
    if(response.status===400||response.status===409){
      // Only a replay or a write rejection checks the small marker. An earlier
      // batch cannot leave a marker without the row: Sheets applies it atomically.
      const probe=await outbound(sheetsRequest,sheets+'/developerMetadata/'+sheetMarkerId,{method:'GET'});
      if(probe.ok){
        const found=await probe.json();
        if(found.metadataId===sheetMarkerId&&found.metadataKey===markerKey&&found.metadataValue===recordId&&
            found.location?.sheetId===sheetId)return {recordId,sourceVersion};
        throw failure('SHEET_MARKER_CONFLICT','시트 저장 번호가 다른 기록에서 사용 중입니다.');
      }
    }
    throw failure('SHEET_WRITE_PENDING','시트 저장 결과를 같은 기록으로 다시 확인해 주세요.',response.status);
  }

  function validateSheetColumns(fields){
    if(Object.keys(fields).some(name=>fields[name]&&columnByField[name]===undefined)){
      throw failure('SHEET_COLUMN_MISSING','입력 내용을 저장할 시트 열이 준비되지 않았습니다.');
    }
  }
  async function deleteSheetMarkers(markers){
    const requests=markers.map(({sheetMarkerId,recordId})=>({deleteDeveloperMetadata:{dataFilter:{
      developerMetadataLookup:{metadataId:sheetMarkerId,metadataKey:markerKey,metadataValue:recordId,visibility:'PROJECT',
        metadataLocation:{sheetId},locationMatchingStrategy:'EXACT_LOCATION'},
    }}}));
    const result=await outbound(sheetsRequest,sheets+':batchUpdate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requests})});
    if(!result.ok)throw failure('SHEET_MARKER_CLEANUP','시트 저장 확인 번호 정리를 다시 시도하세요.',result.status);
  }
  return {ensureSheetRecord,validateSheetColumns,deleteSheetMarkers,...createInspectionDriveWriter({folderId,driveRequest})};
}

export function createInspectionDriveWriter({folderId,driveRequest}){
  if(!idPattern.test(folderId||'')||typeof driveRequest!=='function')throw failure('PUBLICATION_CONFIG','PDF 폴더 연결을 확인하세요.');
  const drive='https://www.googleapis.com/drive/v3/files';
  const fileQuery='supportsAllDrives=true&fields='+encodeURIComponent(responseFields);
  async function reserveDriveId(){
    const r=await outbound(driveRequest,drive+'/generateIds?count=1&space=drive',{method:'GET'});
    if(!r.ok)throw failure('DRIVE_ID_REQUIRED','Drive 파일 번호를 준비하지 못했습니다.',r.status);
    return (await r.json()).ids?.[0];
  }

  async function ensureDrivePdf(job,input){
    const bytes=input.pdfBytes instanceof Uint8Array?input.pdfBytes:null;
    const filename=typeof input.filename==='string'?input.filename.trim():'';
    if(!idPattern.test(job?.fileId||'')||!bytes||!bytes.length||bytes.length>7*1024*1024||
        !filename||filename.length>240||/[\u0000-\u001f/\\]/.test(filename)||!/\.pdf$/i.test(filename)||
        new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-'||await inspectionSha256(bytes)!==job.pdfHash){
      throw failure('PDF_RECEIPT_MISMATCH','같은 PDF의 내용, 크기와 이름을 확인하세요.');
    }
    const boundary='baz-inspection-'+crypto.randomUUID();
    const metadata={id:job.fileId,name:filename,mimeType:'application/pdf',parents:[folderId]};
    const upload='https://www.googleapis.com/upload/drive/v3/files?';
    let r;
    if(bytes.length<=5_000_000){
      const body=new Blob([
        '--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(metadata),
        '\r\n--'+boundary+'\r\nContent-Type: application/pdf\r\n\r\n',bytes,'\r\n--'+boundary+'--\r\n',
      ]);
      r=await outbound(driveRequest,upload+'uploadType=multipart&'+fileQuery,{
        method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body,
      });
    }else{
      r=await outbound(driveRequest,upload+'uploadType=resumable&'+fileQuery,{method:'POST',headers:{
        'Content-Type':'application/json','X-Upload-Content-Type':'application/pdf','X-Upload-Content-Length':String(bytes.length),
      },body:JSON.stringify(metadata)});
      if(r.ok){
        const location=new URL(r.headers.get('Location')||'',upload);
        if(location.origin!=='https://www.googleapis.com'||location.pathname!=='/upload/drive/v3/files'||!location.searchParams.get('upload_id')){
          throw failure('DRIVE_WRITE_PENDING','Drive 업로드 세션을 확인하세요.');
        }
        r=await outbound(driveRequest,location.href,{method:'PUT',headers:{'Content-Type':'application/pdf',
          'Content-Range':'bytes 0-'+(bytes.length-1)+'/'+bytes.length},body:bytes});
      }
    }
    if(r.status===409)r=await outbound(driveRequest,drive+'/'+job.fileId+'?'+fileQuery,{method:'GET'});
    if(!r.ok)throw failure('DRIVE_WRITE_PENDING','같은 Drive 파일의 저장을 다시 확인해 주세요.',r.status);
    const saved=await r.json();
    if(saved.id!==job.fileId||saved.mimeType!=='application/pdf'||saved.trashed||saved.sha256Checksum!==job.pdfHash||
        Number(saved.size)!==bytes.length||!saved.parents?.includes(folderId)){
      throw failure('PDF_RECEIPT_MISMATCH','Drive 저장 결과가 발행할 PDF와 다릅니다.');
    }
    const url=new URL('https://drive.google.com/file/d/'+job.fileId+'/view');
    if(saved.resourceKey){
      if(!/^[A-Za-z0-9_-]+$/.test(saved.resourceKey))throw failure('PDF_RECEIPT_MISMATCH','Drive 링크를 확인하세요.');
      url.searchParams.set('resourcekey',saved.resourceKey);
    }
    return {fileId:job.fileId,filename:saved.name||filename,url:url.href,sha256:job.pdfHash,bytes:bytes.length};
  }

  return {reserveDriveId,ensureDrivePdf};
}
