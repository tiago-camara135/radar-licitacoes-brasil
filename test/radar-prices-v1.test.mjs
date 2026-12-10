import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {priceQuery,buildPriceReport,__priceTest,officialPriceGet} from '../radar-prices-v1.mjs';
import {pricePdf,priceExcel} from '../radar-price-export-v1.mjs';
import {createPncpTransport} from '../pncp-transport-v1.mjs';
const day=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Fortaleza',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const body=(tokens=[],unit='UN')=>({agency:'Órgão QA',responsible:'Responsável QA',object:'Pesquisa QA',method:'median',confirmed:true,items:[{description:'Item QA',unit,quantity:10,tokens}]});
const record=(n,price=Number(n)*2,unit='UNIDADE')=>({key:'qa'+n,process:'process'+n,source:'Fixture isolada',description:'Item QA',unit,price,quantity:10,date:day(),org:'Órgão QA',uf:'RN',reference:'ref'+n,url:'https://pncp.gov.br/app/editais/12345678000199/2026/1',accessed_at:new Date().toISOString()});
const signed=(n,price,unit)=>__priceTest.pack(42,record(n,price,unit));
test('price report requires distinct official evidence and calculates multi-item estimates',()=>{
 const tokens=[signed(1,8),signed(2,10),signed(3,20)];const b=body(tokens);b.items.push({description:'Item 2',unit:'UN',quantity:2,tokens});
 const r=buildPriceReport(42,b);assert.equal(r.ready,true);assert.equal(r.items[0].median,10);assert.equal(r.items[0].mean,38/3);assert.equal(r.total,120);
 const partial=buildPriceReport(42,body(tokens.slice(0,2)));assert.equal(partial.ready,false);assert.equal(partial.items[0].estimate,null);assert.equal(partial.total,null);
 assert.throws(()=>buildPriceReport(43,b),/sessão/);
 assert.throws(()=>buildPriceReport(42,body([tokens[0],tokens[0],tokens[1]])),/contratação/);
 assert.throws(()=>buildPriceReport(42,body(tokens,'KG')),/incompatível/);
 assert.throws(()=>buildPriceReport(42,body([tokens[0]+'x'])),/verificada|inválida/);
 assert.throws(()=>buildPriceReport(42,{...b,confirmed:false}),/confirme/);
});
test('native PDF and Excel exports include source references and real numeric cells',async()=>{
 const r=buildPriceReport(42,body([signed(1,8),signed(2,10),signed(3,20)]));
 const pdf=await pricePdf(r);assert.equal(pdf.subarray(0,5).toString(),'%PDF-');assert.ok(pdf.length>1500);
 const xlsx=await priceExcel(r);assert.equal(xlsx.subarray(0,2).toString(),'PK');const w=new ExcelJS.Workbook();await w.xlsx.load(xlsx);
 assert.equal(w.getWorksheet('Pesquisa').getCell('I2').value,10);assert.equal(w.getWorksheet('Resumo').getCell('F2').value,10);assert.equal(w.getWorksheet('Resumo').getCell('G2').value,1);assert.equal(w.getWorksheet('Resumo').getCell('H3').value,100);assert.equal(w.getWorksheet('Referências').getCell('F2').value,8);assert.equal(w.getWorksheet('Referências').getCell('M2').value,r.items[0].refs[0].url);
});
test('PNCP search uses ufs and never assumes location',async()=>{
 const p=new URLSearchParams('mode=search&kind=ata&q=alimentos&uf=RN');
 const d=await priceQuery(42,p,async u=>{assert.equal(new URL(u).searchParams.get('ufs'),'RN');return {total:2,items:[{document_type:'ata',numero_controle_pncp:'12345678000199-1-000001/2026-000001',uf:'RN'},{document_type:'ata',numero_controle_pncp:'12345678000199-1-000002/2026-000001',uf:'SP'}]}});
 assert.equal(d.rows.length,1);assert.ok(d.rows[0].ata_url.endsWith('/2026/1/1'));
});
test('Compras.gov material and service use verified API signatures and exclude invalid rows',async()=>{
 const common={codigoItemCatalogo:99,idCompra:'12345606000012026',idItemCompra:123,quantidade:10,precoUnitario:8,dataResultado:day(),nomeUnidadeMedida:'UNIDADE',descricaoItem:'Item QA'};
 const d=await priceQuery(42,new URLSearchParams('mode=catalog&type=material&code=99'),async u=>{const p=new URL(u).searchParams;assert.equal(p.get('tipo'),'codigoItemCatalogo');assert.equal(p.get('codigo'),'99');return {resultado:[common,{...common,precoUnitario:0},{...common,codigoItemCatalogo:88}],totalRegistros:3}});
 assert.equal(d.rows.length,1);assert.equal(d.rows[0].price,8);assert.ok(d.rows[0].token);
 const s=await priceQuery(42,new URLSearchParams('mode=catalog&type=service&code=99'),async u=>{assert.equal(new URL(u).searchParams.get('codigoItemCatalogo'),'99');return {resultado:[common]}});assert.equal(s.rows[0].unit,'UNIDADE');
});
test('ata price must be directly linked to registered item and confirmed unit; rejects excluded rows',async()=>{
 const id='12345678000199-1-000001/2026-000001';const raw={numeroControlePncpAta:id,numeroItem:'00008',itemExcluido:false,classificacaoFornecedor:'001',percentualMaiorDesconto:0,valorUnitario:9.9,quantidadeHomologadaVencedor:10,dataAssinatura:day()};
 const d=await priceQuery(42,new URLSearchParams({mode:'ata-prices',control:id,item:'8'}),async u=>u.includes('consultarARPItem')?{resultado:[raw,{...raw,itemExcluido:true},{...raw,numeroItem:'00009'}]}:u.endsWith('/atas/1')?{numeroControlePNCP:id,cancelado:false,dataVigenciaInicio:day(),dataVigenciaFim:'2099-01-01',unidadeOrgao:{ufSigla:'RN'}}:{numeroItem:8,descricao:'Item QA',unidadeMedida:'Frasco 75,00 ML'});
 assert.equal(d.rows.length,1);assert.equal(d.rows[0].price,9.9);assert.equal(d.rows[0].unit,'Frasco 75,00 ML');assert.ok(d.rows[0].ata_url);
});
test('PNCP homologated result excludes cancelled, zero and missing quantities and is not labelled as ata',async()=>{
 const id='12345678000199-1-000001/2026';const raw={numeroItem:1,situacaoCompraItemResultadoId:1,valorUnitarioHomologado:7,quantidadeHomologada:10,dataResultado:day(),sequencialResultado:1};
 const d=await priceQuery(42,new URLSearchParams({mode:'pncp-price',control:id+'-000001',item:'1'}),async u=>u.endsWith('/resultados')?[raw,{...raw,sequencialResultado:2,quantidadeHomologada:0},{...raw,sequencialResultado:3,situacaoCompraItemResultadoId:2}]:u.includes('/api/consulta/')?{numeroControlePNCP:id}: {numeroItem:1,unidadeMedida:'KG',descricao:'Item QA',criterioJulgamentoId:1});
 assert.equal(d.rows.length,1);assert.equal(d.rows[0].ata_url,null);assert.equal(d.rows[0].price,7);assert.match(d.warning,/não preço/);
});
test('transport preserves strict default shape and supports explicitly opted-in official detail objects',async()=>{
 const fetcher=async()=>new Response(JSON.stringify({numeroControlePNCP:'abc'}),{status:200});
 await assert.rejects(createPncpTransport({fetcher,maxRetries:0}).get('https://pncp.gov.br/x'),/sem lista/);
 const r=await createPncpTransport({fetcher,maxRetries:0,acceptBody:b=>b&&typeof b==='object'}).get('https://pncp.gov.br/x');assert.equal(r.body.numeroControlePNCP,'abc');
});

