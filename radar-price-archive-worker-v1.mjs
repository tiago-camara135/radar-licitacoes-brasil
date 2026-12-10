import {parentPort,workerData} from 'node:worker_threads';
import {collectArchivePrices} from './radar-price-archive-v1.mjs';
try{
 const value=await collectArchivePrices({...workerData,onProgress:value=>parentPort.postMessage({type:'progress',value})});
 parentPort.postMessage({type:'result',value});
}catch(e){parentPort.postMessage({type:'error',name:e?.name||'ArchiveError'})}
