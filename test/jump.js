'use strict';

const assert=require('node:assert/strict');
const net=require('node:net');
const {generateKeyPairSync}=require('node:crypto');
const {once}=require('node:events');
const {Server,Client,utils}=require('ssh2');
const {routeFor,parseJumpAuth,fingerprint,verifyHost,connectJumps}=require('../ssh-route');

const key=()=>generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1'});
const clientSet=new Set(), peers=new Set(), forwarded=new Set();
let jump, final, targetPort;
const options={Client,clients:clientSet,active:()=>true,onLost:()=>{}};
async function bind(k,password,router){
  const server=new Server({hostKeys:[k]},client=>{
    peers.add(client);client.on('error',()=>{});client.on('close',()=>peers.delete(client));
    client.on('authentication',ctx=>ctx.username==='fixture'&&ctx.method==='password'&&ctx.password===password?ctx.accept():ctx.reject(['password']));
    client.on('ready',()=>{
      if(router)client.on('tcpip',(accept,reject,info)=>{
        if(info.destIP!=='127.0.0.1'||info.destPort!==targetPort)return reject();
        const tcp=net.createConnection(targetPort,info.destIP);
        forwarded.add(tcp);tcp.on('close',()=>forwarded.delete(tcp));
        tcp.once('error',()=>reject());
        tcp.once('connect',()=>{
          const channel=accept();channel.on('error',()=>tcp.destroy());tcp.on('error',()=>channel.close());channel.pipe(tcp).pipe(channel);
        });
      });
      else client.on('session',accept=>accept().on('exec',(ok,reject,info)=>{
        assert.equal(info.command,'fixture');const c=ok();c.write('via jump');c.exit(0);c.end();
      }));
    });
  });
  const ready=once(server,'listening');server.listen(0,'127.0.0.1');await ready;return server;
}
async function run(){
  const rk=key(),fk=key();
  final=await bind(fk,'destination-password',false);targetPort=final.address().port;
  jump=await bind(rk,'jump-password',true);
  const target=(id,port,k,via)=>({id,host:'127.0.0.1',port,user:'fixture',fingerprint:fingerprint(utils.parseKey(k).getPublicSSH()),jump:via});
  const gateway=target('gateway',jump.address().port,rk),destination=target('dest',targetPort,fk,'gateway');
  const targets=new Map([['gateway',gateway],['dest',destination]]);
  const route=routeFor(targets,'dest');assert.deepEqual(route.map(x=>x.id),['gateway','dest']);
  assert.throws(()=>routeFor(new Map([['a',{jump:'a'}]]),'a'),/loop/);
  assert.throws(()=>routeFor(new Map([['a',{jump:'not-listed'}]]),'a'),/allowlist/);
  assert.throws(()=>parseJumpAuth(route,[{id:'wrong',method:'password',secret:'jump-password'}]),/некорректные/i);
  const auth=parseJumpAuth(route,[{id:'gateway',method:'password',secret:'jump-password'}]);
  await assert.rejects(connectJumps([{...gateway,fingerprint:'SHA256:'+'x'.repeat(43)},destination],auth,options),/Ключ/);
  await assert.rejects(connectJumps(route,[{password:'wrong'}],options),/отклонил/);
  const tunnel=await connectJumps(route,auth,options);
  const ssh=new Client();clientSet.add(ssh);ssh.on('error',()=>{});
  const ready=once(ssh,'ready');
  ssh.connect({sock:tunnel,username:'fixture',password:'destination-password',hostVerifier:k=>verifyHost(k,destination.fingerprint),readyTimeout:4000});
  await ready;
  const output=await new Promise((ok,fail)=>ssh.exec('fixture',(err,c)=>{
    if(err)return fail(err);let s='';c.on('data',d=>s+=d.toString());c.on('close',()=>ok(s));
  }));
  assert.equal(output,'via jump');
}
const timer=setTimeout(()=>{console.error('Jump host test timed out');process.exit(1);},13000);
run().then(()=>console.log('PASS: real SSH jump tunnel, separate credentials, pinning and route validation')).catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  clearTimeout(timer);for(const c of clientSet)c.end();for(const c of peers)c.end();for(const s of forwarded)s.destroy();jump?.close();final?.close();
});
