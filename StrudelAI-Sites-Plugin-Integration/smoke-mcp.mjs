// Node 22+. Read-only MCP tool discovery; no project access or pairing.
import { readFile } from 'node:fs/promises';
const url = new URL(process.argv[2] || 'https://strudelai.uset182.chatgpt.site/api/studio/v1/mcp');
if (url.protocol !== 'https:') throw Error('HTTPS required');
const expected = JSON.parse(await readFile(new URL('./expected-tools.json', import.meta.url),'utf8')).tools;
let session, version='2025-03-26';
async function send(method,params,id) {
 const headers={'Content-Type':'application/json','Accept':'application/json, text/event-stream','MCP-Protocol-Version':version};
 if(session) headers['Mcp-Session-Id']=session;
 const r=await fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',...(id===undefined?{}:{id}),method,params}),signal:AbortSignal.timeout(12000),redirect:'error'});
 session=r.headers.get('mcp-session-id')||session;
 if(!r.ok) throw Error(`${method}: HTTP ${r.status}`);
 if(id===undefined) return;
 let result;
 if((r.headers.get('content-type')||'').includes('text/event-stream')){
  const reader=r.body.getReader(), dec=new TextDecoder(); let buffer='';
  try{while(true){const {done,value}=await reader.read(); if(done)break; buffer+=dec.decode(value,{stream:true}); const events=buffer.split(/\r?\n\r?\n/); buffer=events.pop(); for(const e of events){const data=e.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).join('\n'); if(data){const m=JSON.parse(data);if(m.id===id){result=m;break;}}} if(result)break;}} finally {await reader.cancel().catch(()=>{});}
 }else result=await r.json();
 if(!result||result.id!==id||result.error) throw Error(`${method}: invalid or error RPC response`);
 return result.result;
}
try{
 const init=await send('initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'strudel-sites-smoke',version:'0.1.0'}},1);
 version=init.protocolVersion||version;
 await send('notifications/initialized',{});
 let cursor, names=[]; let id=2;
 do{const page=await send('tools/list',cursor?{cursor}:{},id++);names.push(...page.tools.map(t=>t.name));cursor=page.nextCursor;if(id>30)throw Error('Too many tool pages');}while(cursor);
 const missing=expected.filter(t=>!names.includes(t));
 console.log(JSON.stringify({server:init.serverInfo,tools:names,missing,ok:missing.length===0},null,2));
 if(missing.length)process.exitCode=1;
}catch(e){console.error('MCP probe failed:',e.message);process.exitCode=1;}
finally{if(session)await fetch(url,{method:'DELETE',headers:{'Mcp-Session-Id':session,'MCP-Protocol-Version':version},signal:AbortSignal.timeout(4000),redirect:'error'}).catch(()=>{});}
