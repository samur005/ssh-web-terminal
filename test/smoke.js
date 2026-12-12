'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,createHash}=require('node:crypto');
const {mkdtempSync,writeFileSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {Server,utils}=require('ssh2');
const WS=require('ws');
const origin='https://ssh.example.test', token='fixture-token-for-tests-only-not-a-real-secret';
// ssh2 accepts an OpenSSH or PEM RSA private key. Use a throwaway RSA fixture.
const rsa=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1'});
const fp='SHA256:'+createHash('sha256').update(utils.parseKey(rsa).getPublicSSH()).digest('base64').replace(/=+$/,'');
const tmp=mkdtempSync(join(tmpdir(),'abs-terminal-'));let child, ssh, peer;
async function ready() {
  for(let i=0;i<80;i++){try{const r=await fetch('http://127.0.0.1:8080/hosts');if(r.status===401)return;}catch{}
    await new Promise(r=>setTimeout(r,50));
  }
  throw Error('HTTP did not start');
}
async function run(){
  ssh=new Server({hostKeys:[rsa]},client=>{
    peer=client;
    client.on('authentication',ctx=>ctx.method==='password' && ctx.username==='fixture' && ctx.password==='fixture-only'?ctx.accept():ctx.reject(['password']));
    client.on('error',()=>{});
    client.on('ready',()=>client.on('session',accept=>{
      const session=accept();
      session.on('pty',accept=>accept());
      session.on('shell',accept=>{const stream=accept();stream.on('data',data=>stream.write(data));});
    }));
  });
  const bind=once(ssh,'listening');ssh.listen(0,'127.0.0.1');await bind;
  const port=ssh.address().port, h={id:'local',host:'127.0.0.1',port,user:'fixture',fingerprint:fp};
  const hosts=join(tmp,'hosts.json');writeFileSync(hosts,JSON.stringify([h,{...h,id:'bad',fingerprint:'SHA256:'+'x'.repeat(43)}]));
  child=spawn(process.execPath,['server.js'],{env:{...process.env,PANEL_TOKEN:token,PANEL_ORIGIN:origin,HOSTS_FILE:hosts},stdio:'inherit'});
  await ready();
  let r=await fetch('http://127.0.0.1:8080/login',{method:'POST',headers:{Origin:'https://untrusted.test'},body:JSON.stringify({token})});assert.equal(r.status,403);
  r=await fetch('http://127.0.0.1:8080/login',{method:'POST',headers:{Origin:origin},body:JSON.stringify({token})});assert.equal(r.status,200);
  const cookie=r.headers.get('set-cookie').split(';')[0];
  r=await fetch('http://127.0.0.1:8080/hosts',{headers:{cookie}});assert.equal(r.status,200);assert.equal((await r.json()).length,2);
  const deny=new WS('ws://127.0.0.1:8080/ssh',{origin:'https://untrusted.test',headers:{Cookie:cookie}});const [denied]=await once(deny,'error');assert.match(denied.message,/403/);
  async function check(id,expected){
    const ws=new WS('ws://127.0.0.1:8080/ssh',{origin,headers:{Cookie:cookie}});
    try{
      await once(ws,'open');
      const first=once(ws,'message');
      ws.send(JSON.stringify({type:'connect',id,method:'password',secret:'fixture-only',cols:80,rows:24}));
      const [msg]=await first;const received=JSON.parse(msg.toString());assert.equal(received.type,expected);
      if(expected==='ready'){
        const data=once(ws,'message');
        ws.send(JSON.stringify({type:'input',data:'probe'}));
        const [raw,binary]=await data;assert(binary);assert.equal(raw.toString(),'probe');
      }else if(id==='bad')assert.match(received.message,/Ключ хоста/);
    }finally{ws.terminate();}
  }
  await check('missing','end');await check('bad','end');await check('local','ready');
  r=await fetch('http://127.0.0.1:8080/logout',{method:'POST',headers:{Origin:origin,Cookie:cookie}});assert.equal(r.status,200);
  r=await fetch('http://127.0.0.1:8080/hosts',{headers:{Cookie:cookie}});assert.equal(r.status,401);
  console.log('PASS: HTTP login/logout, Origin, SSH allowlist, host key pinning, interactive SSH round trip');
}
const timeout=setTimeout(()=>{console.error('Smoke test timed out');process.exitCode=1;cleanup();},10000);
function cleanup(){clearTimeout(timeout);child?.kill();peer?.end();ssh?.close();rmSync(tmp,{force:true,recursive:true});}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(cleanup);
