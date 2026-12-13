'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {openServers}=require('../managed-servers');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'managed-auth-test-'));
try{
  const file=path.join(dir,'hosts.json'), storageKey='39'.repeat(32);
  const target={name:'Test',host:'8.8.8.8',port:22,user:'root',fingerprint:'SHA256:'+'x'.repeat(43)};
  const id='web-11111111-2222-4333-8444-555555555555';
  let s=openServers(file,storageKey);
  const legacy=s.put({...target,savePassword:true,password:'fixture-password'},id);
  assert.equal(legacy.authMethod,'password');
  // Simulate an existing record created before authMethod was introduced.
  const [row]=JSON.parse(fs.readFileSync(file,'utf8'));delete row.authMethod;
  fs.writeFileSync(file,JSON.stringify([row]));
  s=openServers(file,storageKey);assert.equal(s.get(id).authMethod,'password');
  assert.throws(()=>s.put({...target,authMethod:'invalid',savePassword:false},id),/Выбери пароль/);
  assert.throws(()=>s.put({...target,authMethod:'key',password:'unexpected'},id),/не передавай пароль/);
  const edited=s.put({...target,authMethod:'key'},id);
  assert.equal(edited.authMethod,'key');assert.equal(edited.savedPassword,true);
  assert.equal(edited.secret,undefined);
  s=openServers(file,storageKey);assert.equal(s.get(id).authMethod,'key');
  assert.equal(s.password(id),'fixture-password');
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/fixture-password/);
  assert.equal(s.put({...target,host:'8.8.4.4',authMethod:'key'},id).savedPassword,false);
  assert.equal(s.password(id),null);
  console.log('PASS: password defaults, persisted key preference, and safe saved-password fallback');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
