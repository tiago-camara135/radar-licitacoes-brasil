import test from 'node:test';
import assert from 'node:assert/strict';
import {collectArchivePrices} from '../radar-price-archive-v1.mjs';
test('official archive joins exact purchase, item and catalogue, rejects duplicate purchase and wrong unit',async()=>{
 const now=new Date().toISOString().slice(0,10),year=now.slice(0,4),p=n=>'12345678000199-1-'+String(n).padStart(6,'0')+'/'+year,a=n=>p(n)+'-000001';
 const arp=(n,extra={})=>({numero_controle_pncp_ata:a(n),numero_controle_pncp_compra:p(n),numero_item:'00001',codigo_item:'458904',descricao_item:'Arroz beneficiado branco tipo 1',data_assinatura:now,valor_unitario:'4.20',quantidade_homologada_vencedor:'100',valor_total:'420',item_excluido:'False',data_hora_exclusao:'',classificacao_fornecedor:'001',percentual_maior_desconto:'0.00000000',...extra});
 const h=(n,extra={})=>({numero_controle_pncp_ata:a(n),numero_controle_pncp_compra:p(n),ata_excluido:'False',data_hora_exclusao:'',ativo_inativo_log_sys:'Ativo',status_ata:'Ata de Registro de Preços',data_assinatura:now,nome_orgao:'QA',...extra});
 const i=(n,u='Quilograma',extra={})=>({numero_controle_pncp_compra:p(n),numero_item_pncp:'1',cod_item_catalogo:'458904',descricao_resumida:'Arroz branco tipo 1',unidade_medida:u,...extra});
 const scan=async(path,required,visit)=>{const rows=path.includes('atas_itens')?[arp(1),arp(2),arp(3),arp(4),arp(5),arp(6),arp(7),arp(8,{item_excluido:'True'}),arp(9,{valor_total:'999'})]:path.includes('/atas_')?[1,2,3,4,5,6,7,8,9].map(n=>h(n,n===6?{ata_excluido:'True'}:{})):[i(1),i(2),i(3),i(4,'Embalagem 5 KG'),i(5,'Quilograma',{cod_item_catalogo:'999'}),i(6),i(7),i(7,'Pacote'),i(8),i(9)];for(const row of rows)visit(row)};
 const r=await collectArchivePrices({description:'Arroz branco tipo 1',requestedUnit:'KG',catalog:'458904',now,scan});
 assert.deepEqual(r.rows.map(x=>x.instrument_id),[a(1),a(2),a(3)]);assert.ok(r.rows.every(x=>x.price===4.2&&x.evidence_urls.length===2&&x.url.includes('repositorio.dados.gov.br')));
});
