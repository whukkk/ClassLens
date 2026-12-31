'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'), os=require('node:os'), http=require('node:http'), {spawn}=require('node:child_process');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-004-http-')), ready=path.join(root,'ready.json'), wait=ms=>new Promise(r=>setTimeout(r,ms));
let proc,base;
async function chunked(route,segments,headers={}){
  return new Promise(resolve=>{
    const req=http.request(base+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',...headers},timeout:12000},res=>{
      const chunks=[];res.on('data',d=>chunks.push(d));res.on('end',()=>{let payload;try{payload=JSON.parse(Buffer.concat(chunks).toString())}catch{}resolve({status:res.statusCode,payload});});
    });
    req.on('error',e=>resolve({status:0,error:e.code||e.message}));req.on('timeout',()=>req.destroy(new Error('timeout')));
    (async()=>{try{for(const segment of segments){if(req.destroyed)break;await new Promise((r,j)=>req.write(segment,e=>e?j(e):r()));}if(!req.destroyed)req.end();}catch(e){resolve({status:0,error:e.code||e.message})}})();
  });
}
(async()=>{try{
 proc=spawn(process.execPath,[path.join(__dirname,'../server/server.cjs'),'--data-dir',path.join(root,'data'),'--port','0','--ready-file',ready],{stdio:['pipe','ignore','pipe'],windowsHide:true});
 let stderr='';proc.stderr.on('data',d=>stderr+=d);
 for(let i=0;i<200;i++){if(proc.exitCode!==null)throw Error('backend exited: '+stderr);if(fs.existsSync(ready)){base=JSON.parse(fs.readFileSync(ready,'utf8')).url;break}await wait(100)}
 assert(base);
 const over=await chunked('/api/auth/login',Array.from({length:18},()=>Buffer.alloc(64*1024,'x')));
 console.log('chunked oversize',JSON.stringify(over));assert.equal(over.status,413,'chunked oversized request must produce handled 413, not reset the TCP connection');assert.equal(over.payload?.code,'BODY_TOO_LARGE');
 const exact=await chunked('/api/auth/login',[Buffer.from('{"username":"') ,Buffer.from('none","password":"bad"}')]);
 console.log('next chunked',JSON.stringify(exact));assert.notEqual(exact.status,0);assert.notEqual(exact.status,500);
 const oversizedDeclared=await fetch(base+'/api/auth/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:'x'.repeat(1024*1024+1),signal:AbortSignal.timeout(12000)}); assert.equal(oversizedDeclared.status,413);assert.equal((await oversizedDeclared.json()).code,'BODY_TOO_LARGE');
 const setup=await fetch(base+'/api/auth/setup',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({username:'http_fixture_admin',displayName:'Fixture Admin',organization:'Fixture School',classNames:['Fixture A'],password:'fixture-password-http',confirmPassword:'fixture-password-http'})}); assert.equal(setup.status,200);const cookie=setup.headers.get('set-cookie').split(';')[0];
 for(let i=0;i<8;i++){ const large=await fetch(base+'/api/ai/attachments/prepare',{method:'POST',headers:{Origin:base,'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({unused:'x'.repeat(2*1024*1024)}),signal:AbortSignal.timeout(12000)});assert.equal(large.status,413);assert.equal((await large.json()).code,'BODY_TOO_LARGE'); }
 console.log('PASS: 8 authenticated oversized attachment uploads returned complete 413 JSON without TCP reset');
 const h=await fetch(base+'/api/health');assert.equal(h.status,200);assert.equal((await h.json()).ok,true);
 console.log('PASS: chunked and declared body limits, service healthy after rejection');
 }catch(e){console.error(e);process.exitCode=1}finally{if(proc&&proc.exitCode===null){proc.stdin.end('shutdown\n');await Promise.race([new Promise(r=>proc.once('exit',r)),wait(7000)]);if(proc.exitCode===null)proc.kill();}}})();