test('object-first discovery searches each official document type separately and links contracts to purchase',async()=>{
 const purchase='10877412000168-1-000126/2026',calls=[];
 const d=await priceQuery(42,new URLSearchParams('mode=object&q=alimentos&uf=RN'),async u=>{const p=new URL(u).searchParams,k=p.get('tipos_documento');calls.push(k);assert.equal(p.get('ufs'),'RN');return {total:25,items:[{document_type:k,numero_controle_pncp:k==='ata'?purchase+'-000003':k==='contrato'?'10877412000168-2-000760/2026':purchase,numero_contratacao:purchase,uf:'RN',description:'Aquisição de alimentos',data_inicio_vigencia:'2026-01-01',data_fim_vigencia:'2099-01-01',permite_adesao:true},{document_type:k,numero_controle_pncp:purchase,uf:'SP'}]};});
 assert.deepEqual(calls.sort(),['ata','contrato','edital']);assert.equal(d.rows.length,3);assert.equal(d.has_more,true);
 const contract=d.rows.find(r=>r.kind==='contrato');assert.equal(contract.control,purchase);assert.match(contract.url,/contratos\/10877412000168\/2026\/760$/);assert.match(contract.purchase_url,/editais\/10877412000168\/2026\/126$/);
 const filtered=await priceQuery(42,new URLSearchParams('mode=object&q=alimentos&kind=ata&validity=active&adhesion=1'),async()=>({total:21,items:[{document_type:'ata',numero_controle_pncp:purchase+'-000003',permite_adesao:false,data_inicio_vigencia:'2026-01-01',data_fim_vigencia:'2099-01-01'}]}));assert.equal(filtered.rows.length,0);assert.equal(filtered.has_more,true);
});
test('object search surfaces partial failures and preserves missing linked purchase',async()=>{
 const d=await priceQuery(42,new URLSearchParams('mode=object&q=alimentos'),async u=>{if(!u.includes('tipos_documento=contrato'))throw Error('offline');return {total:1,items:[{document_type:'contrato',numero_controle_pncp:'10877412000168-2-000760/2026',description:'Alimentos'}]}});
 assert.deepEqual(d.failed,['edital','ata']);assert.equal(d.rows[0].control,null);assert.match(d.warning,/indisponíveis/);
 await assert.rejects(priceQuery(42,new URLSearchParams('mode=object&q=alimentos'),async()=>{throw Error('offline')}),/indisponível/);
});
test('item description filter preserves paging and actual catalog codes',async()=>{
 const d=await priceQuery(42,new URLSearchParams('mode=items&control=10877412000168-1-000126%2F2026&term=arroz+tipo+1'),async()=>Array.from({length:50},(_,i)=>({numeroItem:i+1,descricao:i===0?'ARROZ BRANCO TIPO 1':'Café',unidadeMedida:'KG',catalogoCodigoItem:i===0?123:null,materialOuServico:'M'})));
 assert.equal(d.rows.length,1);assert.equal(d.rows[0].catalog,'123');assert.equal(d.rows[0].type,'material');assert.equal(d.has_more,true);
});
test('direct ata item discovery only lists registered linked items and marks units unverified',async()=>{
 const id='08241754000145-1-000146/2025-000002',row={numeroControlePncpAta:id,numeroItem:'00008',itemExcluido:false,classificacaoFornecedor:'001',descricaoItem:'ADOÇANTE LÍQUIDO',codigoItem:436134,tipoItem:'Material',valorUnitario:9.9,quantidadeHomologadaVencedor:14325};
 const d=await priceQuery(42,new URLSearchParams({mode:'ata-items',control:id,term:'adocante'}),async u=>u.includes('consultarARPItem')?{resultado:[row,{...row,numeroItem:'00009',itemExcluido:true},{...row,numeroItem:'00010',numeroControlePncpAta:'other'}],totalPaginas:2}:{numeroControlePNCP:id});
 assert.equal(d.rows.length,1);assert.equal(d.rows[0].price,9.9);assert.equal(d.rows[0].unit,null);assert.equal(d.rows[0].token,undefined);assert.equal(d.has_more,true);
});


