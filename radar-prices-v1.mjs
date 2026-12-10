import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {criticalStats,smartTerms,healthSearch} from './radar-suite-v2.mjs';
import {createPncpTransport} from './pncp-transport-v1.mjs';
import {pncpBackendUrl} from './pncp-document-resilience-v1.mjs';
import {archivePriceSearch} from './radar-price-archive-v1.mjs';
const transport=createPncpTransport({spacing:500,maxConcurrent:2,maxRetries:0,timeoutMs:6500,acceptBody:b=>b&&typeof b==='object'});
const backendTransport=createPncpTransport({spacing:600,maxConcurrent:2,maxRetries:0,timeoutMs:6500,acceptBody:b=>b&&typeof b==='object'});
// Stable across free-tier restarts; dedicated signing secret preferred. Derive a domain-separated key from the existing private database credential otherwise.
const signingMaterial=process.env.PRICE_SIGNING_SECRET||process.env.DATABASE_URL;
const SECRET=signingMaterial?createHmac('sha256',signingMaterial).update('radar-price-reference-v2').digest():randomBytes(32);
const bad=m=>Object.assign(new Error(m),{status:400});
const clean=(v,n=500)=>String(v??'').trim().slice(0,n);
const fold=v=>clean(v,2000).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ');
const unit=v=>{const n=fold(v).replace(/(\d)[,.](\d+)/g,(_,a,b)=>a+'.'+b.replace(/0+$/,'')).replace(/(\d)\.(?=\s|$)/g,'$1');return ({kg:'kg',quilo:'kg',quilograma:'kg',un:'un',und:'un',unidade:'un',l:'l',litro:'l'})[n]||n};
const positive=v=>v!==null&&v!==''&&Number.isFinite(Number(v))&&Number(v)>0?Number(v):null;
const date=v=>/^\d{4}-\d{2}-\d{2}/.test(String(v||''))?String(v).slice(0,10):null;
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Fortaleza',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const list=b=>Array.isArray(b)?b:Array.isArray(b?.data)?b.data:Array.isArray(b?.resultado)?b.resultado:null;
const pncp='https://pncp.gov.br/api/pncp/v1/orgaos/';
const compras='https://dadosabertos.compras.gov.br';
const federalTransport=createPncpTransport({spacing:500,maxConcurrent:2,maxRetries:0,timeoutMs:12000,cacheMs:90000,acceptBody:b=>b&&typeof b==='object'});
const catalogueHintsTransport=createPncpTransport({spacing:1000,maxConcurrent:1,maxRetries:0,timeoutMs:6500,cacheMs:120000,acceptBody:b=>b&&typeof b==='object'});
export async function officialPriceGet(url,clients={pncp:transport,backend:backendTransport,federal:federalTransport,hints:catalogueHintsTransport}){
 const host=new URL(url).hostname;
 if(host==='dadosabertos.compras.gov.br')return (await clients.federal.get(url)).body;
 if(host==='catmat.com.br')return (await clients.hints.get(url)).body;
 if(host!=='pncp.gov.br')throw Error('Fonte fora da lista oficial.');
 try{return (await clients.pncp.get(url)).body}
 catch(error){
  const alternate=pncpBackendUrl(url);
  if(!alternate||[400,401,403,404,429].includes(error?.status))throw error;
  return (await clients.backend.get(alternate)).body;
 }
}
const official=officialPriceGet;
function checkedList(body){const a=list(body);if(!a)throw Object.assign(new Error('Resposta oficial sem lista reconhecida.'),{status:503});return a}
function int(v,min=1,max=999999999){const n=Number(v);if(!Number.isInteger(n)||n<min||n>max)throw bad('Identificador ou página inválida.');return n}
function control(v){const s=clean(v,80),m=s.match(/^(\d{14})-1-(\d{1,9})\/(\d{4})(?:-(\d{1,9}))?$/);if(!m)throw bad('Informe o número de controle PNCP de uma compra ou ata.');return {cnpj:m[1],seq:int(m[2]),year:int(m[3],2000,2100),ata:m[4]?int(m[4]):null,purchase:m[1]+'-1-'+String(Number(m[2])).padStart(6,'0')+'/'+m[3],id:s}}
function links(c){return {url:'https://pncp.gov.br/app/editais/'+c.cnpj+'/'+c.year+'/'+c.seq,ata_url:c.ata?'https://pncp.gov.br/app/atas/'+c.cnpj+'/'+c.year+'/'+c.seq+'/'+c.ata:null}}
const base=c=>pncp+c.cnpj+'/compras/'+c.year+'/'+c.seq;
function pack(uid,r){const payload=Buffer.from(JSON.stringify({uid:String(uid),expires:Date.now()+24*60*60*1000,r})).toString('base64url');return payload+'.'+createHmac('sha256',SECRET).update(payload).digest('base64url')}
function unpack(uid,t){if(typeof t!=='string'||t.length>12000)throw bad('Referência inválida.');const [p,s,...rest]=t.split('.');if(!p||!s||rest.length)throw bad('Referência inválida.');const h=createHmac('sha256',SECRET).update(p).digest(),v=Buffer.from(s,'base64url');if(h.length!==v.length||!timingSafeEqual(h,v))throw bad('Referência não verificada ou emitida por versão anterior. Remova-a e consulte novamente as fontes oficiais.');let d;try{d=JSON.parse(Buffer.from(p,'base64url').toString())}catch{throw bad('Referência inválida.')}if(d.uid!==String(uid)||d.expires<Date.now())throw bad('Referência expirada ou de outra sessão. Consulte novamente.');return d.r}
const priceRow=(uid,r)=>({...r,token:pack(uid,r)});
function sourceRow(r){return { ...r,accessed_at:new Date().toISOString() }}
function federalRow(z,code,source){
 const purchase=typeof z.idCompraItem==='string'&&/^\d{20,25}$/.test(z.idCompraItem)?z.idCompraItem.slice(0,-5):typeof z.idCompra==='string'&&/^\d+$/.test(z.idCompra)?z.idCompra:null;
 const item=clean(z.idCompraItem||z.idItemCompra,80);
 const baseUnit=clean(z.nomeUnidadeFornecimento||z.siglaUnidadeFornecimento||z.nomeUnidadeMedida||z.siglaUnidadeMedida,100);
 const capacity=positive(z.capacidadeUnidadeFornecimento),measure=clean(z.nomeUnidadeMedida||z.siglaUnidadeMedida,60);
 const u=capacity?baseUnit+' '+capacity+(measure?' '+measure:' (medida não informada)'):baseUnit;
 if(String(z.codigoItemCatalogo)!==String(code)||!positive(z.precoUnitario)||!positive(z.quantidade)||!item||!purchase||!date(z.dataResultado)||Number(z.percentualMaiorDesconto||0)>0||!u)return null;
 return sourceRow({key:'compras:'+purchase+':'+item,process:'compras:'+purchase,source:'Compras.gov.br — preço praticado',description:clean(z.descricaoDetalhadaItem||z.descricaoItem,1200),unit:u,price:positive(z.precoUnitario),quantity:positive(z.quantidade),date:date(z.dataResultado),org:clean(z.nomeUasg||z.nomeOrgao,250),uf:clean(z.estado,2),supplier:clean(z.niFornecedor,20).replace(/\D/g,'').length===14?clean(z.nomeFornecedor,200):'',catalog:String(code),item:clean(z.numeroItemCompra,20),reference:item+' / compra '+purchase,url:source,ata_url:null,regime:clean(z.forma,30),validity:null})}
