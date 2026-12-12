'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync}=require('node:crypto');
const {once}=require('node:events');
const {Server,utils}=require('ssh2');
const {readHostKey}=require('../host-key');
const {fingerprint}=require('../ssh-route');
const pem=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1'});
let authentication=0;
const server=new Server({hostKeys:[pem]},client=>{
  client.on('error',()=>{});
  client.on('authentication',ctx=>{authentication++;ctx.reject();});
});
(async()=>{
  const ready=once(server,'listening');server.listen(0,'127.0.0.1');await ready;
  const port=server.address().port;
  assert.equal(await readHostKey('127.0.0.1',port),fingerprint(utils.parseKey(pem).getPublicSSH()));
  await new Promise(resolve=>server.close(resolve));
  assert.equal(authentication,0);
  await assert.rejects(readHostKey('127.0.0.1',port),/Не удалось получить ключ/);
  console.log('Host key discovery: matched fingerprint and sent no authentication');
})().catch(err=>{server.close();console.error(err);process.exitCode=1;});