test('automatic price search selects three distinct verified processes and rejects incompatible numeric specifications',async()=>{
 const cnpj='12345678000199',year=new Date().getUTCFullYear(),control=n=>cnpj+'-1-'+String(n).padStart(6,'0')+'/'+year;
 const documents=[1,2,3,4,5].map(n=>({document_type:'edital',numero_controle_pncp:control(n),description:'Pneu 100',uf:'RN'}));
 const mock=async u=>{
  const url=new URL(u),path=url.pathname;
  if(path==='/api/search/')return {items:documents,total:documents.length};
  const n=Number(path.match(/\/compras\/\d{4}\/(\d+)/)?.[1]);
  const description=n===1?'Pneu 1000':'Pneu 100',unit=n===2?'KG':'UNIDADE';
  if(path.endsWith('/itens'))return [{numeroItem:1,descricao:description,unidadeMedida:unit}];
  if(path.endsWith('/itens/1'))return {numeroItem:1,descricao:description,unidadeMedida:unit,criterioJulgamentoId:1};
  if(path.endsWith('/resultados'))return [{numeroItem:1,situacaoCompraItemResultadoId:1,valorUnitarioHomologado:n*10,quantidadeHomologada:2,dataResultado:day(),sequencialResultado:1}];
  if(path.includes('/api/consulta/'))return {numeroControlePNCP:control(n),unidadeOrgao:{ufSigla:'RN'},orgaoEntidade:{razaoSocial:'Órgão QA'}};
  throw Error('unexpected mock path '+path)
 };
 const d=await priceQuery(42,new URLSearchParams({mode:'auto',kind:'edital',description:'Pneu 100',unit:'UN',uf:'RN'}),mock);
 assert.equal(d.complete,true);assert.deepEqual(d.rows.map(r=>r.price),[30,40,50]);assert.equal(new Set(d.rows.map(r=>r.process)).size,3);
 for(const r of d.rows)assert.equal(__priceTest.unpack(42,r.token).price,r.price);
 assert.equal(buildPriceReport(42,{...body(d.rows.map(r=>r.token)),items:[{description:'Pneu 100',unit:'UN',quantity:1,tokens:d.rows.map(r=>r.token)}]}).ready,true);
});
test('automatic price search reports incomplete samples instead of inventing evidence',async()=>{
 const d=await priceQuery(42,new URLSearchParams({mode:'auto',kind:'edital',description:'Pneu 100',unit:'UN'}),async()=>({items:[],total:0}));
 assert.equal(d.complete,false);assert.deepEqual(d.rows,[]);assert.match(d.warning,/insuficiente/);
 await assert.rejects(priceQuery(42,new URLSearchParams({mode:'auto',description:'Pneu',unit:''}),async()=>({items:[]})),/unidade/);
});

