'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {openServers,isPublicIP}=require('../managed-servers');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const WS=require('ws');
const {generateKeyPairSync}=require('node:crypto');
const {Server,utils}=require('ssh2');
const d=fs.mkdtempSync(path.join(os.tmpdir(),'panel-auth-'));
const token='only-for-fixture-setup-very-long-access-code', origin='https://ssh.example.test';
const file=path.join(d,'account.json'), managedFile=path.join(d,'managed-servers.json'), key='ab'.repeat(32);
fs.writeFileSync(path.join(d,'hosts.json'),JSON.stringify([{id:'local',host:'127.0.0.1',user:'fixture',port:22,fingerprint:'SHA256:'+'x'.repeat(43)}]));
const passphrase='key fixture only';
const privateKey=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1',cipher:'aes-256-cbc',passphrase});
const clientKey=utils.parseKey(privateKey,passphrase);
const hostPem=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1'});
const hostFP='SHA256:'+require('node:crypto').createHash('sha256').update(utils.parseKey(hostPem).getPublicSSH()).digest('base64').replace(/=+$/,'');
const ssh=new Server({hostKeys:[hostPem]},client=>{
  client.on('error',()=>{});
  client.on('authentication',ctx=>{
    if(ctx.method==='publickey'&&ctx.username==='root'&&ctx.key.data.equals(clientKey.getPublicSSH())&&
      (!ctx.signature||clientKey.verify(ctx.blob,ctx.signature,ctx.hashAlgo)===true))ctx.accept();
    else ctx.reject();
  });
  client.on('ready',()=>client.on('session',accept=>{
    const session=accept();
    session.on('pty',a=>a());
    session.on('shell',a=>a());
  }));
});
let server;
const call=(route,{cookie='',body,src=origin,method=body===undefined?'GET':'POST'}={})=>fetch('http://127.0.0.1:8080'+route,{
  method,headers:{Origin:src,Cookie:cookie,'Content-Type':'application/json'},
  body:body===undefined?undefined:JSON.stringify(body)});
