// Read-only fallback on official public archives. No production database or paid service.
import fs from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {Worker} from 'node:worker_threads';
import unzipper from 'unzipper';
import {parse} from '@fast-csv/parse';
const root='https://repositorio.dados.gov.br/seges/comprasgov/';
const MB=1024*1024;
const fold=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const terms=v=>fold(v).split(/[^a-z0-9]+/).filter(x=>x&&!['de','da','do','das','dos','para','com','em'].includes(x));
const matches=(q,v)=>{const t=terms(q),s=new Set(terms(v));return t.length>0&&t.every(x=>s.has(x))};
const unit=v=>{const u=fold(v);return ({kg:'kg',quilo:'kg',quilograma:'kg',un:'un',und:'un',unidade:'un',l:'l',litro:'l'})[u]||u};
const date=v=>/^\d{4}-\d{2}-\d{2}/.test(String(v))?String(v).slice(0,10):'';
const num=v=>/^\d+(?:\.\d+)?$/.test(String(v??'').trim())?Number(v):NaN;
const code=v=>/^\d{1,8}$/.test(String(v||'').trim())&&Number(v)>0?String(Number(v)):'';
const falseFlag=v=>fold(v)==='false';
const key=(purchase,item)=>purchase+':'+Number(item);
const purchasePattern=/^\d{14}-1-\d{6}\/\d{4}$/;
const ataPattern=/^\d{14}-1-\d{6}\/\d{4}-\d{6}$/;
function limiter(max){let n=0;return new Transform({transform(chunk,enc,cb){n+=chunk.length;cb(n>max?Error('Arquivo oficial ultrapassou limite de segurança.'):null,chunk)}})}
// Stream the zip to temporary disk and the CSV to a parser; memory independent of archive size.
export async function scanOfficialCsv(path,required,visit,{fetcher=fetch}={}){
 if(!/^(arp\/\d{4}\/atas(?:_itens)?_\d{4}\.csv\.zip|pncp\/\d{4}\/\d{2}\/compra_item_\d{4}_\d{2}\.csv\.zip)$/.test(path))throw Error('Caminho oficial inválido.');
 const dir=await fs.mkdtemp(join(tmpdir(),'rlb-prices-')),file=join(dir,'data.zip');
 try{
  const response=await fetcher(root+path,{redirect:'error',signal:AbortSignal.timeout(65000),headers:{accept:'application/zip,application/octet-stream,*/*'}});
  if(!response.ok)throw Object.assign(Error('CSV oficial HTTP '+response.status),{status:response.status});
  if(Number(response.headers.get('content-length'))>64*MB)throw Error('Arquivo oficial acima do limite de 64 MB.');
  await pipeline(Readable.fromWeb(response.body),limiter(64*MB),createWriteStream(file,{flags:'wx'}));
  const archive=await unzipper.Open.file(file),name=path.split('/').at(-1).replace(/\.zip$/,'');
  const entries=archive.files.filter(x=>x.path===name&&x.type==='File');
  if(entries.length!==1||entries[0].uncompressedSize>600*MB)throw Error('Estrutura de ZIP oficial não reconhecida.');
  const parser=parse({headers:h=>h.map(x=>String(x).replace(/^\uFEFF/,'').trim().toLowerCase()),delimiter:';',ignoreEmpty:true});
  let valid=false;parser.on('headers',h=>{valid=required.every(k=>h.includes(k));if(!valid)parser.destroy(Error('Colunas oficiais ausentes.'))});
  const stream=pipeline(entries[0].stream(),limiter(600*MB),parser);stream.catch(()=>{});
  let count=0;try{for await(const row of parser){if(valid)visit(row);if(++count%2048===0)await new Promise(r=>setTimeout(r,15))}}finally{await stream}
  if(!valid)throw Error('CSV oficial sem cabeçalho válido.');
 }finally{await fs.rm(dir,{recursive:true,force:true})}
}
const arpFields=['numero_controle_pncp_ata','numero_controle_pncp_compra','numero_item','codigo_item','descricao_item','data_assinatura','valor_unitario','quantidade_homologada_vencedor','valor_total','item_excluido','data_hora_exclusao','classificacao_fornecedor','percentual_maior_desconto'];
const headerFields=['numero_controle_pncp_ata','numero_controle_pncp_compra','ata_excluido','data_hora_exclusao','ativo_inativo_log_sys','status_ata','data_assinatura','nome_orgao'];
const itemFields=['numero_controle_pncp_compra','numero_item_pncp','cod_item_catalogo','descricao_resumida','unidade_medida'];
const months=(year,month,count)=>Array.from({length:count},(_,i)=>{const d=new Date(Date.UTC(year,month-1-i,1));const y=d.getUTCFullYear(),m=String(d.getUTCMonth()+1).padStart(2,'0');return {year:y,path:'pncp/'+y+'/'+m+'/compra_item_'+y+'_'+m+'.csv.zip'}});
export async function collectArchivePrices({description,requestedUnit,catalog,now,scan=scanOfficialCsv,onProgress=()=>{}}){
 const cutoff=new Date(now+'T00:00:00Z');cutoff.setUTCFullYear(cutoff.getUTCFullYear()-1);const min=cutoff.toISOString().slice(0,10),year=Number(now.slice(0,4)),month=Number(now.slice(5,7));
 const candidates=new Map(),bad=new Set(),headers=new Map(),badHeaders=new Set(),found=new Map(),badItems=new Set(),errors=[];
 const safeScan=async(path,fields,visit)=>{try{await scan(path,fields,visit);return true}catch(e){errors.push(path+':'+(e.status||e.name||'ERROR'));return false}};
 const years=[year,...(month<=2?[year-1]:[])];
 for(const y of years){
  const path='arp/'+y+'/atas_itens_'+y+'.csv.zip';
  await safeScan(path,arpFields,z=>{
   const id=z.numero_controle_pncp_ata,purchase=z.numero_controle_pncp_compra,item=num(z.numero_item),price=num(z.valor_unitario),quantity=num(z.quantidade_homologada_vencedor),total=num(z.valor_total),d=date(z.data_assinatura),c=code(z.codigo_item);
   if(!ataPattern.test(id)||!purchasePattern.test(purchase)||!id.startsWith(purchase+'-')||!Number.isInteger(item)||item<1||!falseFlag(z.item_excluido)||String(z.data_hora_exclusao||'').trim()||num(z.classificacao_fornecedor)!==1||num(z.percentual_maior_desconto)!==0||!(price>0&&quantity>0&&total>0)||Math.abs(total-price*quantity)>Math.max(.05,total*.001)||!d||d<min||d>now||catalog&&c!==String(catalog)||!matches(description,z.descricao_item))return;
   const k=id+':'+item,record={id,purchase,item,price,quantity,d,c,type:fold(z.tipo_item)==='material'?'material':fold(z.tipo_item)==='servico'?'service':null,description:z.descricao_item,path,org:z.nome_unidade_gerenciadora,supplier:/^\d{14}$/.test(z.ni_fornecedor||'')?z.nome_razao_social_fornecedor:'',begin:date(z.data_vigencia_inicial),end:date(z.data_vigencia_final)};
   if(candidates.has(k)){const old=candidates.get(k);if(old.price!==price||old.quantity!==quantity||old.c!==c)bad.add(k);return}
   candidates.set(k,record);
   if(candidates.size>1500){const oldest=[...candidates].sort((a,b)=>a[1].d.localeCompare(b[1].d))[0];candidates.delete(oldest[0]);bad.delete(oldest[0])}
  });
 }
 for(const k of bad)candidates.delete(k);
 const ids=new Set([...candidates.values()].map(x=>x.id));const codes=[...new Set([...candidates.values()].map(x=>x.c).filter(c=>/^\d{1,8}$/.test(c)))];const catalogHint=codes.length===1?codes[0]:null;const types=[...new Set([...candidates.values()].filter(x=>x.c===catalogHint).map(x=>x.type).filter(Boolean))];const catalogHintType=types.length===1?types[0]:null;onProgress({candidates:candidates.size,catalogHint,catalogHintType});
 if(!ids.size)return {rows:[],errors,candidates:0,catalogHint,catalogHintType};
 for(const y of years){const path='arp/'+y+'/atas_'+y+'.csv.zip';await safeScan(path,headerFields,z=>{
  const id=z.numero_controle_pncp_ata;if(!ids.has(id))return;
  if(!falseFlag(z.ata_excluido)||String(z.data_hora_exclusao||'').trim()||fold(z.ativo_inativo_log_sys)!=='ativo'||fold(z.status_ata)!=='ata de registro de precos'){badHeaders.add(id);return}
  const rec={purchase:z.numero_controle_pncp_compra,d:date(z.data_assinatura),org:z.nome_orgao,path,begin:date(z.data_vigencia_inicial),end:date(z.data_vigencia_final)};
  const old=headers.get(id);if(old&&(old.purchase!==rec.purchase||old.d!==rec.d))badHeaders.add(id);else headers.set(id,rec)
 })}
 const eligible=[...candidates.values()].filter(x=>!badHeaders.has(x.id)&&headers.get(x.id)?.purchase===x.purchase&&headers.get(x.id)?.d===x.d).sort((a,b)=>b.d.localeCompare(a.d));
 const targets=new Map();for(const x of eligible){const k=key(x.purchase,x.item);if(!targets.has(k))targets.set(k,[]);targets.get(k).push(x)}
 // Latest monthly purchase files first. Unit must match exact purchase, item and CATMAT.
 const toScan=months(year,month,12).filter(x=>eligible.some(r=>r.purchase.endsWith('/'+x.year)));
 for(const {path} of toScan){
  await safeScan(path,itemFields,z=>{
   const k=key(z.numero_controle_pncp_compra,z.numero_item_pncp),group=targets.get(k);if(!group)return;
   const c=code(z.cod_item_catalogo),u=String(z.unidade_medida||'').trim();
   if(!u||!group.some(r=>r.c===c))return;
   const old=found.get(k);if(old&&(unit(old.unit)!==unit(u)||old.c!==c))badItems.add(k);
   else if(!old)found.set(k,{unit:u,c,path,description:z.descricao_resumida});
  });
  const ready=new Set(eligible.filter(x=>{const k=key(x.purchase,x.item),f=found.get(k);return !badItems.has(k)&&f&&f.c===x.c&&unit(f.unit)===unit(requestedUnit)&&matches(description,f.description)}).map(x=>x.purchase));
  onProgress({candidates:eligible.length,catalogHint,catalogHintType,verified:ready.size});if(ready.size>=3)break;
 }
 const result=[],seen=new Set();
 for(const x of eligible){
  const k=key(x.purchase,x.item),f=found.get(k),h=headers.get(x.id);
  if(!f||badItems.has(k)||f.c!==x.c||unit(f.unit)!==unit(requestedUnit)||!matches(description,f.description)||seen.has(x.purchase))continue;
  const m=x.id.match(/^(\d{14})-1-(\d{6})\/(\d{4})-(\d{6})$/);
  if(!m)continue;seen.add(x.purchase);
  result.push({key:'ata:'+x.id+':'+x.item,process:'pncp:'+x.purchase,source:'Compras.gov.br — CSV oficial de item de ata registrada',instrument_kind:'ata',instrument_id:x.id,instrument_url:'https://pncp.gov.br/app/atas/'+m[1]+'/'+Number(m[3])+'/'+Number(m[2])+'/'+Number(m[4]),description:x.description,linked_description:f.description,unit:f.unit,unit_source:'Unidade cruzada no CSV oficial da compra pelo PNCP, item e CATMAT; sem conversão.',price:x.price,quantity:x.quantity,date:x.d,org:h.org||x.org,uf:'',supplier:x.supplier,catalog:x.c,item:String(x.item),reference:x.id+' / item '+x.item,url:root+x.path,ata_url:null,regime:'SRP',validity:{begin:h.begin||x.begin,end:h.end||x.end,cancelled:false},evidence_urls:[root+h.path,root+f.path],accessed_at:new Date().toISOString()});
  if(result.length>=30)break
 }
 return {rows:result,errors,candidates:eligible.length,catalogHint,catalogHintType};
}
// One archive job at a time and bounded results cache, shared between users without storing credentials.
const cache=new Map();let active=null;
// The public ZIP/CSV processing runs outside the web server event loop, with a bounded heap and wall-clock budget.
export async function collectArchiveInWorker({onProgress=()=>{},...params}){
 const dir=await fs.mkdtemp(join(tmpdir(),'rlb-price-worker-'));
 return new Promise((resolve,reject)=>{
  let worker;try{worker=new Worker(new URL('./radar-price-archive-worker-v1.mjs',import.meta.url),{workerData:params,execArgv:[],env:{NODE_ENV:process.env.NODE_ENV||'production',TMPDIR:dir},resourceLimits:{maxOldGenerationSizeMb:112,maxYoungGenerationSizeMb:16}})}catch(e){void fs.rm(dir,{recursive:true,force:true}).finally(()=>reject(e));return}
  let done=false;const finish=async(err,value)=>{if(done)return;done=true;clearTimeout(timer);try{await worker.terminate()}catch{}try{await fs.rm(dir,{recursive:true,force:true})}catch{}err?reject(err):resolve(value)};
  const timer=setTimeout(()=>finish(Object.assign(Error('Tempo de cruzamento dos arquivos oficiais excedido.'),{name:'ArchiveTimeout'})),300000);
  worker.on('message',msg=>{if(msg?.type==='progress')onProgress(msg.value);else if(msg?.type==='result')finish(null,msg.value);else if(msg?.type==='error')finish(Object.assign(Error('Processamento dos arquivos oficiais indisponível.'),{name:msg.name||'ArchiveError'}))});
  worker.on('error',e=>finish(e));worker.on('exit',code=>{if(!done)finish(Error('Processamento oficial encerrado: '+code))});
 })
}
export async function archivePriceSearch(params,{waitMs=16000,collect=collectArchiveInWorker}={}){
 const makeKey=c=>JSON.stringify([fold(params.description),unit(params.requestedUnit),c||'',params.now]);const k=makeKey(params.catalog);let e=cache.get(k);const generic=params.catalog?cache.get(makeKey('')):null;if(!e&&generic&&generic.expires>Date.now()&&(generic.progress?.catalogHint===String(params.catalog)||generic.result?.catalogHint===String(params.catalog)))e=generic;
 if(e&&e.expires<Date.now()){cache.delete(k);e=null}
 if(!e){
  if(active)return {pending:true,rows:[],errors:[],candidates:0};
  e={expires:Date.now()+6*60*60*1000,result:null,progress:{candidates:0,catalogHint:null,verified:0}};cache.set(k,e);while(cache.size>20)cache.delete(cache.keys().next().value);
  active=Promise.resolve().then(()=>collect({...params,onProgress:p=>{e.progress={...e.progress,...p}}})).then(result=>{e.result=result;if(!result.rows.length)e.expires=Date.now()+5*60*1000},err=>{e.result={rows:[],errors:[String(err.name||'ERROR')],candidates:0};e.expires=Date.now()+60000}).finally(()=>{active=null});
  e.task=active
 }
 if(!e.result){let timer;try{await Promise.race([e.task,new Promise(resolve=>{timer=setTimeout(resolve,waitMs)})])}finally{clearTimeout(timer)}}
 return e.result?{...e.result,pending:false}:{pending:true,rows:[],errors:[],...e.progress}
}