test('preliminary export preserves evidence without declaring an official estimate',async()=>{
 const b={...body([signed(1,8),signed(2,10),signed(3,20)]),agency:'',responsible:'',object:'',confirmed:false};
 const r=buildPriceReport(42,b,{preview:true});assert.equal(r.preview,true);assert.equal(r.items[0].count,3);assert.equal(r.items[0].median,10);assert.equal(r.items[0].estimate,null);assert.equal(r.total,null);assert.match(r.warning,/PRÉVIA/);assert.equal(r.agency,'Órgão não informado');
 assert.throws(()=>buildPriceReport(42,b),/confirme/);assert.throws(()=>buildPriceReport(43,b,{preview:true}),/sessão/);
 const pdf=await pricePdf(r);assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
 const w=new ExcelJS.Workbook();await w.xlsx.load(await priceExcel(r));assert.equal(w.getWorksheet('Resumo').getCell('F2').value,null);assert.equal(w.getWorksheet('Referências').getCell('F2').value,8);
});

test('45-item report preserves long descriptions, date range, three prices and exports',async()=>{
 const tokens=[signed(1,8),signed(2,10),signed(3,20)];
 const b={...body(tokens),agencyCnpj:'12345678000195',department:'Licitações',phone:'1234',method:'mean',items:Array.from({length:45},(_,i)=>({description:'Material '+(i+1)+' '+('Especificação técnica completa e detalhada. ').repeat(45),unit:'UN',quantity:2,tokens}))};
 const r=buildPriceReport(42,b);assert.equal(r.items.length,45);assert.equal(r.items[44].count,3);assert.equal(r.items[0].description,b.items[0].description.trim());assert.equal(r.agencyCnpj,b.agencyCnpj);assert.ok(r.search_start);assert.ok(r.search_end);assert.equal(r.items[0].mean,38/3);
 const pdf=await pricePdf(r);assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
 const w=new ExcelJS.Workbook();await w.xlsx.load(await priceExcel(r));assert.equal(w.getWorksheet('Resumo').rowCount,47);assert.equal(w.getWorksheet('Referências').rowCount,136);
});
test('automatic search resumes at next page position instead of repeating previously found purchases',async()=>{
 const year=new Date().getUTCFullYear(),cnpj='12345678000199',control=n=>cnpj+'-1-'+String(n).padStart(6,'0')+'/'+year;
 const documents=Array.from({length:8},(_,i)=>({document_type:'edital',numero_controle_pncp:control(i+1),description:'Pneu 100',uf:'RN'}));
 const visited=[];
 const mock=async u=>{const path=new URL(u).pathname;if(path==='/api/search/')return {items:documents,total:8};const n=Number(path.match(/\/compras\/\d{4}\/(\d+)/)?.[1]);if(path.endsWith('/itens')){visited.push(n);return [{numeroItem:1,descricao:n<=5?'Pneu 1000':'Pneu 100',unidadeMedida:'UNIDADE'}]}if(path.endsWith('/itens/1'))return {numeroItem:1,descricao:'Pneu 100',unidadeMedida:'UNIDADE',criterioJulgamentoId:1};if(path.endsWith('/resultados'))return [{numeroItem:1,situacaoCompraItemResultadoId:1,valorUnitarioHomologado:n*10,quantidadeHomologada:2,dataResultado:day(),sequencialResultado:1}];if(path.includes('/api/consulta/'))return {numeroControlePNCP:control(n),unidadeOrgao:{ufSigla:'RN'},orgaoEntidade:{razaoSocial:'Órgão QA'}};throw Error(path)};
 const p=new URLSearchParams({mode:'auto',kind:'edital',description:'Pneu 100',unit:'UN',uf:'RN'}),first=await priceQuery(42,p,mock);assert.equal(first.rows.length,1);assert.equal(first.next_cursor,106);
 p.set('cursor',String(first.next_cursor));p.set('limit','2');p.set('exclude',first.rows[0].process);const second=await priceQuery(42,p,mock);assert.equal(second.complete,true);assert.deepEqual(second.rows.map(r=>r.price),[70,80]);assert.deepEqual(visited,[1,2,3,4,5,6,7,8]);
});

