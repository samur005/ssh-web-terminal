'use strict';
const assert=require('node:assert/strict');
const vault=require('../public/profile-vault');
const records=[{target:'vps',name:'Узел',group:'Группа',notes:'не секрет'}];
const passphrase='correct fixture passphrase';
async function run(){
  const first=await vault.seal(records,passphrase), second=await vault.seal(records,passphrase);
  assert.notEqual(first.salt,second.salt);assert.notEqual(first.iv,second.iv);
  assert(!JSON.stringify(first).includes('Узел'));
  assert.deepEqual(await vault.open(first,passphrase),records);
  await assert.rejects(vault.open(first,'wrong fixture passphrase'),/Неверная/);
  const bytes=Buffer.from(first.data,'base64');bytes[4]^=1;
  await assert.rejects(vault.open({...first,data:bytes.toString('base64')},passphrase),/файл повреждён/);
  await assert.rejects(vault.open({...first,iterations:1},passphrase),/формат/);
  await assert.rejects(vault.seal([{...records[0],password:'not accepted'}],passphrase),/неподдерживаемые/);
  await assert.rejects(vault.seal(records,'too short'),/12/);
}
run().then(()=>console.log('PASS: encrypted profile export/import, unique salt/IV and tamper rejection')).catch(e=>{console.error(e);process.exitCode=1;});
