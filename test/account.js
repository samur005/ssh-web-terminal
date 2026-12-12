'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const WS=require('ws');
const d=fs.mkdtempSync(path.join(os.tmpdir(),'panel-auth-'));
const token='only-for-fixture-setup-very-long-access-code', origin='https://ssh.example.test';
const file=path.join(d,'account.json');
fs.writeFileSync(path.join(d,'hosts.json'),JSON.stringify([{id:'local',host:'127.0.0.1',user:'fixture',port:22,fingerprint:'SHA256:'+'x'.repeat(43)}]));
let server;
const call=(route,{cookie='',body,src=origin}={})=>fetch('http://127.0.0.1:8080'+route,{
  method:body===undefined?'GET':'POST',headers:{Origin:src,Cookie:cookie,'Content-Type':'application/json'},
  body:body===undefined?undefined:JSON.stringify(body)});
const cookieOf=r=>r.headers.get('set-cookie').split(';')[0];
async function start(){
  server=spawn(process.execPath,['server.js'],{env:{...process.env,PANEL_TOKEN:token,PANEL_ORIGIN:origin,HOSTS_FILE:path.join(d,'hosts.json'),PROFILES_FILE:path.join(d,'profiles.json')},stdio:'inherit'});
  for(let i=0;i<80;i++){try{if((await call('/auth-state')).ok)return;}catch{}await new Promise(r=>setTimeout(r,50));}
  throw Error('Panel did not start');
}
async function stop(){if(server?.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}}
(async()=>{
  await start();
  assert.deepEqual(await (await call('/auth-state')).json(),{configured:false});
  assert.equal((await call('/login',{body:{username:'admin',password:'admin'}})).status,401);
  const a=await call('/login',{body:{username:'admin',password:token}});assert.equal(a.status,200);
  const old=cookieOf(a);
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
  const replacement='Another fixture passphrase 94?';
  assert.equal((await call('/account',{cookie:cookieOf(signed),body:{username:'vadim',current:'wrong',password:replacement}})).status,401);
  assert.equal((await call('/account',{cookie:cookieOf(signed),body:{username:'vadim',current:p,password:replacement}})).status,200);
  assert.equal((await call('/login',{body:{username:'admin',password:p}})).status,401);
  assert.equal((await call('/login',{body:{username:'vadim',password:replacement}})).status,200);
  console.log('account migration, rotation, session invalidation and restart: passed');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{await stop();fs.rmSync(d,{recursive:true,force:true});});