const liveShapeRows=()=>[1,2,3,4,5].map((n)=>({codigoItemCatalogo:458904,idCompra:8035805000212026+n,idCompraItem:String(8035805000212026+n).padStart(17,'0')+'00001',descricaoDetalhadaItem:n===4?'Arroz tipo 2':'Arroz tipo 1',nomeUnidadeFornecimento:n===5?'EMBALAGEM':'QUILOGRAMA',capacidadeUnidadeFornecimento:n===5?5:0,precoUnitario:4+n/100,quantidade:100,dataResultado:day(),percentualMaiorDesconto:0,nomeUasg:'Órgão QA '+n}));
test('automatic catalog prices use precise item IDs, distinct purchases and matching units',async()=>{
 const mock=async url=>{assert.match(url,/modulo-pesquisa-preco/);return {resultado:liveShapeRows(),totalRegistros:5}};
 const p=new URLSearchParams({mode:'auto',description:'Arroz tipo 1',unit:'KG',code:'458904',type:'material',kind:'all'});const r=await priceQuery(42,p,mock);
 assert.equal(r.complete,true);assert.equal(r.source_group,'compras');assert.equal(r.catalog.code,'458904');assert.equal(new Set(r.rows.map(x=>x.process)).size,3);assert.deepEqual(r.rows.map(x=>x.price),[4.01,4.02,4.03]);
 assert.equal(buildPriceReport(42,{...body(r.rows.map(x=>x.token),'KG'),items:[{description:'Arroz tipo 1',unit:'KG',quantity:100,tokens:r.rows.map(x=>x.token)}]}).ready,true);
});
test('automatic discovery uses PNCP item catalog even without a matching source unit',async()=>{
 const year=new Date().getUTCFullYear(),id='12345678000199-1-000001/'+year;
 const calls=[];const mock=async url=>{const u=new URL(url);calls.push(u.pathname);if(u.pathname==='/api/search/')return {items:u.searchParams.get('tipos_documento')==='edital'?[{document_type:'edital',numero_controle_pncp:id,description:'Arroz tipo 1'}]:[],total:1};if(u.pathname.endsWith('/itens'))return [{numeroItem:1,descricao:'Arroz tipo 1',unidadeMedida:'EMBALAGEM',catalogoCodigoItem:458904,materialOuServico:'M'}];if(u.pathname.includes('/modulo-pesquisa-preco/'))return {resultado:liveShapeRows(),totalRegistros:5};throw Error('unexpected '+url)};
 const d=await priceQuery(42,new URLSearchParams({mode:'auto',description:'Arroz tipo 1',unit:'KG'}),mock);assert.equal(d.complete,true);assert.equal(d.source_group,'compras');assert.ok(calls.some(x=>x.includes('modulo-pesquisa-preco')));
});
test('catalog pagination excludes already collected purchases without mixing source families',async()=>{
 const first=liveShapeRows()[0],p=new URLSearchParams({mode:'auto',description:'Arroz tipo 1',unit:'KG',code:'458904',type:'material',source_lock:'compras',limit:'2',catalog_page:'2',exclude:'compras:'+first.idCompraItem.slice(0,-5)});
 const d=await priceQuery(42,p,async url=>{assert.equal(new URL(url).searchParams.get('pagina'),'2');return {resultado:liveShapeRows(),totalRegistros:105}});assert.equal(d.complete,true);assert.deepEqual(d.rows.map(r=>r.price),[4.02,4.03]);assert.equal(d.next_catalog_page,3);
});

