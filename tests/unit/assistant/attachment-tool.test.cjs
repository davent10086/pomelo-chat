// @tags assistant regression
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const {serverRequire}=require('../../helpers/paths.cjs');
serverRequire('ts-node/register/transpile-only');
process.env.AI_API_KEY='local-test';
const {extractAttachment}=require('../../../server/src/modules/assistant/tools/attachment');
const {better_chat}=require('../../../server/src/infrastructure/redis');
after(()=>better_chat.disconnect());

test('read_attachment limits text, rejects unsafe inputs and honors cancellation',async()=>{
  assert.deepEqual(await extractAttachment(Buffer.from('hello'),'.txt'),{text:'hello',truncated:false});
  assert.equal((await extractAttachment(Buffer.alloc(17000,65),'.md')).truncated,true);
  await assert.rejects(extractAttachment(Buffer.from('<svg/>'),'.jpg'),{code:'TARGET_UNAVAILABLE'});
  await assert.rejects(extractAttachment(Buffer.alloc(9*1024*1024),'.txt'),{code:'TARGET_UNAVAILABLE'});
  await assert.rejects(extractAttachment(Buffer.from('x'),'.txt',AbortSignal.abort()),{name:'AbortError'});
});
test('PNG and JPEG are normalized before OCR with no external calls',async t=>{
  const canvas=serverRequire('@napi-rs/canvas').createCanvas(12,12);
  t.mock.method(global,'fetch',async(url,options)=>{
    assert.match(options.body,/data:image\/jpeg;base64,/);
    return Response.json({choices:[{finish_reason:'stop',message:{content:'sample'}}]});
  });
  for(const format of ['jpeg','png']){
    const result=await extractAttachment(await canvas.encode(format),'.'+format);
    assert.equal(result.text,'sample');
  }
});
test('PDF tool extracts embedded text without calling a model',async()=>{
  const stream='BT /F1 12 Tf 10 40 Td (Pomelo) Tj ET';
  const parts=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
   '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
   '<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream',
   '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf='%PDF-1.4\n';
  const offsets=parts.map((part,i)=>{const start=pdf.length;pdf+=(i+1)+' 0 obj\n'+part+'\nendobj\n';return start;});
  const xref=pdf.length;
  pdf+='xref\n0 6\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');
  pdf+='trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n'+xref+'\n%%EOF';
  const result=await extractAttachment(Buffer.from(pdf),'.pdf');
  assert.match(result.text,/Pomelo/);
});
