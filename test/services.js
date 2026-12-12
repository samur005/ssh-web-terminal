'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const {EventEmitter}=require('node:events');
const {JSDOM}=require('jsdom');
const {DOCKER_LIST,SYSTEMD_LIST,inventory,dockerRows,systemdRows,logs}=require('../services');
const containerId='a'.repeat(64);
const row=JSON.stringify({ID:containerId,Names:'<remnawave-x>',Image:'remnawave/backend:2',State:'running',Status:'Up'});
const unit='remnawave-x.service loaded active running Example';
assert.equal(dockerRows(row+'\n'+row+'\n{}').length,1);
assert.equal(dockerRows(row)[0].remnawave,true);
assert.equal(systemdRows(unit+'\nsshd.service loaded active running SSH').length,1);

function fixture(results){
  let count=0;
  return {get count(){return count;},exec(cmd,cb){
    count++;
    assert(results.has(cmd),'Unexpected command');
    const [exit,stdout,stderr]=results.get(cmd),c=new EventEmitter();
    c.stderr=new EventEmitter();c.close=()=>{};
    cb(null,c);
    queueMicrotask(()=>{if(stdout)c.emit('data',Buffer.from(stdout));if(stderr)c.stderr.emit('data',Buffer.from(stderr));c.emit('close',exit);});
  }};
}
async function run(){
  const ssh=fixture(new Map([
    [DOCKER_LIST,[0,row,'']],[SYSTEMD_LIST,[0,unit,'']],
    ['LC_ALL=C docker logs --timestamps --tail 100 -- '+containerId,[0,'\x1b[31mred\x1b[0m\n'+'hello\n'.repeat(120),'warning\n']]
  ]));
  assert.equal((await inventory(ssh,'remnawave')).items.length,2);
  const old=ssh.count;
  await assert.rejects(logs(ssh,{kind:'docker',id:containerId+'; id'}),/Неизвестный/);
  assert.equal(ssh.count,old);
  const out=await logs(ssh,{kind:'docker',id:containerId});
  assert.equal(out.text.split('\n').length,100);assert.equal(out.truncated,true);
  assert(out.text.endsWith('warning'));assert(!out.text.includes('\x1b'));
  const limited=await inventory(fixture(new Map([[DOCKER_LIST,[1,'','permission denied']],[SYSTEMD_LIST,[0,unit,'']]])),'remnawave');
  assert.equal(limited.items[0].kind,'systemd');assert.match(limited.warnings[0],/нет доступа/);

  const dom=new JSDOM(fs.readFileSync('public/index.html','utf8'),{url:'https://ssh.example.test',runScripts:'outside-only'});
  const w=dom.window,d=w.document,diag=d.getElementById('services-dialog');
  try{
    diag.showModal=()=>diag.setAttribute('open','');
    diag.close=()=>{diag.removeAttribute('open');diag.dispatchEvent(new w.Event('close'));};
    w.fetch=async(url,opt)=>{
      assert.equal(opt.headers['X-ABS-Services-Session'],'fixture');
      return {ok:true,json:async()=>url.includes('op=logs')?{text:'<log>',truncated:false}:{items:dockerRows(row),warnings:[],truncated:false}};
    };
    w.eval(fs.readFileSync('public/services.js','utf8')+';window.openServices=openServices;window.notifyServicesClosed=notifyServicesClosed;');
    w.openServices('fixture','<server>');await new Promise(r=>setImmediate(r));
    assert.equal(d.getElementById('services-server').textContent,'<server>');
    d.getElementById('services-list').querySelector('button').click();await new Promise(r=>setImmediate(r));
    assert.equal(d.getElementById('services-log-output').textContent,'<log>');
    w.notifyServicesClosed('fixture');assert.equal(d.getElementById('services-refresh').disabled,true);
    diag.close();assert.equal(d.getElementById('services-log-output').textContent,'');
  }finally{w.close();}
}
run().then(()=>console.log('PASS: Docker and Remnawave inventory, bounded logs, SSH session authorization and read-only commands')).catch(e=>{console.error(e);process.exitCode=1;});
