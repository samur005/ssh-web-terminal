'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,createHash}=require('node:crypto');
const {mkdtempSync,writeFileSync,rmSync,readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {Server,utils}=require('ssh2');
const {STATUS_CODE}=utils.sftp;
const {COMMAND}=require('../monitor');
const {DOCKER_LIST,SYSTEMD_LIST}=require('../services');
const {gitCommand}=require('../git-view');
const dockerId='a'.repeat(64), otherId='b'.repeat(64);
const monitorSample=require('./monitor-sample');
const WS=require('ws');
const origin='https://ssh.example.test', token='fixture-token-for-tests-only-not-a-real-secret';
// ssh2 accepts an OpenSSH or PEM RSA private key. Use a throwaway RSA fixture.
const rsa=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1'});
const userKey=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1',cipher:'aes-256-cbc',passphrase:'fixture-passphrase'});
const clientKey=utils.parseKey(userKey,'fixture-passphrase');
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
    client.on('authentication',ctx=>{
      if(ctx.username==='fixture'&&ctx.method==='password'&&ctx.password==='fixture-only')return ctx.accept();
      if(ctx.username==='fixture'&&ctx.method==='publickey'&&ctx.key.data.equals(clientKey.getPublicSSH())&&
        (!ctx.signature||clientKey.verify(ctx.blob,ctx.signature,ctx.hashAlgo)===true))return ctx.accept();
      ctx.reject(['password','publickey']);
    });
    client.on('error',()=>{});
    client.on('ready',()=>client.on('session',accept=>{
      const session=accept();
      session.on('sftp',accept=>{
        const sf=accept(), h=Buffer.from('fixture'), attrs={mode:0o100644,size:12,mtime:10,atime:10};
        let read=false;
        sf.on('REALPATH',(id,path)=>sf.name(id,[{filename:'/home/fixture',longname:'/home/fixture',attrs:{mode:0o40755}}]));
        sf.on('OPENDIR',id=>{read=false;sf.handle(id,h);});
        sf.on('READDIR',id=>{
          if(read)return sf.status(id,STATUS_CODE.EOF);
          read=true;sf.name(id,[{filename:'note.txt',longname:'note.txt',attrs}]);
        });
        sf.on('CLOSE',id=>sf.status(id,STATUS_CODE.OK));
        sf.on('LSTAT',(id,p)=>p.endsWith('/note.txt')?sf.attrs(id,attrs):sf.status(id,STATUS_CODE.NO_SUCH_FILE));
        sf.on('OPEN',(id,p)=>p.endsWith('/note.txt')?sf.handle(id,h):sf.status(id,STATUS_CODE.NO_SUCH_FILE));
        sf.on('FSTAT',id=>sf.attrs(id,attrs));
        sf.on('READ',(id,handle,offset,len)=>{
          const bytes=Buffer.from('fixture text');
          if(offset>=bytes.length)return sf.status(id,STATUS_CODE.EOF);
          sf.data(id,bytes.subarray(offset,offset+len));
        });
      });
      session.on('exec',(accept,reject,info)=>{
        const rows=[
          {ID:dockerId,Names:'remnawave-x',Image:'example/remnawave-x:latest',State:'running',Status:'Up'},
          {ID:otherId,Names:'postgres',Image:'postgres:18',State:'running',Status:'Up'}
        ];
        const allow=new Map([
          [gitCommand('/srv/project','root'),'/srv/project\n'],
          [gitCommand('/srv/project','status'),'## main...origin/main\0 M README.md\0'],
          [gitCommand('/srv/project','history'),'c'.repeat(40)+'\0'+'2026-01-01T10:00:00+00:00\0fixture commit\0\n'],
          [gitCommand('/srv/project','diff'),'@@ -1 +1 @@\n-old\n+new\n'],
          [COMMAND,monitorSample()],[DOCKER_LIST,rows.map(row=>JSON.stringify(row)).join('\n')+'\n'],
          [SYSTEMD_LIST,'remnanode.service loaded active running Remnawave node\nignored.service loaded active running ignored\n'],
          ['LC_ALL=C docker logs --timestamps --tail 100 -- '+dockerId,'2026-01-01T10:00:00Z started\n'],
          ['LC_ALL=C journalctl --no-pager --output=short-iso --lines=100 --unit=remnanode.service','node active\n'],
          ["LC_ALL=C docker inspect --type container --format '{{.Name}} {{.State.Status}}' -- "+dockerId,'/remnawave-x running\n'],
          ['LC_ALL=C docker restart --time 10 -- '+dockerId,dockerId+'\n']
        ]);
        assert(allow.has(info.command),'Unexpected remote exec command');
        const stream=accept();stream.write(allow.get(info.command));stream.exit(0);stream.end();
      });
      session.on('pty',accept=>accept());
      session.on('shell',accept=>{const stream=accept();stream.on('data',data=>stream.write(data));});
    }));
  });
  const bind=once(ssh,'listening');ssh.listen(0,'127.0.0.1');await bind;
  const port=ssh.address().port, h={id:'local',host:'127.0.0.1',port,user:'fixture',fingerprint:fp};
  const hosts=join(tmp,'hosts.json');writeFileSync(hosts,JSON.stringify([h,{...h,id:'bad',fingerprint:'SHA256:'+'x'.repeat(43)}]));
  child=spawn(process.execPath,['server.js'],{env:{...process.env,PANEL_TOKEN:token,PANEL_ORIGIN:origin,HOSTS_FILE:hosts,PROFILES_FILE:join(tmp,'profiles.json'),PANEL_SERVICE_CONTROLS:'docker:remnawave-x',PANEL_GIT_REPOS:JSON.stringify({local:['/srv/project']})},stdio:'inherit'});
  await ready();
  for(const [route,pattern] of [['/',/id="keybar"/],['/app.js',/function inputWithModifiers/],['/files.js',/function openFiles/],['/vendor/search.js',/SearchAddon/]]){
    const asset=await fetch('http://127.0.0.1:8080'+route);assert.equal(asset.status,200);assert.match(await asset.text(),pattern);
  }
  for(const name of ['jetbrains-mono','ibm-plex-mono']){
    const font=await fetch('http://127.0.0.1:8080/fonts/'+name+'.woff2');
    assert.equal(font.status,200);assert.equal(font.headers.get('content-type'),'font/woff2');
    assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0,4).toString(),'wOF2');
  }
  let r=await fetch('http://127.0.0.1:8080/login',{method:'POST',headers:{Origin:'https://untrusted.test'},body:JSON.stringify({token})});assert.equal(r.status,403);
  r=await fetch('http://127.0.0.1:8080/login',{method:'POST',headers:{Origin:origin},body:JSON.stringify({token})});assert.equal(r.status,200);
  const cookie=r.headers.get('set-cookie').split(';')[0];
  r=await fetch('http://127.0.0.1:8080/hosts',{headers:{cookie}});assert.equal(r.status,200);assert.equal((await r.json()).length,2);
  const req=(url,method='GET',body,extra={})=>fetch('http://127.0.0.1:8080'+url,{method,headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json',...extra},body:body===undefined?undefined:JSON.stringify(body)});
  const sample={name:'Мой VPS',target:'local',group:'Группа',notes:'Тестовая заметка'};
  assert.equal((await req('/profiles','POST',sample,{Cookie:''})).status,401);
  assert.equal((await req('/profiles','POST',sample,{Origin:'https://other.invalid'})).status,403);
  assert.equal((await req('/profiles','POST',{...sample,target:'unlisted'})).status,400);
  assert.equal((await req('/profiles','POST',{...sample,password:'secret-must-not-be-saved'})).status,400);
  r=await req('/profiles','POST',sample);assert.equal(r.status,201);
  const added=await r.json();assert.equal(added.name,sample.name);assert.equal(added.available,true);
  r=await req('/profiles/'+added.id,'PUT',{...sample,group:'Другая группа'});assert.equal(r.status,200);
  assert.equal((await r.json()).group,'Другая группа');
  const persisted=JSON.parse(readFileSync(join(tmp,'profiles.json'),'utf8'));
  assert.equal(persisted.find(p=>p.id===added.id).notes,sample.notes);
  assert.equal(persisted.find(p=>p.id===added.id).group,'Другая группа');
  assert(!JSON.stringify(persisted).includes('secret-must-not-be-saved'));
  const record={target:'local',name:'Импорт',group:'VPS',notes:'Пример'};
  const importProfiles=(mode,profiles,extra={})=>req('/profiles/import','POST',{mode,profiles},extra);
  assert.equal((await importProfiles('merge',[record],{Origin:'https://other.invalid'})).status,403);
  assert.equal((await importProfiles('merge',[{...record,privateKey:'secret'}])).status,400);
  assert.equal((await importProfiles('merge',[{...record,target:'missing'}])).status,400);
  let iv=await importProfiles('preview',[record,record]);assert.equal(iv.status,200);assert.deepEqual(await iv.json(),{added:1,skipped:1});
  assert.equal(JSON.parse(readFileSync(join(tmp,'profiles.json'),'utf8')).length,persisted.length);
  iv=await importProfiles('merge',[record,record]);assert.equal(iv.status,200);assert.deepEqual(await iv.json(),{added:1,skipped:1});
  iv=await importProfiles('merge',[record]);assert.equal(iv.status,200);assert.deepEqual(await iv.json(),{added:0,skipped:1});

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
        const url='http://127.0.0.1:8080/files?op=';
        const params={Cookie:cookie,'X-ABS-File-Session':received.fileToken};
        let m=await fetch('http://127.0.0.1:8080/monitor',{headers:{Cookie:cookie,'X-ABS-Monitor-Session':'wrong'}});
        assert.equal(m.status,403);
        m=await fetch('http://127.0.0.1:8080/monitor',{headers:{Cookie:cookie,'X-ABS-Monitor-Session':received.fileToken}});
        assert.equal(m.status,200);assert.equal((await m.json()).memory.total,1024*1024*1024);
        if(id==='local'){
          const svcURL='http://127.0.0.1:8080/services?';
          const svcHeaders={Cookie:cookie,'X-ABS-Services-Session':received.fileToken};
          const svc=(view,op,rest={},headers=svcHeaders)=>fetch(svcURL+new URLSearchParams({view,op,...rest}),{headers});
          assert.equal((await svc('docker','restart')).status,400);
          assert.equal((await svc('docker','list',{}, {...svcHeaders,'X-ABS-Services-Session':'wrong'})).status,403);
          let sr=await svc('docker','list');assert.equal(sr.status,200);assert.equal((await sr.json()).items.length,2);
          await new Promise(resolve=>setTimeout(resolve,510));
          sr=await svc('remnawave','list');assert.equal(sr.status,200);
          assert.deepEqual((await sr.json()).items.map(x=>x.name),['remnawave-x','remnanode.service']);
          await new Promise(resolve=>setTimeout(resolve,510));
          assert.equal((await svc('remnawave','logs',{kind:'docker',id:otherId})).status,400);
          assert.equal((await svc('remnawave','logs',{kind:'docker',id:dockerId+'; id'})).status,400);
          sr=await svc('remnawave','logs',{kind:'docker',id:dockerId});assert.equal(sr.status,200);
          assert.match((await sr.json()).text,/started/);
          await new Promise(resolve=>setTimeout(resolve,510));
          sr=await svc('remnawave','logs',{kind:'systemd',id:'remnanode.service'});assert.equal(sr.status,200);
          assert.equal((await sr.json()).text,'node active');
          const change=(sentOrigin,confirmation)=>fetch(svcURL+new URLSearchParams({view:'docker',op:'control',kind:'docker',id:dockerId}),{
            method:'POST',headers:{...svcHeaders,Origin:sentOrigin,'Content-Type':'application/json'},body:JSON.stringify({action:'restart',confirm:confirmation})
          });
          assert.equal((await change('https://untrusted.test','remnawave-x')).status,403);
          await new Promise(resolve=>setTimeout(resolve,510));
          assert.equal((await change(origin,'wrong')).status,400);
          await new Promise(resolve=>setTimeout(resolve,510));
          sr=await change(origin,'remnawave-x');assert.equal(sr.status,200);assert.equal((await sr.json()).verified,true);
          const g=(op,id,token=received.fileToken)=>fetch('http://127.0.0.1:8080/git?'+new URLSearchParams({op,id}),{headers:{Cookie:cookie,'X-ABS-Git-Session':token}});
          assert.equal((await g('list','0','wrong')).status,403);
          assert.equal((await g('overview','/etc')).status,400);
          assert.equal((await g('push','0')).status,400);
          let gr=await g('list','');assert.equal(gr.status,200);assert.deepEqual((await gr.json()).items,[{id:'0',path:'/srv/project'}]);
          gr=await g('overview','0');assert.equal(gr.status,200);assert.equal((await gr.json()).changes[0].path,'README.md');
          await new Promise(resolve=>setTimeout(resolve,510));
          gr=await g('diff','0');assert.equal(gr.status,200);assert.match((await gr.json()).text,/\+new/);


        }


        assert.equal((await fetch(url+'list',{headers:{...params,'X-ABS-File-Session':'wrong'}})).status,403);
        let f=await fetch(url+'list',{headers:params});assert.equal(f.status,200);
        assert.equal((await f.json()).items[0].name,'note.txt');
        f=await fetch(url+'edit&path=%2Fhome%2Ffixture%2Fnote.txt',{headers:params});assert.equal(f.status,200);
        assert.equal((await f.json()).text,'fixture text');
        f=await fetch(url+'download&path=%2Fhome%2Ffixture%2Fnote.txt',{headers:params});assert.equal(f.status,200);assert.equal(await f.text(),'fixture text');
      }else if(id==='bad')assert.match(received.message,/Ключ хоста/);
    }finally{ws.terminate();}
  }
  const keyWS=new WS('ws://127.0.0.1:8080/ssh',{origin,headers:{Cookie:cookie}});
  try{
    await once(keyWS,'open');const msg=once(keyWS,'message');
    keyWS.send(JSON.stringify({type:'connect',id:added.id,method:'key',secret:userKey,passphrase:'fixture-passphrase',cols:80,rows:24}));
    assert.equal(JSON.parse((await msg)[0].toString()).type,'ready');
  }finally{keyWS.terminate();}
  await check('missing','end');await check('bad','end');await check('local','ready');await check(added.id,'ready');
  assert.equal((await req('/profiles/'+added.id,'DELETE')).status,200);
  await check(added.id,'end');
  r=await fetch('http://127.0.0.1:8080/logout',{method:'POST',headers:{Origin:origin,Cookie:cookie}});assert.equal(r.status,200);
  r=await fetch('http://127.0.0.1:8080/hosts',{headers:{Cookie:cookie}});assert.equal(r.status,401);
  console.log('PASS: HTTP login/logout, Origin, persistent profile CRUD, secret rejection, SSH allowlist, host key pinning, interactive SSH round trip, SFTP listing/edit/download session');
}
const timeout=setTimeout(()=>{console.error('Smoke test timed out');process.exitCode=1;cleanup();},30000);
function cleanup(){clearTimeout(timeout);child?.kill();peer?.end();ssh?.close();rmSync(tmp,{force:true,recursive:true});}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(cleanup);