test('instrument basket uses contracted unit price, not award or global contract amount',async()=>{
 const year=new Date().getUTCFullYear(),cnpj='12345678000199',purchase=n=>cnpj+'-1-'+String(n).padStart(6,'0')+'/'+year,contract=n=>cnpj+'-2-'+String(n).padStart(6,'0')+'/'+year;
 const calls=[];const mock=async url=>{calls.push(url);const u=new URL(url);if(u.pathname==='/api/search/')return {total:3,items:[1,2,3].map(n=>({document_type:'contrato',numero_controle_pncp:contract(n),numero_contratacao:purchase(n),description:'Arroz tipo 1',uf:'RN',data_publicacao_pncp:day()}))};if(u.pathname.includes('consultarContratosItem_Id')){const id=u.searchParams.get('codigo'),n=Number(id.split('-')[2].split('/')[0]);return {resultado:[{numeroControlePncpContrato:id,numeroControlePncpCompra:purchase(n),contratoExcluido:false,contratoItemExcluido:false,numeroItem:'1',codigoItem:458904,descricaoIitem:'Arroz tipo 1',valorUnitarioItem:4+n/10,quantidadeItem:100,valorTotalItem:400+n*10,valorGlobal:999999}]}}if(u.pathname.endsWith('/itens/1'))return {numeroItem:1,descricao:'Arroz tipo 1',catalogoCodigoItem:'458904',unidadeMedida:'KG',valorUnitarioEstimado:999};const n=Number(u.pathname.split('/').at(-1));if(u.pathname.includes('/contratos/'))return {numeroControlePNCP:contract(n),numeroControlePncpCompra:purchase(n),dataAssinatura:day(),unidadeOrgao:{ufSigla:'RN'},orgaoEntidade:{razaoSocial:'Órgão QA '+n},valorGlobal:999999};throw Error('unexpected '+url)};
 const r=await priceQuery(42,new URLSearchParams({mode:'auto',evidence:'instrument',kind:'contrato',description:'Arroz tipo 1',unit:'KG',q:'arroz'}),mock);
 assert.equal(r.complete,true);assert.deepEqual(r.rows.map(x=>x.price),[4.1,4.2,4.3]);assert.equal(new Set(r.rows.map(x=>x.instrument_id)).size,3);assert.ok(r.rows.every(x=>x.instrument_kind==='contrato'&&x.instrument_url.includes('/contratos/')));assert.ok(!calls.some(x=>x.endsWith('/resultados')));
 const report=buildPriceReport(42,{...body(r.rows.map(x=>x.token),'KG'),items:[{description:'Arroz tipo 1',unit:'KG',quantity:100,tokens:r.rows.map(x=>x.token)}]});const book=new ExcelJS.Workbook();await book.xlsx.load(await priceExcel(report));assert.equal(book.getWorksheet('Cesta de três preços').getCell('D2').value,4.1);assert.equal(book.getWorksheet('Cesta de três preços').getCell('E2').value,contract(1));assert.equal(book.getWorksheet('Referências').getCell('R2').value,contract(1));assert.equal((await pricePdf(report)).subarray(0,5).toString(),'%PDF-');
});
test('instrument basket rejects award substitution and uses actual registered prices from three distinct atas',async()=>{
 const year=new Date().getUTCFullYear(),cnpj='12345678000199',purchase=n=>cnpj+'-1-'+String(n).padStart(6,'0')+'/'+year,ata=n=>purchase(n)+'-000001';
 const mock=async url=>{const u=new URL(url),p=u.pathname;if(p==='/api/search/')return {total:3,items:[1,2,3].map(n=>({document_type:'ata',numero_controle_pncp:ata(n),description:'Arroz tipo 1',uf:'RN',data_publicacao_pncp:day()}))};if(p.includes('consultarARPItem_Id')){const id=u.searchParams.get('numeroControlePncpAta'),n=Number(id.split('-')[2].split('/')[0]);return {resultado:[{numeroControlePncpAta:id,numeroItem:'1',itemExcluido:false,classificacaoFornecedor:'1',descricaoItem:'Arroz tipo 1',codigoItem:458904,valorUnitario:5+n/10,quantidadeHomologadaVencedor:100,dataAssinatura:day()}]}}const n=Number(p.match(/compras\/\d{4}\/(\d+)/)?.[1]);if(p.endsWith('/atas/1'))return {numeroControlePNCP:ata(n),cancelado:false,unidadeOrgao:{ufSigla:'RN'},dataVigenciaInicio:day()};if(p.endsWith('/itens/1'))return {numeroItem:1,descricao:'Arroz tipo 1',unidadeMedida:'KG',catalogoCodigoItem:458904};throw Error('unexpected '+url)};
 const r=await priceQuery(42,new URLSearchParams({mode:'auto',evidence:'instrument',kind:'ata',description:'Arroz tipo 1',unit:'KG'}),mock);assert.equal(r.complete,true);assert.deepEqual(r.rows.map(x=>x.price),[5.1,5.2,5.3]);assert.ok(r.rows.every(x=>x.instrument_kind==='ata'));
 const empty=await priceQuery(42,new URLSearchParams({mode:'auto',evidence:'instrument',kind:'contrato',description:'Arroz tipo 1',unit:'KG'}),async url=>{assert.match(url,/api\/search/);return {total:0,items:[]}});assert.equal(empty.complete,false);assert.deepEqual(empty.rows,[]);
});
test('contract item with incompatible unit or missing signature never becomes a reference',async()=>{
 const id='12345678000199-2-000001/2026',purchase='12345678000199-1-000001/2026';
 const mock=async url=>url.includes('consultarContratosItem_Id')?{resultado:[{numeroControlePncpContrato:id,numeroControlePncpCompra:purchase,contratoExcluido:false,contratoItemExcluido:false,numeroItem:'1',descricaoIitem:'Arroz tipo 1',valorUnitarioItem:8,quantidadeItem:5}]}:url.endsWith('/itens/1')?{numeroItem:1,descricao:'Arroz tipo 1',unidadeMedida:'PACOTE'}:{numeroControlePNCP:id,numeroControlePncpCompra:purchase};
 const r=await priceQuery(42,new URLSearchParams({mode:'contract-prices',instrument:id,term:'arroz',unit:'KG'}),mock);assert.equal(r.rows.length,0);
});