const cookieOf=r=>r.headers.get('set-cookie').split(';')[0];
async function start(){
  server=spawn(process.execPath,['--require',path.join(d,'local-only.cjs'),'server.js'],{env:{...process.env,PANEL_TOKEN:token,PANEL_SSH_STORAGE_KEY:key,PANEL_ORIGIN:origin,HOSTS_FILE:path.join(d,'hosts.json'),PROFILES_FILE:path.join(d,'profiles.json')},stdio:'inherit'});
  for(let i=0;i<80;i++){try{if((await call('/auth-state')).ok)return;}catch{}await new Promise(r=>setTimeout(r,50));}
  throw Error('Panel did not start');
}
async function stop(){if(server?.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}}
(async()=>{
  for(const ip of ['127.0.0.1','169.254.169.254','10.0.0.1','100.64.0.1','::1','::ffff:8.8.8.8','fc00::1','2001:db8::1','example.com'])assert.equal(isPublicIP(ip),false,ip);
  for(const ip of ['8.8.4.4','2606:4700:4700::1111'])assert.equal(isPublicIP(ip),true,ip);
  const listen=once(ssh,'listening');ssh.listen(0,'127.0.0.1');await listen;
  const ssh2=JSON.stringify(require.resolve('ssh2'));
  fs.writeFileSync(path.join(d,'local-only.cjs'),`const {Client}=require(${ssh2});const connect=Client.prototype.connect;Client.prototype.connect=function(o){if(o.host==='8.8.4.4')o={...o,host:'127.0.0.1'};return connect.call(this,o);};`);
  await start();
  assert.deepEqual(await (await call('/auth-state')).json(),{configured:false});
  assert.equal((await call('/login',{body:{username:'admin',password:'admin'}})).status,401);
  const a=await call('/login',{body:{username:'admin',password:token}});assert.equal(a.status,200);
  const old=cookieOf(a);
  const host={name:'Мой SSH',host:'8.8.4.4',port:22,user:'root',fingerprint:'SHA256:'+'x'.repeat(43),savePassword:true,password:'fixture-only-ssh-password'};
  assert.equal((await call('/managed-servers',{body:host})).status,401);
  assert.equal((await call('/managed-servers',{cookie:old,body:host})).status,403);
  const ws=new WS('ws://127.0.0.1:8080/ssh',{origin,headers:{Cookie:old}});
  await once(ws,'open');const closed=once(ws,'close');
  const p='Strong fixture passphrase 65!';
  assert.equal((await call('/account',{body:{username:'admin',current:token,password:p}})).status,401);
  assert.equal((await call('/account',{cookie:old,body:{username:'admin',current:token,password:p},src:'https://invalid.example'})).status,403);
  assert.equal((await call('/account',{cookie:old,body:{username:'admin',current:token,password:'admin'}})).status,400);
  const saved=await call('/account',{cookie:old,body:{username:'admin',current:token,password:p}});
  assert.equal(saved.status,200);await closed;
  assert.equal((await call('/hosts',{cookie:old})).status,401);
  const fresh=cookieOf(saved);
  assert.equal((await call('/hosts',{cookie:fresh})).status,200);
  assert.equal((await call('/login',{body:{token}})).status,401);
  assert.equal((await call('/login',{body:{username:'admin',password:token}})).status,401);
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  assert(!fs.readFileSync(file,'utf8').includes(p));
  await stop();await start();
  assert.deepEqual(await (await call('/auth-state')).json(),{configured:true});
  assert.equal((await call('/login',{body:{token}})).status,401);
  const signed=await call('/login',{body:{username:'admin',password:p}});assert.equal(signed.status,200);
  const authCookie=cookieOf(signed);
  const savedAttempt=new WS('ws://127.0.0.1:8080/ssh',{origin,headers:{Cookie:authCookie}});
  try{
    await once(savedAttempt,'open');
    const result=once(savedAttempt,'message');
    savedAttempt.send(JSON.stringify({type:'connect',id:'local',method:'saved',jumps:[]}));
    const [frame]=await result;
    assert.deepEqual(JSON.parse(frame.toString()),{type:'end',message:'Для этого сервера нет сохранённого пароля.',retry:false});
  }finally{savedAttempt.close();}
  assert.equal((await call('/hosts',{cookie:authCookie})).status,200);

  assert.equal((await call('/managed-servers/check-key',{cookie:authCookie,body:{host:'127.0.0.1',port:22}})).status,400);
  assert.equal((await call('/managed-servers/check-key',{cookie:authCookie,body:{host:'8.8.4.4',port:22},src:'https://untrusted.test'})).status,403);
  const create=(body,src)=>call('/managed-servers',{cookie:authCookie,body,src});
  assert.equal((await create({...host,host:'169.254.169.254'})).status,400);
  assert.equal((await create(host,'https://untrusted.test')).status,403);
  const h=await create(host);
  assert.equal(h.status,201);
  const added=await h.json();assert.equal(added.savedPassword,true);
  const mRoute='/managed-servers/'+added.id;
  const reveal=mRoute+'/reveal-password';
  assert.equal((await call(reveal,{body:{current:p}})).status,401);
  assert.equal((await call(reveal,{cookie:authCookie,src:'https://other.invalid',body:{current:p}})).status,403);
  const wrong=await call(reveal,{cookie:authCookie,body:{current:'wrong'}});
  assert.equal(wrong.status,401);assert.equal((await wrong.json()).password,undefined);
  const shown=await call(reveal,{cookie:authCookie,body:{current:p}});
  assert.equal(shown.headers.get('cache-control'),'no-store');assert.deepEqual(await shown.json(),{password:host.password});
  let keyProfile={name:'Key only',host:host.host,port:ssh.address().port,user:host.user,fingerprint:hostFP,authMethod:'key',saveKey:true,privateKey,passphrase};
  assert.equal((await create({...keyProfile,passphrase:'wrong'})).status,400);
  const keyCreated=await create(keyProfile);assert.equal(keyCreated.status,201);
  const keyRecord=await keyCreated.json();assert.equal(keyRecord.savedKey,true);assert.equal(keyRecord.privateKey,undefined);
  assert.doesNotMatch(fs.readFileSync(managedFile,'utf8'),/BEGIN RSA PRIVATE KEY|key fixture only/);
  assert.deepEqual(openServers(managedFile,key).privateKey(keyRecord.id),{privateKey,passphrase});
  const keyWS=new WS('ws://127.0.0.1:8080/ssh',{origin,headers:{Cookie:authCookie}});
  try{
    await once(keyWS,'open');const result=once(keyWS,'message');
    keyWS.send(JSON.stringify({type:'connect',id:keyRecord.id,method:'saved-key',jumps:[]}));
    assert.equal(JSON.parse((await result)[0].toString()).type,'ready');
  }finally{keyWS.terminate();}
  const keyRoute='/managed-servers/'+keyRecord.id;
  assert.equal((await call(keyRoute,{method:'PUT',cookie:authCookie,body:{...keyProfile,user:'different',privateKey:undefined,passphrase:undefined}})).status,400);
  const cleared=await call(keyRoute,{method:'PUT',cookie:authCookie,body:{...keyProfile,saveKey:false,privateKey:undefined,passphrase:undefined}});
  assert.equal((await cleared.json()).savedKey,false);
  const get=await call(mRoute,{cookie:authCookie});
  assert.equal(get.status,200);assert(!JSON.stringify(await get.json()).includes(host.password));
  assert.equal(fs.statSync(managedFile).mode&0o777,0o600);
  assert(!fs.readFileSync(managedFile,'utf8').includes(host.password));
  assert.equal(openServers(managedFile,key).password(added.id),host.password);
  assert.throws(()=>openServers(managedFile,'cd'.repeat(32)),/Unable to verify/);
  const change=(body)=>call(mRoute,{cookie:authCookie,method:'PUT',body});
  assert.equal((await change({...host,port:23,password:''})).status,400);
  assert.equal((await change({...host,name:'Другое имя',password:''})).status,200);
  assert.equal(openServers(managedFile,key).password(added.id),host.password);
  assert.equal((await change({...host,password:'',savePassword:false})).status,200);
  assert.equal(openServers(managedFile,key).password(added.id),null);
  const del=await call(mRoute,{cookie:authCookie,method:'DELETE'});assert.equal(del.status,200);
  assert.equal((await call(mRoute,{cookie:authCookie})).status,404);
  const replacement='Another fixture passphrase 94?';
  assert.equal((await call('/account',{cookie:cookieOf(signed),body:{username:'vadim',current:'wrong',password:replacement}})).status,401);
  assert.equal((await call('/account',{cookie:cookieOf(signed),body:{username:'vadim',current:p,password:replacement}})).status,200);
  assert.equal((await call('/login',{body:{username:'admin',password:p}})).status,401);
  assert.equal((await call('/login',{body:{username:'vadim',password:replacement}})).status,200);
  console.log('account migration, rotation, session invalidation and restart: passed');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{await stop();ssh.close();fs.rmSync(d,{recursive:true,force:true});});
