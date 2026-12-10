// Read-only live smoke: public official data only, no production database.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {priceQuery,buildPriceReport} from '../radar-prices-v1.mjs';
import {pricePdf,priceExcel} from '../radar-price-export-v1.mjs';

const description='Arroz branco tipo 1',unit='KG',code='458904';
const refs=[];let cursor=100;
for(let round=1;round<=10&&refs.length<3;round++){
 const result=await priceQuery('live-qa',new URLSearchParams({mode:'auto',evidence:'instrument',kind:'all',description,unit,code,type:'material',cursor:String(cursor),limit:String(3-refs.length),exclude:refs.map(r=>r.process).join(','),exclude_instruments:refs.map(r=>r.instrument_id).join(',')}));
 console.log(JSON.stringify({round,cursor,found:result.rows.length,documents:result.documents,failures:result.failures,diagnostics:result.diagnostics,warning:result.warning}));
 for(const row of result.rows){
  assert.ok(row.instrument_id&&row.instrument_url&&row.url&&row.price>0);
  assert.ok(['ata','contrato'].includes(row.instrument_kind));
  assert.ok(!refs.some(r=>r.process===row.process||r.instrument_id===row.instrument_id));
  refs.push(row);
 }
 if(result.diagnostics?.archive_pending&&refs.length<3)await new Promise(r=>setTimeout(r,3000));
 if(!result.has_more||!result.next_cursor)break;
 assert.ok(result.next_cursor>cursor);cursor=result.next_cursor;
}
assert.equal(refs.length,3,'Consulta real não atingiu três instrumentos distintos; não homologar.');
const report=buildPriceReport('live-qa',{agency:'AUDITORIA TÉCNICA — SEM FINALIDADE DE CONTRATAÇÃO',responsible:'Teste automatizado do Radar',object:'Teste de pesquisa pública de arroz',method:'mean',confirmed:true,items:[{description,unit,quantity:100,tokens:refs.map(r=>r.token)}]});
assert.ok(report.ready);
await fs.mkdir('live-price-output',{recursive:true});
await fs.writeFile('live-price-output/relatorio-teste.pdf',await pricePdf(report));
await fs.writeFile('live-price-output/relatorio-teste.xlsx',await priceExcel(report));
const evidence=refs.map(({instrument_id,instrument_kind,instrument_url,url,price,unit,org,date,reference})=>({instrument_id,instrument_kind,instrument_url,url,price,unit,org,date,reference}));
await fs.writeFile('live-price-output/evidencias.json',JSON.stringify(evidence,null,2));
console.log(JSON.stringify(evidence));