test('catalogue discovery retrieves ata instrument despite generic titles',async()=>{
 const year=new Date().getUTCFullYear(),cnpj='12345678000199',id=cnpj+'-1-000001/'+year+'-000001';
 const row={numeroControlePncpAta:id,numeroItem:'1',itemExcluido:false,classificacaoFornecedor:'1',descricaoItem:'Arroz tipo 1',codigoItem:458904,tipoItem:'Material',valorUnitario:4.55,quantidadeHomologadaVencedor:100,dataAssinatura:day()};
 const calls=[];const mock=async url=>{calls.push(url);const u=new URL(url);if(u.pathname==='/api/search/')return {total:0,items:[]};if(u.pathname.endsWith('/2_consultarARPItem')){assert.equal(u.searchParams.get('codigoItem'),'458904');assert.ok(u.searchParams.get('dataVigenciaInicialMin'));return {resultado:[row]}}if(u.pathname.includes('consultarARPItem_Id'))return {resultado:[row]};if(u.pathname.endsWith('/atas/1'))return {numeroControlePNCP:id,cancelado:false};if(u.pathname.endsWith('/itens/1'))return {numeroItem:1,descricao:'Arroz tipo 1',unidadeMedida:'KG',catalogoCodigoItem:458904};throw Error('unexpected '+url)};
 const d=await priceQuery(42,new URLSearchParams({mode:'auto',evidence:'instrument',kind:'ata',description:'Arroz tipo 1',unit:'KG',code:'458904',type:'material',limit:'1'}),mock);assert.equal(d.complete,true);assert.equal(d.rows[0].price,4.55);assert.equal(d.rows[0].instrument_id,id);assert.ok(calls.some(u=>u.includes('2_consultarARPItem?')));
});

test('registered item accepts a generic linked PNCP description but preserves package size and exact price',async()=>{
 const id='15461510000133-1-000062/2026-000001',purchase='15461510000133-1-000062/2026',row={numeroControlePncpAta:id,numeroControlePncpCompra:purchase,numeroItem:'00020',itemExcluido:false,classificacaoFornecedor:'001',descricaoItem:'ARROZ BENEFICIADO, TIPO AGULHINHA/BRANCO, SUBGRUPO POLIDO, CLASSE LONGO FINO, QUALIDADE TIPO 1',codigoItem:458904,valorUnitario:14.3,quantidadeHomologadaVencedor:332,dataAssinatura:day()};
 const mock=async url=>url.includes('consultarARPItem_Id')?{resultado:[row]}:url.endsWith('/atas/1')?{numeroControlePNCP:id,cancelado:false}:{numeroItem:20,descricao:'Arroz Beneficiado',unidadeMedida:'Embalagem 5,00 KG',catalogoCodigoItem:null};
 const d=await priceQuery(42,new URLSearchParams({mode:'ata-prices',control:id,item:'20'}),mock);assert.equal(d.rows.length,1);assert.equal(d.rows[0].price,14.3);assert.equal(d.rows[0].description,row.descricaoItem);assert.equal(d.rows[0].unit,'Embalagem 5,00 KG');assert.throws(()=>buildPriceReport(42,body([d.rows[0].token],'KG')),/incompatível/);
});

