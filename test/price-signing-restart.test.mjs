import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('../',import.meta.url));
const env={...process.env,PRICE_SIGNING_SECRET:'isolated-ci-price-signing-secret-no-production'};
const run=(code,args=[])=>{const p=spawnSync(process.execPath,['--input-type=module','-e',code,...args],{cwd,env,encoding:'utf8',timeout:15000});assert.equal(p.status,0,p.stderr);return p.stdout.trim()};
test('verified price references survive process restart, reject other accounts and tampering',()=>{
 const token=run("import {__priceTest as t} from './radar-prices-v1.mjs'; console.log(t.pack('qa-user',{key:'qa',price:4.2}));");
 assert.equal(run("import {__priceTest as t} from './radar-prices-v1.mjs'; console.log(t.unpack('qa-user',process.argv[1]).price);",[token]),'4.2');
 const invalid=run("import {__priceTest as t} from './radar-prices-v1.mjs'; let n=0;for(const [u,v] of [['other',process.argv[1]],['qa-user','X'+process.argv[1]]])try{t.unpack(u,v)}catch{n++}console.log(n);",[token]);
 assert.equal(invalid,'2');
});
