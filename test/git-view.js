'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {execFileSync,spawn}=require('node:child_process');
const {JSDOM}=require('jsdom');
const {gitCommand,parseRepositories,parseStatus,readGit}=require('../git-view');
function localSSH(){
  return {exec(command,cb){
    const c=spawn('/bin/sh',['-c',command],{stdio:['ignore','pipe','pipe']});
    c.stdout.stderr=c.stderr;c.stdout.close=()=>c.kill();
    c.once('error',e=>c.stdout.emit('error',e));
    c.on('close',(code,signal)=>c.stdout.emit('close',code,signal));
    cb(null,c.stdout);
  }};
}
async function run(){
  assert.throws(()=>parseRepositories('{"vps":["/srv/../etc"]}'),/normalized/);
  assert.throws(()=>parseRepositories('{"vps":["/srv/app; id"]}'),/normalized/);
  assert.throws(()=>gitCommand('/srv/app','push'),/не разрешена/);
  assert.deepEqual(parseRepositories('{"vps":["/srv/my app"]}').get('vps'),[{id:'0',path:'/srv/my app'}]);
  const rename=parseStatus(['## main','R  new name','old name','?? <tag>',''].join('\0'));
  assert.deepEqual(rename.changes,[{state:'R ',path:'new name',from:'old name'},{state:'??',path:'<tag>',from:null}]);
  const dir=fs.mkdtempSync(join(tmpdir(),'git-view-'));
  const git=(...args)=>execFileSync('git',['-C',dir,...args],{stdio:'ignore'});
  try {
    git('init','-q','-b','main');
    const empty=await readGit(localSSH(),dir,'overview');assert.equal(empty.empty,true);assert.deepEqual(empty.commits,[]);
    const file=join(dir,'README.md');fs.writeFileSync(file,'original\n');
    git('add','README.md');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Initial fixture');
    fs.writeFileSync(file,'changed in index\n');git('add','README.md');fs.writeFileSync(file,'changed in worktree\n');
    const overview=await readGit(localSSH(),dir,'overview');assert.match(overview.branch,/main/);
    assert.deepEqual(overview.changes,[{state:'MM',path:'README.md',from:null}]);assert.equal(overview.commits[0].subject,'Initial fixture');
    assert.match((await readGit(localSSH(),dir,'diff')).text,/\+changed in worktree/);
    assert.match((await readGit(localSSH(),dir,'staged')).text,/\+changed in index/);
    fs.mkdirSync(join(dir,'nested'));await assert.rejects(readGit(localSSH(),join(dir,'nested'),'overview'),/корню/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
  const dom=new JSDOM(fs.readFileSync('public/index.html','utf8'),{url:'https://ssh.example.test',runScripts:'outside-only'});
  const w=dom.window,d=w.document,diag=d.getElementById('git-dialog');
  try{
    diag.showModal=()=>diag.setAttribute('open','');
    diag.close=()=>{diag.removeAttribute('open');diag.dispatchEvent(new w.Event('close'));};
    w.fetch=async(url,opt)=>{
      assert.equal(opt.headers['X-ABS-Git-Session'],'fixture');
      return {ok:true,json:async()=>url.includes('op=list')?{items:[{id:'0',path:'/srv/app'}]}:url.includes('op=overview')?{branch:'main',changes:[{state:' M',path:'<file>'}],commits:[]}: {text:'+<tag>\n',truncated:false}};
    };
    w.eval(fs.readFileSync('public/git-view.js','utf8')+';window.openGitView=openGitView;');
    await w.openGitView('fixture','<server>');
    assert.equal(d.getElementById('git-branch').textContent,'main');
    assert.match(d.getElementById('git-changes').textContent,/<file>/);
    d.getElementById('git-diff-tab').click();await new Promise(r=>setImmediate(r));
    assert.equal(d.querySelector('.git-diff-add').textContent,'+<tag>\n');
    assert.equal(d.querySelector('tag'),null);
    diag.close();assert.equal(d.getElementById('git-diff-output').textContent,'');
  }finally{w.close();}
}
run().then(()=>console.log('PASS: live Git fixture, repository allowlist, staged/unstaged diffs and safe UI rendering')).catch(e=>{console.error(e);process.exitCode=1;});
