// Full browser acceptance: real official prices, isolated PostgreSQL, actual HTTP report and files.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import {chromium} from 'playwright-core';
import ExcelJS from 'exceljs';
import {PDFParse} from 'pdf-parse';
const base=process.env.RLB_TEST_BASE_URL||'http://127.0.0.1:10000';
const output='live-price-browser-output';
await fs.mkdir(output,{recursive:true});
const executablePath=['/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath,'Chromium missing');
const browser=await chromium.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const ctx=await browser.newContext({viewport:{width:1366,height:900},locale:'pt-BR',acceptDownloads:true});
 const page=await ctx.newPage();page.setDefaultTimeout(30000);
 const log=[];
 page.on('response',async r=>{if(!r.url().includes('/api/dashboard/prices/query?'))return;try{const d=await r.json();const summary={http:r.status(),found:d.rows?.length||0,has_more:d.has_more,diagnostics:d.diagnostics,error:d.error};log.push(summary);console.log(JSON.stringify(summary))}catch{}});
 await page.goto(base,{waitUntil:'domcontentloaded'});
 await page.locator('#tabRegister').click();
 await page.locator('#authEmail').fill('price-live-qa-'+randomBytes(5).toString('hex')+'@example.test');
 await page.locator('#authPassword').fill('LivePriceSmoke2026!Isolated');
 await page.locator('#authSubmit').click();
 await page.locator('#appShell:not(.hidden)').waitFor({state:'visible',timeout:45000});
 await page.keyboard.press('Control+k');
 await page.locator('.pb-dialog[open]').waitFor();
 await page.locator('.pb-dialog input[type="search"]').fill('Inteligência');
 await page.locator('.pb-dialog .pb-choice').filter({hasText:/^Inteligência$/}).click();
 await page.locator('#view-intelligence.active').waitFor();
 await page.locator('[data-pb-tab="prices"]').click();
 const panel=page.locator('#pbPrices'),item=panel.locator('.rp-item').first();
 await item.waitFor({state:'visible'});
 for(const [name,v] of [['agency','AUDITORIA CI — NÃO UTILIZAR EM CONTRATAÇÃO'],['responsible','Auditoria técnica'],['object','Pesquisa de arroz - teste real']])await panel.locator('input[name="'+name+'"]').fill(v);
 for(const [name,v] of [['description','Arroz branco tipo 1'],['unit','KG'],['quantity','100'],['itemCatalog','458904']])await item.locator('input[name="'+name+'"]').fill(v);
 await item.locator('input[name="itemCatalog"]').blur();
 const search=panel.getByRole('button',{name:'Buscar 3 preços por item',exact:true});
 await search.click();
 await page.waitForFunction(()=>{const p=document.querySelector('#pbPrices .rp-auto');return p&&[...p.querySelectorAll('button')].find(b=>b.textContent==='Buscar 3 preços por item')?.disabled===false},null,{timeout:510000});
 const count=await item.locator('.rp-count').innerText();
 assert.match(count,/3 \/ 3 referências/,'One click must collect three real prices: '+count);
 assert.equal(await item.locator('a').filter({hasText:'Ver fonte oficial'}).count(),3);
 await panel.locator('.rp-confirm input').check();
 const responsePromise=page.waitForResponse(r=>r.url().includes('/api/dashboard/prices/report?format=json')&&r.request().method()==='POST');
 await panel.getByRole('button',{name:'Calcular pesquisa',exact:true}).click();
 const response=await responsePromise;assert.equal(response.status(),200);const report=await response.json();
 assert.equal(report.ready,true);const refs=report.items[0].refs;
 assert.equal(refs.length,3);assert.equal(new Set(refs.map(r=>r.instrument_id)).size,3);assert.equal(new Set(refs.map(r=>r.process)).size,3);assert.ok(refs.every(r=>['ata','contrato'].includes(r.instrument_kind)&&r.price>0&&r.url&&r.instrument_url));
 await fs.writeFile(output+'/evidencias.json',JSON.stringify({report,log},null,2));
 for(const [label,ext] of [['Baixar PDF','pdf'],['Baixar Excel (.xlsx)','xlsx']]){
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:90000}),panel.getByRole('button',{name:label,exact:true}).click()]);
  assert.equal(download.suggestedFilename(),'radar-pesquisa-precos.'+ext);const path=output+'/relatorio-real.'+ext;await download.saveAs(path);
  const buf=await fs.readFile(path);assert.ok(buf.length>1000);
  if(ext==='pdf'){assert.equal(buf.subarray(0,5).toString(),'%PDF-');const pdf=new PDFParse({data:buf});try{const parsed=await pdf.getText();for(const r of refs)assert.ok(parsed.text.includes(r.instrument_id),'PDF missing '+r.instrument_id)}finally{await pdf.destroy()}}
  else{const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(buf);const sheet=workbook.getWorksheet('Referências');assert.ok(sheet);assert.equal(sheet.rowCount,4);for(let n=0;n<3;n++){assert.equal(sheet.getCell('R'+(n+2)).value,refs[n].instrument_id);assert.equal(sheet.getCell('F'+(n+2)).value,refs[n].price)}}
 }
 const formBody=response.request().postDataJSON();
 for(const format of ['pdf','xlsx']){
  const native=await ctx.request.post(base+'/api/dashboard/prices/report/native?format='+format,{form:{report:JSON.stringify(formBody)},headers:{origin:base},timeout:90000});
  assert.equal(native.status(),200);assert.match(native.headers()['content-disposition'],/attachment/);const bytes=await native.body();assert.equal(Number(native.headers()['content-length']),bytes.length);assert.equal(bytes.subarray(0,format==='pdf'?5:2).toString(),format==='pdf'?'%PDF-':'PK');
  await fs.writeFile(output+'/relatorio-nativo.'+format,bytes);
 }
 console.log('LIVE BROWSER PASS',JSON.stringify(refs.map(({instrument_id,price,unit,org,url,instrument_url})=>({instrument_id,price,unit,org,url,instrument_url}))));
}catch(e){console.error('LIVE BROWSER FAILURE',e.message);throw e}finally{await browser.close()}
