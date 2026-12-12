'use strict';
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {serveSftp,UserError}=require('../sftp');
const records=new Map();
const regular={mode:0o100640,uid:1000,gid:1000,isFile:()=>true};
records.set('/home/note.txt',{bytes:Buffer.from('original\r\n'),stat:regular});
let renameCount=0, failAtomic=false;
const missing=()=>Object.assign(new Error('missing'),{code:2});
const ch={
  lstat(p,cb){const r=records.get(p);cb(r?null:missing(),r&&{...r.stat,size:r.bytes.length});},
  open(p,flags,mode,cb){
    assert.equal(flags,'wx');assert.equal(mode,0o600);assert(!records.has(p));
    records.set(p,{bytes:Buffer.alloc(0),stat:{...regular,mode:0o100600}});
    cb(null,p);
  },
  write(p,b,start,len,offset,cb){
    const r=records.get(p);assert.equal(r.bytes.length,offset);r.bytes=Buffer.concat([r.bytes,b.subarray(start,start+len)]);cb();
  },
  close(p,cb){cb();},
  fstat(p,cb){cb(null,records.get(p).stat);},
  fsetstat(p,attrs,cb){Object.assign(records.get(p),{stat:{...records.get(p).stat,...attrs}});cb();},
  createReadStream(p){return Readable.from([records.get(p).bytes]);},
  unlink(p,cb){records.delete(p);cb();},
  rename(p,d,cb){assert(!records.has(d));records.set(d,records.get(p));records.delete(p);cb();},
  ext_openssh_rename(p,d,cb){
    if(failAtomic)return cb(new Error('unsupported'));
    renameCount++;records.set(d,records.get(p));records.delete(p);cb();
  }
};
async function run(op,{method='GET',path='/home/note.txt',headers={},body='',aborted=false}={}){
  const req=Readable.from([Buffer.from(body)]);Object.assign(req,{method,headers});
  const result={};const res={destroyed:aborted,writableFinished:false};
  await serveSftp({req,res,url:new URL('https://x.invalid/files?'+new URLSearchParams({op,path})),ch,json(_res,status,value){Object.assign(result,{status,value});}});
  return result;
}
async function test(){
  const initial=(await run('edit')).value;
  assert.equal(initial.text,'original\r\n');
  await assert.rejects(run('save',{method:'POST',headers:{'x-abs-revision':'f'.repeat(64)},body:'conflict'}),e=>e instanceof UserError&&e.status===409);
  assert.equal(records.size,1);assert.equal(renameCount,0);
  failAtomic=true;
  await assert.rejects(run('save',{method:'POST',headers:{'x-abs-revision':initial.revision},body:'unsupported'}),e=>e.status===409);
  assert.equal(records.get('/home/note.txt').bytes.toString(),'original\r\n');assert.equal(records.size,1);
  failAtomic=false;
  await run('save',{method:'POST',headers:{'x-abs-revision':initial.revision},body:'updated\r\n'});
  assert.equal(renameCount,1);assert.equal(records.get('/home/note.txt').bytes.toString(),'updated\r\n');
  assert.equal(records.get('/home/note.txt').stat.mode&0o777,0o640);
  const opts={method:'POST',path:'/home',headers:{'x-abs-filename':'new.txt'},body:'new bytes'};
  await assert.rejects(run('upload',{...opts,aborted:true}),/отменена/);assert.equal(records.size,1);
  await run('upload',opts);assert.equal(records.get('/home/new.txt').bytes.toString(),'new bytes');
  await assert.rejects(run('upload',opts),e=>e.status===409);
  await assert.rejects(run('upload',{...opts,headers:{'x-abs-filename':'..%2Fout'}}),e=>e.status===400);
  assert.equal(records.size,2);
  console.log('PASS: SFTP editor conflict/atomic rename/mode, upload and cancellation, name validation');
}
test().catch(e=>{console.error(e);process.exitCode=1;});