test('direct catalogue basket verifies three real-shape distinct atas without object discovery or refetching the ata list',async()=>{
 const year=new Date().getUTCFullYear(),cnpj='12345678000199',purchase=n=>cnpj+'-1-'+String(n).padStart(6,'0')+'/'+year,ata=n=>purchase(n)+'-000001';
 const records=[1,2,3,4].map(n=>({numeroControlePncpAta:ata(n),numeroControlePncpCompra:purchase(n),numeroItem:'1',codigoItem:458904,descricaoItem:'Arroz beneficiado branco tipo 1',itemExcluido:false,classificacaoFornecedor:'001',valorUnitario:[14.3,4.55,4,2.95][n-1],quantidadeHomologadaVencedor:100,dataAssinatura:day()}));
 const mock=async url=>{const u=new URL(url),p=u.pathname;if(p.endsWith('/2_consultarARPItem')){assert.equal(u.searchParams.get('codigoItem'),'458904');return {resultado:records,totalRegistros:4}}const n=Number(p.match(/compras\/\d{4}\/(\d+)/)?.[1]);if(p.endsWith('/atas/1'))return {numeroControlePNCP:ata(n),dataAssinatura:day(),cancelado:false};if(p.endsWith('/itens/1'))return {numeroItem:1,descricao:'Arroz beneficiado',unidadeMedida:n===1?'Embalagem 5,00 KG':'Quilograma'};throw Error('Unexpected source '+url)};
 const d=await priceQuery(42,new URLSearchParams({mode:'auto',evidence:'instrument',kind:'all',code:'458904',type:'material',description:'Arroz branco tipo 1',unit:'KG'}),mock);assert.equal(d.complete,true);assert.deepEqual(d.rows.map(r=>r.price),[4.55,4,2.95]);assert.equal(d.diagnostics.verified_instruments,4);assert.equal(new Set(d.rows.map(r=>r.instrument_id)).size,3);assert.ok(d.rows.every(r=>r.url.includes('2_consultarARPItem?')));
 const report=buildPriceReport(42,{...body(d.rows.map(r=>r.token),'KG'),method:'mean'});assert.equal(report.items[0].mean,(4.55+4+2.95)/3);const pdf=await pricePdf(report);assert.equal(pdf.subarray(0,5).toString(),'%PDF-');const book=new ExcelJS.Workbook();await book.xlsx.load(await priceExcel(report));assert.equal(book.getWorksheet('Cesta de três preços').getCell('D2').value,4.55);
});
test('catalogue suggestions are verified on the official source and never become price evidence',async()=>{
 const d=await priceQuery(42,new URLSearchParams({mode:'catalog-suggest',q:'arroz branco tipo 1'}),async url=>url.includes('catmat.com.br')?{hits:[{codigo_item:458904,descricao_item:'Arroz branco tipo 1'},{codigo_item:42,descricao_item:'Arroz branco tipo 1'},{codigo_item:55,descricao_item:'Arroz negro tipo 1'}]}:{resultado:[{codigoItem:Number(new URL(url).searchParams.get('codigoItem')),statusItem:url.includes('458904'),descricaoItem:'Arroz branco tipo 1'}]});
 assert.equal(d.rows.length,1);assert.equal(d.rows[0].code,'458904');assert.equal(d.rows[0].token,undefined);assert.ok(d.rows[0].url.includes('dadosabertos.compras.gov.br'));
});


test('instrument catalogue advances beyond initial pages and reports rejected units',async()=>{
 const year=new Date().getUTCFullYear(),cnpj='12345678000199',purchase=n=>cnpj+'-1-'+String(n).padStart(6,'0')+'/'+year,ata=n=>purchase(n)+'-000001';
 const row=n=>({numeroControlePncpAta:ata(n),numeroControlePncpCompra:purchase(n),numeroItem:'1',codigoItem:458904,descricaoItem:'Arroz branco tipo 1',itemExcluido:false,classificacaoFornecedor:'001',valorUnitario:4+n/100,quantidadeHomologadaVencedor:100,dataAssinatura:day()});
 const calls=[];const mock=async url=>{const u=new URL(url),p=u.pathname;if(p.endsWith('/2_consultarARPItem')){const page=Number(u.searchParams.get('pagina'));calls.push(page);return {resultado:page===1?[row(1)]:[row(2),row(3),row(4)],totalRegistros:30}}if(p==='/api/search/')return {total:0,items:[]};const n=Number(p.split('/compras/')[1]?.split('/')[1]);if(p.endsWith('/atas/1'))return {numeroControlePNCP:ata(n),cancelado:false};if(p.endsWith('/itens/1'))return {numeroItem:1,descricao:'Arroz branco tipo 1',unidadeMedida:n===1?'Embalagem 5 KG':'Quilograma',catalogoCodigoItem:458904};throw Error('Unexpected '+url)};
 const base={mode:'auto',evidence:'instrument',kind:'ata',code:'458904',type:'material',description:'Arroz branco tipo 1',unit:'KG'};
 const a=await priceQuery(42,new URLSearchParams(base),mock);assert.equal(a.rows.length,0);assert.ok(a.diagnostics.unit_rejected>=1);assert.equal(a.next_cursor,200);
 const b=await priceQuery(42,new URLSearchParams({...base,cursor:'200'}),mock);assert.equal(b.next_cursor,300);
 const c=await priceQuery(42,new URLSearchParams({...base,cursor:'1300'}),mock);assert.equal(c.complete,true);assert.equal(new Set(c.rows.map(r=>r.instrument_id)).size,3);assert.ok(calls.includes(2));
});

test('official prices use PNCP backend only for transient detail failures',async()=>{
 const calls=[];const detail='https://pncp.gov.br/api/pncp/v1/orgaos/12345678000199/compras/2026/1/itens/1';
 const clients={pncp:{get:async url=>{calls.push(url);throw Object.assign(Error('gateway unavailable'),{status:503})}},backend:{get:async url=>{calls.push(url);return {body:{numeroItem:1}}}},federal:{get:async()=>({body:{resultado:[]}})}};
 assert.deepEqual(await officialPriceGet(detail,clients),{numeroItem:1});assert.equal(calls.length,2);assert.match(calls[1],/pncp-api/);
 clients.pncp.get=async()=>{throw Object.assign(Error('rate limit'),{status:429})};await assert.rejects(officialPriceGet(detail,clients),/rate limit/);assert.equal(calls.length,2);
});