// Object-first discovery: preserve instrument identity and link only to validated purchase IDs.
const words=v=>fold(v).split(/[^a-z0-9]+/).filter(x=>(x.length>1||/^\d$/.test(x))&&!['de','da','do','das','dos','para','com','em'].includes(x));
function matchTerms(term,description){const hay=fold(description);return words(term).every(w=>hay.includes(w))}
function documentRow(z,kind){
 const id=clean(z.numero_controle_pncp,80);
 let c=null,url=null;
 if(kind==='contrato'){
  const m=id.match(/^(\d{14})-2-(\d{1,9})\/(\d{4})$/);if(!m)return null;
  url='https://pncp.gov.br/app/contratos/'+m[1]+'/'+Number(m[3])+'/'+Number(m[2]);
  try{const linked=control(z.numero_contratacao);if(!linked.ata)c=linked}catch{}
 }else{try{c=control(id)}catch{return null}if((kind==='ata')!==Boolean(c.ata))return null;url=links(c).ata_url||links(c).url}
 const begin=date(z.data_inicio_vigencia),end=date(z.data_fim_vigencia),now=today();
 const validity=z.cancelado===true?'cancelled':!begin||!end||begin>end?'unknown':end<now?'expired':begin>now?'future':'active';
 return {id,control:c?.id||null,kind,description:clean(z.description,1200),title:clean(z.title,250),org:clean(z.orgao_nome,250),uf:clean(z.uf,2),municipality:clean(z.municipio_nome,120),published:date(z.data_publicacao_pncp),begin,end,validity,cancelled:z.cancelado===true,adhesion:kind==='ata'&&typeof z.permite_adesao==='boolean'?z.permite_adesao:null,url,ata_url:kind==='ata'?url:null,purchase_url:c?links(c).url:null};
}
async function objectSearch(p,get,page,uf){
 const q=clean(p.get('q'),180);if(q.length<3)throw bad('Digite pelo menos três caracteres do objeto.');
 const kind=p.get('kind')||'all',status=p.get('validity')||'all',adhesion=p.get('adhesion')==='1';
 if(!['all','edital','ata','contrato'].includes(kind)||!['all','active','expired','future','unknown','cancelled'].includes(status))throw bad('Filtro de documento ou vigência inválido.');
 const start=clean(p.get('from'),10),end=clean(p.get('to'),10);
 if(start&&date(start)!==start||end&&date(end)!==end||start&&end&&start>end)throw bad('Intervalo de publicação inválido.');
 const kinds=kind==='all'?['edital','ata','contrato']:[kind],pages=await Promise.allSettled(kinds.map(async k=>{
  const u='https://pncp.gov.br/api/search/?'+new URLSearchParams({q,tipos_documento:k,pagina:String(page),tam_pagina:'20',...(uf?{ufs:uf}:{})});
  const b=await get(u);if(!Array.isArray(b?.items))throw Error('Resposta oficial não reconhecida');
  return {kind:k,total:Number(b.total)||0,rows:b.items.filter(z=>z.document_type===k&&(!uf||z.uf===uf)).map(z=>documentRow(z,k)).filter(Boolean)};
 }));
 const successes=pages.filter(x=>x.status==='fulfilled').map(x=>x.value),failed=kinds.filter((_,i)=>pages[i].status==='rejected');
 if(!successes.length)throw Object.assign(new Error('Pesquisa oficial indisponível.'),{status:503});
 const rows=successes.flatMap(x=>x.rows).filter(r=>(status==='all'||r.kind!=='edital'&&r.validity===status)&&(!adhesion||r.kind==='ata'&&r.adhesion===true)&&(!start||r.published&&r.published>=start)&&(!end||r.published&&r.published<=end));
 const totals=Object.fromEntries(successes.map(s=>[s.kind,s.total]));
 return {mode:'object',rows,page,totals,failed,has_more:page<100&&successes.some(s=>s.total>page*20),warning:'Busca por objeto no índice oficial PNCP. Filtros de vigência e publicação aplicados à página recebida; avance mesmo se a página estiver vazia. Contratos podem não ter compra vinculada.'+(failed.length?' Fontes temporariamente indisponíveis: '+failed.join(', ')+'.':'')};
}
// Bounded, on-demand discovery; only signed official rows from distinct PNCP purchases.
export async function autoPriceQuery(uid,p,get=official){
 const description=clean(p.get('description'),4000),requestedUnit=clean(p.get('unit'),100),q=clean(p.get('q')||description,180),kind=p.get('kind')||'all',uf=clean(p.get('uf'),2).toUpperCase();
 if(description.length<3||q.length<3||!requestedUnit||!['all','ata','edital','contrato'].includes(kind)||uf&&!/^[A-Z]{2}$/.test(uf))throw bad('Informe especificação, unidade e fonte válidas.');
 const normalized=v=>fold(v).replace(/\b(quilogramas?|quilos?)\b/g,'kg').replace(/\b(unidades?|unitarios?)\b/g,'un').replace(/\b(litros?)\b/g,'l');
 const terms=words(normalized(description)),matches=r=>{const candidate=new Set(words(normalized(r.description)));return terms.length>0&&terms.every(w=>candidate.has(w))};
 const compatible=r=>matches(r)&&unit(r.unit)===unit(requestedUnit);
 const now=today(),cut=new Date(now+'T00:00:00Z');cut.setUTCFullYear(cut.getUTCFullYear()-1);const cutoff=cut.toISOString().slice(0,10),deadline=Date.now()+43000;
 const limit=int(p.get('limit')||3,1,3),cursor=int(p.get('cursor')||100,100,10059),startPage=Math.floor(cursor/100),startIndex=cursor%100;
 const rows=[],seen=new Set(clean(p.get('exclude'),500).split(',').filter(Boolean)),attempted=new Set();let failures=0,documents=0,successfulSearches=0,nextCursor=null;
 const run=opts=>priceQuery(uid,new URLSearchParams(opts),get);
 const catalogTried=new Set(),knownCodes=[],catalogRows=[];let catalogMore=false;const sourceLock=p.get('source_lock')||'';if(!['','pncp','compras'].includes(sourceLock))throw bad('Fonte inválida.');
 const addCode=(code,type)=>{if(/^\d{1,8}$/.test(String(code))&&['material','service'].includes(type)&&!knownCodes.some(x=>x.code===String(code)&&x.type===type))knownCodes.push({code:String(code),type})};
 if(p.get('code'))addCode(p.get('code'),p.get('type')||'material');
 async function tryCatalog(code,type){const k=type+':'+code;if(catalogTried.has(k)||sourceLock==='pncp'||!['all','edital'].includes(kind)||Date.now()>=deadline)return;catalogTried.add(k);try{const page=int(p.get('catalog_page')||1,1,100);const d=await run({mode:'catalog',code,type,uf,page:String(page)});successfulSearches++;catalogMore||=d.total>page*50;const distinct=new Set([...seen,...catalogRows.map(r=>r.process)]);for(const r of [...d.rows].sort((a,b)=>String(b.date).localeCompare(String(a.date)))){if(catalogRows.length>=limit)break;if(r.token&&r.process&&!distinct.has(r.process)&&compatible(r)&&positive(r.price)&&r.date>=cutoff&&r.date<=now){distinct.add(r.process);catalogRows.push(r)}}}catch{failures++}}
 const explicit=knownCodes[0];if(explicit)await tryCatalog(explicit.code,explicit.type);
 if(catalogRows.length<limit&&sourceLock!=='compras'){
 outer:for(let page=startPage;page<=Math.min(100,startPage+1)&&rows.length<limit;page++){
  let d;try{d=await run({mode:'object',q,kind,uf,page:String(page)});successfulSearches++;failures+=(d.failed||[]).length}catch{failures++;break}
  // Interleave document types to avoid exhausting the initial budget on only one source.
  const groups=['edital','ata','contrato'].map(k=>d.rows.filter(r=>r.kind===k).sort((a,b)=>String(b.published||'').localeCompare(String(a.published||'')))),docs=[];for(let i=0;i<Math.max(0,...groups.map(g=>g.length));i++)for(const g of groups)if(g[i])docs.push(g[i]);
  for(let i=page===startPage?startIndex:0;i<docs.length;i++){
   if(rows.length>=limit||documents>=6||Date.now()>=deadline){nextCursor=page*100+i;break outer}
   const doc=docs[i];if(!doc.control||doc.cancelled||attempted.has(doc.control))continue;
   let purchase;try{purchase=control(doc.control).purchase}catch{continue}if(seen.has('pncp:'+purchase))continue;
   attempted.add(doc.control);documents++;
   try{
    const isAta=doc.kind==='ata',mode=isAta?'ata-items':'items';
    for(let itemPage=1;itemPage<=2&&Date.now()<deadline;itemPage++){
     const items=await run({mode,control:doc.control,page:String(itemPage)});
     const candidates=items.rows.filter(r=>matches(r)&&(isAta||unit(r.unit)===unit(requestedUnit))).slice(0,2);
     for(const candidate of items.rows.filter(r=>matches(r)&&r.catalog&&r.type).slice(0,2)){addCode(candidate.catalog,candidate.type);await tryCatalog(candidate.catalog,candidate.type);if(catalogRows.length>=limit)break outer}
     for(const candidate of candidates){
      if(Date.now()>=deadline)break;
      const found=await run({mode:isAta?'ata-prices':'pncp-price',control:doc.control,item:String(candidate.item),page:String(isAta?itemPage:1),uf});
      const r=found.rows.find(r=>r.token&&r.process&&!seen.has(r.process)&&compatible(r)&&positive(r.price)&&r.date&&r.date>=cutoff&&r.date<=now&&!r.validity?.cancelled);
      if(r){seen.add(r.process);rows.push(r);break}
     }
     if(seen.has('pncp:'+purchase)||!items.has_more)break;
    }
   }catch{failures++}
  }
  if(rows.length>=limit||!d.has_more||page===100)break;
  nextCursor=(page+1)*100;
  if(documents>=6||Date.now()>=deadline||page===startPage+1)break;
  nextCursor=null;
 }
 }
 if(!successfulSearches)throw Object.assign(new Error('Pesquisa oficial indisponível.'),{status:503});
 const useCatalog=sourceLock==='compras'||sourceLock!=='pncp'&&catalogRows.length>0&&catalogRows.length>=rows.length;const result=useCatalog?catalogRows:rows;const picked=useCatalog&&knownCodes.find(x=>catalogRows.some(r=>r.catalog===x.code));
 return {mode:'auto',rows:result,complete:result.length===limit,documents,failures,coverage_partial:true,has_more:useCatalog?catalogMore:nextCursor!==null,next_cursor:nextCursor,catalog: picked||null,next_catalog_page:useCatalog&&catalogMore?Number(p.get('catalog_page')||1)+1:null,source_group:useCatalog?'compras':'pncp',method:'Pesquisa em índice PNCP e/ou preços praticados do Compras.gov.br por código CATMAT/CATSER confirmado. Termos técnicos e unidade compatíveis, uma referência por contratação, janela de 12 meses. Cestas automáticas de uma mesma família de fontes para evitar duplicidade entre sistemas. Valores nominais, sujeitos à análise.',warning:result.length===limit?'Referências preliminares encontradas. Revise a equivalência técnica e comercial.':'Amostra insuficiente no recorte consultado. Continue a pesquisa em novos documentos ou complemente manualmente; nenhum preço foi inventado.'};
}
// Instrument-first: never relabel an award as an executed contract price.
function contractControl(v){const m=clean(v,80).match(/^(\d{14})-2-(\d{1,9})\/(\d{4})$/);if(!m)throw bad('Número de contrato PNCP inválido.');return {id:m[1]+'-2-'+String(Number(m[2])).padStart(6,'0')+'/'+m[3],cnpj:m[1],seq:Number(m[2]),year:Number(m[3]),url:'https://pncp.gov.br/app/contratos/'+m[1]+'/'+Number(m[3])+'/'+Number(m[2])}}
const sameDescription=(a,b)=>{const a1=fold(a).replace(/[^a-z0-9]+/g,' ').trim(),b1=fold(b).replace(/[^a-z0-9]+/g,' ').trim();return !!a1&&a1===b1};
const compatibleDescription=(detailed,linked)=>{const a=new Set(words(detailed)),b=words(linked);return a.size>0&&b.length>0&&b.every(w=>a.has(w))};
async function contractItemPrices(uid,id,get,term='',requestedUnit='',uf=''){
 const cc=contractControl(id),source=compras+'/modulo-contratos/2.1_consultarContratosItem_Id?'+new URLSearchParams({tipo:'numeroControlePncpContrato',codigo:cc.id});
 const entries=checkedList(await get(source)),rows=[];let checked=0,doc=null;
 for(const z of entries){
  if(z.numeroControlePncpContrato!==cc.id||z.contratoExcluido!==false||z.contratoItemExcluido!==false||z.dataHoraExclusaoContrato||z.dataHoraExclusaoItem||!positive(z.valorUnitarioItem)||!positive(z.quantidadeItem)||!/^\d+$/.test(String(z.numeroItem||'')))continue;
  const description=clean(z.descricaoIitem||z.descricaoItem,4000);if(!description||term&&!matchTerms(term,description))continue;
  let linked;try{linked=control(z.numeroControlePncpCompra);if(linked.ata)continue}catch{continue}
  // Contract item DTO lacks unit: cross-check exact item, description and catalog in purchase.
  if(++checked>4)break;let raw;try{raw=await get(base(linked)+'/itens/'+Number(z.numeroItem))}catch{continue}
  if(Number(raw?.numeroItem)!==Number(z.numeroItem)||!clean(raw.unidadeMedida)||!compatibleDescription(description,raw.descricao)||(z.codigoItem&&raw.catalogoCodigoItem&&String(z.codigoItem)!==String(raw.catalogoCodigoItem)))continue;
  const u=clean(raw.unidadeMedida,100);if(requestedUnit&&unit(u)!==unit(requestedUnit))continue;
  // Confirm signed contract identity, not its tender award. Official document dates only.
  try{doc=doc||await get(pncp+cc.cnpj+'/contratos/'+cc.year+'/'+cc.seq)}catch{continue}
  if(doc?.numeroControlePNCP!==cc.id||doc.cancelado===true||(doc.numeroControlePncpCompra||doc.numeroControlePNCPCompra)!==linked.purchase||!date(doc.dataAssinatura))continue;
  const state=clean(doc.unidadeOrgao?.ufSigla,2);if(uf&&state!==uf)continue;
  const item=String(z.numeroItem),price=positive(z.valorUnitarioItem),qty=positive(z.quantidadeItem),total=positive(z.valorTotalItem);
  if(total&&Math.abs(total-price*qty)>Math.max(.05,total*.001))continue;
  rows.push(priceRow(uid,sourceRow({key:'contrato:'+cc.id+':'+item,process:'pncp:'+linked.purchase,source:'Compras.gov.br — item de contrato assinado',instrument_kind:'contrato',instrument_id:cc.id,instrument_url:cc.url,description,unit:u,unit_source:'Unidade do item '+item+' da compra vinculada, com descrição compatível e código conferido quando disponível; conferir no instrumento assinado.',price,quantity:qty,date:date(doc.dataAssinatura),org:clean(doc.orgaoEntidade?.razaoSocial||z.nomeOrgao,250),uf:state,municipality:clean(doc.unidadeOrgao?.municipioNome,120),supplier:clean(z.niFornecedor,20).replace(/\D/g,'').length===14?clean(z.nomeRazaoSocialFornecedor,200):'',catalog:clean(z.codigoItem||raw.catalogoCodigoItem,30),item,reference:cc.id+' / item '+item+' / compra '+linked.purchase,url:source,ata_url:null,regime:'Contrato',validity:{begin:date(doc.dataVigenciaInicio),end:date(doc.dataVigenciaFim),cancelled:false}})));
  if(rows.length>=10)break;
 }
 return {mode:'contract-prices',rows,source,warning:'Preço unitário do item contratado; a unidade foi conferida no item da compra de origem. Confirme sua correspondência no instrumento.'};
}
// Direct ARP item search: the list is already an official instrument-level price source.
async function directRegisteredPrice(uid,z,source,get){
 if(z.itemExcluido!==false||z.dataHoraExclusao||Number(z.classificacaoFornecedor)!==1||Number(z.percentualMaiorDesconto||0)!==0||!positive(z.valorUnitario)||!positive(z.quantidadeHomologadaVencedor)||!date(z.dataAssinatura))return null;
 let c;try{c=control(z.numeroControlePncpAta);if(!c.ata||z.numeroControlePncpCompra&&z.numeroControlePncpCompra!==c.purchase)return null}catch{return null}
 const item=Number(z.numeroItem);if(!Number.isInteger(item)||item<1||!clean(z.descricaoItem))return null;
 const [doc,raw]=await Promise.all([get(base(c)+'/atas/'+c.ata),get(base(c)+'/itens/'+item)]);
 if(doc?.numeroControlePNCP!==c.id||doc.cancelado===true||doc.dataCancelamento||date(doc.dataAssinatura)&&date(doc.dataAssinatura)!==date(z.dataAssinatura)||Number(raw?.numeroItem)!==item||!clean(raw.unidadeMedida)||!compatibleDescription(z.descricaoItem,raw.descricao)||z.codigoItem&&raw.catalogoCodigoItem&&String(z.codigoItem)!==String(raw.catalogoCodigoItem))return null;
 const price=positive(z.valorUnitario),quantity=positive(z.quantidadeHomologadaVencedor),total=positive(z.valorTotal);
 if(total&&Math.abs(total-price*quantity)>Math.max(.05,total*.001))return null;
 return priceRow(uid,sourceRow({key:'ata:'+c.id+':'+item,process:'pncp:'+c.purchase,source:'Compras.gov.br — item de ata registrada',instrument_kind:'ata',instrument_id:c.id,instrument_url:links(c).ata_url,unit_source:'Unidade conferida no mesmo item da compra vinculada; sem conversão de embalagem.',description:clean(z.descricaoItem,1200),linked_description:clean(raw.descricao,1200),unit:clean(raw.unidadeMedida,100),price,quantity,date:date(z.dataAssinatura),org:clean(doc.orgaoEntidade?.razaoSocial||z.nomeUnidadeGerenciadora,250),uf:clean(doc.unidadeOrgao?.ufSigla,2),municipality:clean(doc.unidadeOrgao?.municipioNome,120),supplier:clean(z.niFornecedor,20).replace(/\D/g,'').length===14?clean(z.nomeRazaoSocialFornecedor,200):'',catalog:clean(z.codigoItem,30),item:String(item),reference:c.id+' / item '+item,url:source,ata_url:links(c).ata_url,regime:'SRP',validity:{begin:date(doc.dataVigenciaInicio||doc.vigenciaInicio||z.dataVigenciaInicial),end:date(doc.dataVigenciaFim||doc.vigenciaFim||z.dataVigenciaFinal),cancelled:false}}));
}
export async function instrumentBasket(uid,p,get=official){
 const live=get===official;
 const description=clean(p.get('description'),4000),u=clean(p.get('unit'),100),q=clean(p.get('q')||description,180),kind=p.get('kind')||'all',uf=clean(p.get('uf'),2).toUpperCase();
 if(description.length<3||!u||!['all','ata','contrato'].includes(kind)||uf&&!/^[A-Z]{2}$/.test(uf))throw bad('Informe item, unidade e tipo de instrumento.');
 const terms=words(description),matches=r=>{const s=new Set(words(r.description));return terms.length>0&&terms.every(w=>s.has(w))};
 const limit=int(p.get('limit')||3,1,3),cursor=int(p.get('cursor')||100,100,10059),page=Math.floor(cursor/100),offset=cursor%100,seen=new Set(clean(p.get('exclude'),500).split(',').filter(Boolean)),instruments=new Set(clean(p.get('exclude_instruments'),500).split(',').filter(Boolean)),rows=[];
 const now=today(),cut=new Date(now+'T00:00:00Z');cut.setUTCFullYear(cut.getUTCFullYear()-1);const cutoff=cut.toISOString().slice(0,10),deadline=Date.now()+40000;
 let documents=0,failures=0,next=null,success=0;const sourceErrors={};const rawGet=get;get=async url=>{const remaining=deadline-Date.now();if(remaining<=0)throw Object.assign(Error('Tempo de pesquisa atingido.'),{status:504});let timer;try{return await Promise.race([rawGet(url),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('Fonte demorou a responder.'),{status:504})),remaining)})])}catch(error){const u=new URL(url),route=u.hostname+(u.pathname.includes('consultarARPItem')?':arp':u.pathname.includes('contratos')?':contrato':u.pathname.includes('/itens')?':item':u.pathname.includes('/atas')?':ata':u.pathname.includes('/search')?':busca':':catalogo');const status=Number(error?.status)||0;const cause=status?'HTTP_'+status:error?.name==='AbortError'||error?.name==='TimeoutError'?'TIMEOUT':String(error?.cause?.code||error?.code||'NETWORK').replace(/[^A-Z0-9_]/gi,'').slice(0,40);const k=route+':'+cause;sourceErrors[k]=(sourceErrors[k]||0)+1;throw error}finally{clearTimeout(timer)}};
 const kinds=kind==='all'?['ata','contrato']:[kind];let catalog=/^\d{1,8}$/.test(p.get('code')||'')?{code:p.get('code'),type:p.get('type')==='service'?'service':'material'}:null;
 const add=r=>{if(!r||rows.length>=limit||!r.token||!r.instrument_id||instruments.has(r.instrument_id)||seen.has(r.process)||!matches(r)||unit(r.unit)!==unit(u)||uf&&r.uf!==uf||!r.date||r.date<cutoff||r.date>now||r.validity?.cancelled)return;instruments.add(r.instrument_id);seen.add(r.process);rows.push(r)};
 let directChecked=0,directRecords=0,directMore=false,unitRejected=0,descriptionRejected=0,verificationRejected=0,archivePending=false,archiveCandidates=0,archiveErrors=[];const hadCatalog=!!catalog;const directPage=Math.floor((page-1)/12)+1;const directRanges=[(page-1)%12];const directSize=10;
 // Exact catalogue text is supported by the API; partial text is not assumed to match.
 if(!catalog&&kind!=='contrato'&&description.length>=3&&page===1){try{const source=compras+'/modulo-material/4_consultarItemMaterial?'+new URLSearchParams({pagina:'1',tamanhoPagina:'10',descricaoItem:description});const b=await get(source),found=checkedList(b).filter(z=>z.statusItem===true&&matches({description:z.descricaoItem})&&/^\d{1,8}$/.test(String(z.codigoItem)));if(found.length===1)catalog={code:String(found[0].codigoItem),type:'material'}}catch{failures++}}
 const directArp=async()=>{if(!catalog||kind==='contrato'||rows.length>=limit||Date.now()>=deadline-3500)return;const ranges=directRanges;const queries=[...new Set(ranges)].map(i=>{const end=new Date(now+'T00:00:00Z');end.setUTCMonth(end.getUTCMonth()-i);const start=new Date(end);start.setUTCMonth(start.getUTCMonth()-1);return compras+'/modulo-arp/2_consultarARPItem?'+new URLSearchParams({pagina:String(directPage),tamanhoPagina:String(directSize),codigoItem:catalog.code,dataVigenciaInicialMin:start.toISOString().slice(0,10),dataVigenciaInicialMax:end.toISOString().slice(0,10)})});
 const responses=await Promise.allSettled(queries.map(async source=>({source,body:await get(source)})));const candidates=[];for(const r of responses){if(r.status!=='fulfilled'){failures++;continue}try{const {source,body}=r.value;const entries=checkedList(body);success++;directRecords+=entries.length;directMore||=Number(body.totalRegistros)>directPage*directSize||Number(body.paginasRestantes)>0;for(const z of entries){if(String(z.codigoItem)!==catalog.code||!matches({description:z.descricaoItem})||z.itemExcluido!==false||Number(z.classificacaoFornecedor)!==1||!positive(z.valorUnitario)||!date(z.dataAssinatura)||date(z.dataAssinatura)<cutoff||date(z.dataAssinatura)>now||instruments.has(z.numeroControlePncpAta))continue;candidates.push({z,source})}}catch{failures++}}
 const unique=[...new Map(candidates.map(x=>[x.z.numeroControlePncpAta+':'+x.z.numeroItem,x])).values()];const used=new Set();for(let i=0;i<unique.length&&directChecked<12&&rows.length<limit&&Date.now()<deadline-2000;){const batch=[];while(i<unique.length&&batch.length<2){const x=unique[i++];if(used.has(x.z.numeroControlePncpAta)||instruments.has(x.z.numeroControlePncpAta))continue;used.add(x.z.numeroControlePncpAta);batch.push(x)}if(!batch.length)continue;directChecked+=batch.length;documents+=batch.length;const checked=await Promise.allSettled(batch.map(x=>directRegisteredPrice(uid,x.z,x.source,get)));for(const x of checked){if(x.status==='fulfilled'){if(!x.value)verificationRejected++;else if(unit(x.value.unit)!==unit(u))unitRejected++;else if(!matches(x.value))descriptionRejected++;else add(x.value)}else failures++}}
 };
 const result=()=>({mode:'auto',rows,complete:rows.length===limit,documents,failures,has_more:rows.length<limit&&(next!==null||archivePending),next_cursor:rows.length<limit&&archivePending&&next===null&&page<100?(page+1)*100:next,catalog,source_group:'pncp',diagnostics:{catalog_records:directRecords,verified_instruments:directChecked,unit_rejected:unitRejected,description_rejected:descriptionRejected,verification_rejected:verificationRejected,catalog_page:directPage,source_errors:sourceErrors,archive_pending:archivePending,archive_candidates:archiveCandidates,archive_errors:archiveErrors},method:'Pesquisa direta de itens registrados pelo CATMAT/CATSER e por objeto, validação de item, unidade, data e instrumento; uma referência por compra e instrumento, últimos 12 meses.',warning:rows.length===limit?'Referências de instrumentos oficiais encontradas. Confira as condições.':'Amostra incompleta no recorte: '+rows.length+' referência(s), '+directRecords+' registro(s) encontrados no catálogo e '+failures+' falha(s) de fonte. '+(archivePending?'Cruzamento de arquivos oficiais em andamento. ':'')+'Continue em novos documentos.'});
 // The catalogue route receives first priority instead of the remaining time of object search.
 const archiveAllowed=live&&kind!=='contrato'&&!uf&&(!catalog||page>=3);
 const tryArchive=async(waitMs)=>{if(!archiveAllowed||rows.length>=limit)return;const d=await archivePriceSearch({description,requestedUnit:u,catalog:catalog?.code||'',now},{waitMs});archivePending=d.pending;archiveCandidates=d.candidates;archiveErrors=d.errors;if(!catalog&&/^\d{1,8}$/.test(d.catalogHint||'')&&['material','service'].includes(d.catalogHintType))catalog={code:d.catalogHint,type:d.catalogHintType};for(const r of d.rows)add(priceRow(uid,r))};
 if(archiveAllowed){await tryArchive(0);if(rows.length===limit)return result()}
 if(catalog){await directArp();if(rows.length===limit)return result()}

 // Search by catalogue independently of the instrument's generic title.
 const discover=async()=>{if(!catalog)return [];const d=new Date(now+'T00:00:00Z');d.setUTCMonth(d.getUTCMonth()-directRanges[0]);const end=d.toISOString().slice(0,10);d.setUTCMonth(d.getUTCMonth()-1);const start=d.toISOString().slice(0,10),out=[];
  if(kind!=='contrato'){try{const url=compras+'/modulo-arp/2_consultarARPItem?'+new URLSearchParams({pagina:String(directPage),tamanhoPagina:String(directSize),codigoItem:catalog.code,dataVigenciaInicialMin:start,dataVigenciaInicialMax:end});const body=await get(url);for(const z of checkedList(body)){if(String(z.codigoItem)!==catalog.code||!matches({description:z.descricaoItem})||z.itemExcluido!==false||!positive(z.valorUnitario))continue;try{const a=control(z.numeroControlePncpAta);if(a.ata)out.push({id:a.id,control:a.id,kind:'ata',published:date(z.dataAssinatura)})}catch{}}}catch{failures++}}
  // Federal catalogue results are used ONLY to discover purchase identifiers, never as contracted-price evidence.
  if(kind!=='ata'&&Date.now()<deadline-10000){try{const r=await priceQuery(uid,new URLSearchParams({mode:'catalog',code:catalog.code,type:catalog.type,uf,page:String(page)}),get);const ids=[...new Set(r.rows.filter(x=>matches(x)&&unit(x.unit)===unit(u)).map(x=>String(x.process||'').replace(/^compras:/,'')))].filter(x=>/^\d{15,20}$/.test(x)).slice(0,2);for(const id of ids){if(Date.now()>=deadline-5000)break;try{const data=await get(compras+'/modulo-contratos/2.1_consultarContratosItem_Id?'+new URLSearchParams({tipo:'idCompra',codigo:id}));for(const z of checkedList(data)){if(String(z.codigoItem)!==catalog.code||!matches({description:z.descricaoIitem||z.descricaoItem})||z.contratoExcluido!==false||z.contratoItemExcluido!==false)continue;try{const cc=contractControl(z.numeroControlePncpContrato);out.push({id:cc.id,kind:'contrato',published:date(z.dataVigenciaInicial)})}catch{}}}catch{failures++}}}catch{failures++}}
  return out;
 };
 // Keep the item catalogue discovery independent of the ordinary PNCP result page.
 const searchQ=q===description.slice(0,180)&&words(q).length>4?words(q).slice(0,3).join(' '):q;const settled=await Promise.allSettled(kinds.map(k=>objectSearch(new URLSearchParams({q:searchQ,kind:k}),get,page,uf)));
 const groups=settled.map(s=>s.status==='fulfilled'?(success++,s.value.rows.sort((a,b)=>String(b.published||'').localeCompare(String(a.published||'')))):(failures++,[]));
 if(!success&&!catalog&&!archiveAllowed)throw Object.assign(Error('Fontes oficiais indisponíveis.'),{status:503});
 const docs=[];for(let i=0;i<Math.max(0,...groups.map(g=>g.length));i++)for(const g of groups)if(g[i])docs.push(g[i]);
 
 let objectChecked=0;
 for(let i=offset;i<docs.length;i++){
  if(rows.length>=limit||objectChecked>=6||Date.now()>=deadline){next=page*100+i;break}
  const doc=docs[i];if(doc.cancelled||doc.kind==='ata'&&!doc.control||instruments.has(doc.id))continue;documents++;objectChecked++;
  try{
   if(doc.kind==='contrato'){const r=await contractItemPrices(uid,doc.id,get,description,u,uf);for(const x of r.rows)add(x)}
   else {const r=await priceQuery(uid,new URLSearchParams({mode:'ata-items',control:doc.control,page:'1'}),get);for(const item of r.rows.filter(matches).slice(0,2)){if(!catalog&&/^\d{1,8}$/.test(String(item.catalog||''))&&['material','service'].includes(item.type))catalog={code:String(item.catalog),type:item.type};if(Date.now()>=deadline)break;const found=await priceQuery(uid,new URLSearchParams({mode:'ata-prices',control:doc.control,item:String(item.item),page:'1',uf}),get);for(const x of found.rows)add(x)}}
  }catch{failures++}
 }
 if(rows.length<limit&&catalog&&directRecords===0&&directChecked===0&&Date.now()<deadline-5000)await directArp();
 if(rows.length<limit&&catalog&&Date.now()<deadline-5000&&(!live||!directRecords)){const extraDocs=await discover();for(const doc of [...new Map(extraDocs.map(x=>[x.id,x])).values()]){if(rows.length>=limit||objectChecked>=9||Date.now()>=deadline)break;if(instruments.has(doc.id)||docs.some(x=>x.id===doc.id))continue;documents++;objectChecked++;try{if(doc.kind==='contrato'){const r=await contractItemPrices(uid,doc.id,get,description,u,uf);for(const x of r.rows)add(x)}else{const r=await priceQuery(uid,new URLSearchParams({mode:'ata-items',control:doc.control,page:'1'}),get);for(const item of r.rows.filter(matches).slice(0,2)){if(Date.now()>=deadline)break;const found=await priceQuery(uid,new URLSearchParams({mode:'ata-prices',control:doc.control,item:String(item.item),page:'1',uf}),get);for(const x of found.rows)add(x)}}}catch{failures++}}}
 if(rows.length<limit&&catalog&&page<100&&Date.now()>=deadline-3000)next=(page+1)*100;
 if(archiveAllowed&&rows.length<limit){await tryArchive(Math.max(0,Math.min(4000,deadline-Date.now()-100)));if(rows.length===limit)return result()}
 if(live&&!hadCatalog&&catalog&&rows.length<limit)next=100;
 if(next!==null&&next<=cursor&&!(live&&!hadCatalog&&catalog&&next===100))next=page<100?(page+1)*100:null;
 if(next===null&&rows.length<limit&&page<100&&(settled.some(s=>s.status==='fulfilled'&&s.value.has_more)||catalog&&(directMore||page<12||page%12!==0)))next=(page+1)*100;
 return result();
}
export async function priceQuery(uid,p,get=official){
 const mode=p.get('mode')||'search',page=int(p.get('page')||1,1,100),uf=clean(p.get('uf'),2).toUpperCase();if(uf&&!/^[A-Z]{2}$/.test(uf))throw bad('UF inválida.');
 if(mode==='auto')return p.get('evidence')==='instrument'?instrumentBasket(uid,p,get):autoPriceQuery(uid,p,get);
 if(mode==='catalog-suggest'){
  const q=clean(p.get('q'),180);if(q.length<3)throw bad('Informe a descrição do material.');const source='https://catmat.com.br/api/v1/search?'+new URLSearchParams({q,size:'20'});
  const b=await get(source);if(!Array.isArray(b?.hits))throw Object.assign(Error('Busca textual de catálogo indisponível.'),{status:503});
  const terms=words(q),hits=b.hits.filter(z=>/^\d{1,8}$/.test(String(z.codigo_item))&&terms.every(w=>new Set(words(z.descricao_item)).has(w)));
  const codes=[...new Set(hits.map(z=>String(z.codigo_item)))].slice(0,6);
  const verified=await Promise.allSettled(codes.map(async code=>{const url=compras+'/modulo-material/4_consultarItemMaterial?'+new URLSearchParams({pagina:'1',tamanhoPagina:'10',codigoItem:code});const entries=checkedList(await get(url));const row=entries.find(z=>String(z.codigoItem)===code&&z.statusItem===true&&terms.every(w=>new Set(words(z.descricaoItem)).has(w)));return row?{code,type:'material',description:clean(row.descricaoItem,1200),url}:null}));
  return {mode,rows:verified.filter(x=>x.status==='fulfilled'&&x.value).map(x=>x.value),warning:'Sugestões de código conferidas no catálogo oficial. Escolha a especificação correspondente; nenhuma cotação foi atribuída automaticamente.'};
 }

 if(mode==='contract-prices')return contractItemPrices(uid,p.get('instrument'),get,clean(p.get('term'),180),clean(p.get('unit'),100),uf);
 if(mode==='smart'){
  const terms=smartTerms(p.get('q'));if(!terms.length)throw bad('Digite pelo menos três caracteres.');
  const variants=terms.slice(0,2),results=await Promise.allSettled(variants.map(q=>{const next=new URLSearchParams(p);next.set('q',q);return objectSearch(next,get,page,uf)}));
  const ok=results.filter(r=>r.status==='fulfilled').map(r=>r.value);if(!ok.length)throw Object.assign(new Error('Pesquisa oficial indisponível.'),{status:503});
  const rows=[...new Map(ok.flatMap(r=>r.rows).map(r=>[r.kind+':'+r.id,r])).values()];
  return {mode:'object',rows,page,has_more:ok.some(r=>r.has_more),warning:'Busca ampliada por vocabulário setorial: '+variants.join(' / ')+'. Não garante equivalência técnica. '+(results.some(r=>r.status==='rejected')||ok.some(r=>r.failed.length)?'Cobertura parcial por falha de fonte. ':'')+'Filtros aplicados às páginas consultadas.'};
 }
 if(mode==='bps'){
  const d=await healthSearch(p,get);
  const rows=d.rows.map(r=>{const eligible=r.process&&['municipal','estadual','federal','distrital'].includes(fold(r.scope));
   const key='bps:'+createHmac('sha256','radar-bps-key').update(JSON.stringify([r.process,r.catalog,r.date,r.price,r.quantity,r.reference])).digest('hex');
   return eligible?priceRow(uid,sourceRow({...r,key,ata_url:null,validity:null})):r});
  return {mode:'bps',...d,rows};
 }
 if(mode==='object')return objectSearch(p,get,page,uf);
 if(mode==='search'){
  const q=clean(p.get('q'),180);if(q.length<3)throw bad('Digite pelo menos três caracteres.');
  const kind=p.get('kind')==='ata'?'ata':'edital';
  const u='https://pncp.gov.br/api/search/?'+new URLSearchParams({q,tipos_documento:kind,pagina:String(page),tam_pagina:'20',...(uf?{ufs:uf}:{})});
  const b=await get(u);if(!Array.isArray(b?.items))throw Object.assign(new Error('Busca oficial indisponível.'),{status:503});
  const rows=[];for(const z of b.items){if(z.document_type!==kind||uf&&z.uf!==uf)continue;let c;try{c=control(z.numero_controle_pncp)}catch{continue}if(kind==='ata'&&!c.ata)continue;rows.push({control:c.id,description:clean(z.description,1000),org:clean(z.orgao_nome,250),uf:clean(z.uf,2),begin:date(z.data_inicio_vigencia),end:date(z.data_fim_vigencia),cancelled:z.cancelado===true,...links(c)})}
  return {mode,rows,page,total:Number(b.total)||0,source:u};
 }
 if(mode==='catalog'){
  const code=int(p.get('code'),1,99999999),type=p.get('type')==='service'?'service':'material';
  const path=type==='service'?'/modulo-pesquisa-preco/3_consultarServico':'/modulo-pesquisa-preco/1_consultarMaterial';
  const u=compras+path+'?'+new URLSearchParams({pagina:String(page),tamanhoPagina:'50',...(type==='service'?{codigoItemCatalogo:String(code)}:{tipo:'codigoItemCatalogo',codigo:String(code)})});
  const b=await get(u);const rows=checkedList(b).map(z=>federalRow(z,code,u)).filter(z=>z&&(!uf||z.uf===uf)).map(z=>priceRow(uid,z));
  return {mode,rows,page,total:Number(b.totalRegistros)||0,source:u,warning:'Amostra de página oficial. Confira unidade, especificação, quantidade, data e condições.'};
 }
 const c=control(p.get('control')),b=base(c);
 if(mode==='items'){
  const source=checkedList(await get(b+'/itens?'+new URLSearchParams({pagina:String(page),tamanhoPagina:'50'})));const term=clean(p.get('term'),180);const rows=source.filter(z=>positive(z.numeroItem)&&(!term||matchTerms(term,z.descricao))).map(z=>({item:Number(z.numeroItem),description:clean(z.descricao,1200),unit:clean(z.unidadeMedida,100),catalog:clean(z.catalogoCodigoItem,30),type:z.materialOuServico==='S'?'service':z.materialOuServico==='M'?'material':null,has_result:z.temResultado===true,criterion:clean(z.criterioJulgamentoNome,80)}));
  return {mode,rows,page,has_more:source.length===50&&page<100,control:c.id,...links(c),warning:c.ata?'Itens da compra de origem, não necessariamente integrantes desta ata. Use preços registrados para confirmar a vinculação.':''};
 }
 if(mode==='ata-items'){
  if(!c.ata)throw bad('Selecione uma ata de registro de preços.');
  const u=compras+'/modulo-arp/2.1_consultarARPItem_Id?'+new URLSearchParams({numeroControlePncpAta:c.id,pagina:String(page),tamanhoPagina:'50'});
  const [body,doc]=await Promise.all([get(u),get(b+'/atas/'+c.ata)]);
  if(doc?.numeroControlePNCP!==c.id)throw Object.assign(new Error('Ata não confirmada pelo PNCP.'),{status:503});
  const term=clean(p.get('term'),180),seen=new Set(),rows=[];
  for(const z of checkedList(body)){
   const item=Number(z.numeroItem);
   if(z.numeroControlePncpAta!==c.id||!Number.isInteger(item)||item<1||seen.has(item)||z.itemExcluido!==false||z.dataHoraExclusao||Number(z.classificacaoFornecedor)!==1||term&&!matchTerms(term,z.descricaoItem))continue;
   seen.add(item);rows.push({item,description:clean(z.descricaoItem,1200),catalog:clean(z.codigoItem,30),type:fold(z.tipoItem)==='servico'?'service':fold(z.tipoItem)==='material'?'material':null,unit:null,price:Number(z.percentualMaiorDesconto||0)===0?positive(z.valorUnitario):null,quantity:positive(z.quantidadeHomologadaVencedor)});
  }
  return {mode,rows,page,control:c.id,...links(c),has_more:page<100&&Number(body.totalPaginas)>page,warning:'Itens vinculados à ata no Compras.gov.br. Unidade e preço devem ser confirmados antes de adicionar a referência. Ausência de registros não prova inexistência de itens na ata.'};
 }
 if(mode==='ata-prices'){
  if(!c.ata)throw bad('Selecione uma ata de registro de preços.');
  const u=compras+'/modulo-arp/2.1_consultarARPItem_Id?'+new URLSearchParams({numeroControlePncpAta:c.id,pagina:String(page),tamanhoPagina:'50'});
  const a=checkedList(await get(u)),doc=await get(b+'/atas/'+c.ata);
  if(doc?.numeroControlePNCP!==c.id)throw Object.assign(new Error('Ata não confirmada pelo PNCP.'),{status:503});
  const item=int(p.get('item')),raw=await get(b+'/itens/'+item);if(Number(raw?.numeroItem)!==item||!clean(raw.unidadeMedida))throw bad('Unidade do item não confirmada no PNCP.');
  const rows=a.filter(z=>z.numeroControlePncpAta===c.id&&Number(z.numeroItem)===item&&z.itemExcluido===false&&!z.dataHoraExclusao&&Number(z.classificacaoFornecedor)===1&&Number(z.percentualMaiorDesconto||0)===0&&positive(z.valorUnitario)&&positive(z.quantidadeHomologadaVencedor)&&(!z.numeroControlePncpCompra||z.numeroControlePncpCompra===c.purchase)&&(!(z.codigoItem&&raw.catalogoCodigoItem)||String(z.codigoItem)===String(raw.catalogoCodigoItem))&&(!z.descricaoItem||compatibleDescription(z.descricaoItem,raw.descricao))).map(z=>priceRow(uid,sourceRow({key:'ata:'+c.id+':'+item,process:'pncp:'+c.purchase,source:'Compras.gov.br — item de ata registrada',instrument_kind:'ata',instrument_id:c.id,instrument_url:links(c).ata_url,unit_source:'Unidade do mesmo item na compra vinculada ao número da ata; conferir no instrumento. Não houve conversão de embalagem.',description:clean(z.descricaoItem||raw.descricao,1200),linked_description:clean(raw.descricao,1200),unit:clean(raw.unidadeMedida,100),price:positive(z.valorUnitario),quantity:positive(z.quantidadeHomologadaVencedor),date:date(z.dataAssinatura),org:clean(doc.orgaoEntidade?.razaoSocial||z.nomeUnidadeGerenciadora,250),uf:clean(doc.unidadeOrgao?.ufSigla,2),supplier:clean(z.niFornecedor,20).replace(/\D/g,'').length===14?clean(z.nomeRazaoSocialFornecedor,200):'',catalog:clean(z.codigoItem,30),item:String(item),reference:c.id+' / item '+item,url:u,ata_url:links(c).ata_url,regime:'SRP',validity:{begin:date(doc.dataVigenciaInicio||doc.vigenciaInicio),end:date(doc.dataVigenciaFim||doc.vigenciaFim),cancelled:doc.cancelado===true||!!doc.dataCancelamento}})));
  return {mode,rows:rows.filter(z=>!uf||z.uf===uf),page,warning:'Preço registrado vinculado à ata; confira documento, alterações e unidade. Nenhum resultado não significa ausência de ata.'};
 }
 if(mode!=='pncp-price')throw bad('Consulta inválida.');
 const item=int(p.get('item')),raw=await get(b+'/itens/'+item);if(Number(raw?.numeroItem)!==item||!clean(raw.unidadeMedida)||Number(raw.criterioJulgamentoId)===2)throw bad('Item ou unidade não confirmados, ou critério por desconto.');
 const purchase=await get('https://pncp.gov.br/api/consulta/v1/orgaos/'+c.cnpj+'/compras/'+c.year+'/'+c.seq);if(purchase?.numeroControlePNCP!==c.purchase)throw Object.assign(new Error('Compra não confirmada pelo PNCP.'),{status:503});
 const u=b+'/itens/'+item+'/resultados';
 const rows=checkedList(await get(u)).filter(z=>Number(z.situacaoCompraItemResultadoId)===1&&!z.dataCancelamento&&(!z.moedaEstrangeira||z.moedaEstrangeira==='BRL')&&Number(z.numeroItem)===item&&Number(z.percentualDesconto||0)===0&&positive(z.valorUnitarioHomologado)&&positive(z.quantidadeHomologada)&&date(z.dataResultado)&&positive(z.sequencialResultado)).map(z=>priceRow(uid,sourceRow({key:'pncp:'+c.purchase+':'+item+':'+z.sequencialResultado,process:'pncp:'+c.purchase,source:'PNCP — resultado homologado',description:clean(raw.descricao,1200),unit:clean(raw.unidadeMedida,100),price:positive(z.valorUnitarioHomologado),quantity:positive(z.quantidadeHomologada),date:date(z.dataResultado),org:clean(purchase.orgaoEntidade?.razaoSocial,250),uf:clean(purchase.unidadeOrgao?.ufSigla,2),supplier:z.tipoPessoa==='PJ'&&clean(z.niFornecedor,20).replace(/\D/g,'').length===14?clean(z.nomeRazaoSocialFornecedor,200):'',catalog:clean(raw.catalogoCodigoItem,30),item:String(item),reference:c.purchase+' / item '+item+' / resultado '+z.sequencialResultado,url:u,ata_url:null,regime:'',validity:null})));
 return {mode,rows:rows.filter(z=>!uf||z.uf===uf),warning:c.ata?'Resultado homologado da compra, não preço confirmado da ata.':''};
}
export function buildPriceReport(uid,body,{preview=false}={}){
 const object=clean(body?.object,600)||(preview?'Objeto não informado':''),agency=clean(body?.agency,250)||(preview?'Órgão não informado':''),responsible=clean(body?.responsible,200)||(preview?'Responsável não informado':''),notes=clean(body?.notes,2000),method=body?.method;
 if(!object||!agency||!responsible||!['median','mean','min'].includes(method)||(!preview&&body?.confirmed!==true)||!Array.isArray(body.items)||!body.items.length||body.items.length>60)throw bad('Informe órgão, responsável, objeto, método e confirme a análise de comparabilidade (até 60 itens).');
 if(body.items.reduce((n,i)=>n+(Array.isArray(i?.tokens)?i.tokens.length:0),0)>200)throw bad('Limite de 200 referências por relatório.');
 const asOf=today(),cut=new Date(asOf+'T00:00:00Z');cut.setUTCFullYear(cut.getUTCFullYear()-1);const cutoff=cut.toISOString().slice(0,10);
 const items=body.items.map((it,i)=>{
  const description=clean(it.description,4000),u=clean(it.unit,100),quantity=positive(it.quantity);
  if(!description||!u||!quantity||quantity>1e9||!Array.isArray(it.tokens)||it.tokens.length>30)throw bad('Dados inválidos no item '+(i+1)+'.');
  const refs=it.tokens.map(t=>unpack(uid,t));const processes=new Set(),unique=new Set(),instruments=new Set();
  for(const r of refs){if(unique.has(r.key)||processes.has(r.process)||r.instrument_id&&instruments.has(r.instrument_id))throw bad('Use somente uma referência por contratação no item '+(i+1)+'.');unique.add(r.key);processes.add(r.process);if(r.instrument_id)instruments.add(r.instrument_id);
   if(unit(r.unit)!==unit(u)||!positive(r.price)||!r.date||r.date>asOf||r.date<cutoff||r.validity?.cancelled)throw bad('Referência incompatível, cancelada ou fora de 12 meses no item '+(i+1)+'.');
  }
  // Cross-system duplicate review is required; source ids may not align.
  const values=refs.map(r=>r.price).sort((a,b)=>a-b),n=values.length,ready=n>=3;
  const mean=n?values.reduce((a,b)=>a+b,0)/n:null,median=n?(values[(n-1)>>1]+values[n>>1])/2:null;
  const estimate=ready&&!preview?({median,mean,min:values[0]})[method]:null;
  return {number:i+1,description,unit:u,quantity,notes:clean(it.notes,500),analysis:criticalStats(values),refs,count:n,min:n?values[0]:null,max:n?values[n-1]:null,mean,median,estimate,total:estimate===null?null:Math.round((estimate*quantity+Number.EPSILON)*100)/100,ready}
 });
 const access=items.flatMap(i=>i.refs.map(r=>r.accessed_at)).filter(v=>typeof v==='string'&&Number.isFinite(Date.parse(v))).sort();
 return {object,agency,responsible,notes,agencyCnpj:clean(body?.agencyCnpj,30),department:clean(body?.department,150),phone:clean(body?.phone,40),method,date:asOf,generated_at:new Date().toISOString(),search_start:access[0]||null,search_end:access.at(-1)||null,items,ready:items.every(i=>i.ready),total:!preview&&items.every(i=>i.ready)?items.reduce((s,i)=>s+i.total,0):null,preview,warning:(preview?'PRÉVIA PARA CONFERÊNCIA — comparabilidade não confirmada; sem valor estimado oficial. ':'')+'Pesquisa preliminar. Valores nominais de fontes oficiais; não houve correção monetária automática. Responsável deve conferir especificação, unidade, escala, local, condições, alterações da ata, duplicidades entre fontes, excluir discrepâncias justificadamente e observar regulamento aplicável. Não substitui análise administrativa.'};
}
export const __priceTest={unit,control,pack,unpack};
