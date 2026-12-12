'use strict';

const gitEl=id=>document.getElementById(id);
const gitDialog=gitEl('git-dialog'), gitStatus=gitEl('git-status'), gitRepo=gitEl('git-repo');
const gitButtons={overview:'git-status-tab',diff:'git-diff-tab',staged:'git-staged-tab'};
let gitRun=null;
function gitNode(tag,value){const e=document.createElement(tag);e.textContent=value||'';return e;}
function setGitButtons(ctx){
  const disabled=!ctx||ctx.closed||ctx.busy||!gitRepo.options.length;
  for(const [op,id] of Object.entries(gitButtons)){
    const b=gitEl(id);b.disabled=disabled;b.setAttribute('aria-pressed',String(ctx?.op===op));
  }
  gitRepo.disabled=gitEl('git-refresh').disabled=disabled;
}
function clearGit(){
  gitEl('git-overview').hidden=gitEl('git-diff').hidden=true;
  for(const id of ['git-branch','git-changes','git-history','git-diff-output'])gitEl(id).replaceChildren();
}
function stopGit(ctx){if(ctx){ctx.closed=true;ctx.abort?.abort();}}
function gitTable(id,headers,rows,empty){
  const target=gitEl(id);
  if(!rows.length){target.replaceChildren(gitNode('p',empty));return;}
  const table=gitNode('table',''),head=table.createTHead().insertRow(),body=table.createTBody();
  for(const v of headers){const h=gitNode('th',v);h.scope='col';head.append(h);}
  for(const row of rows){const line=body.insertRow();for(const v of row)line.append(gitNode('td',v));}
  target.replaceChildren(table);
}
async function gitFetch(ctx,op,id){
  const args=new URLSearchParams({op});if(id!==undefined)args.set('id',id);
  const r=await fetch('/git?'+args,{headers:{'X-ABS-Git-Session':ctx.token},signal:ctx.abort?.signal});
  const data=await r.json();if(!r.ok)throw Error(data.error||'Не удалось прочитать Git.');return data;
}
async function loadGitOperation(op){
  const ctx=gitRun;if(!ctx||ctx.closed||ctx.busy||!gitRepo.options.length)return;
  ctx.op=op;ctx.busy=true;ctx.abort=new AbortController();setGitButtons(ctx);clearGit();
  gitStatus.textContent='Читаю данные Git…';
  try{
    const data=await gitFetch(ctx,op,gitRepo.value);
    if(ctx!==gitRun||ctx.closed||!gitDialog.open)return;
    if(op==='overview'){
      gitEl('git-branch').textContent=data.branch||'Ветка не определена';
      gitTable('git-changes',['Код','Файл'],data.changes.map(x=>[x.state,x.from?x.from+' → '+x.path:x.path]),'Рабочая папка чистая.');
      gitTable('git-history',['Коммит','Дата','Описание'],data.commits.map(x=>[x.sha.slice(0,12),x.date,x.subject]),'Коммитов пока нет.');
      gitEl('git-overview').hidden=false;
    }else{
      const output=gitEl('git-diff-output');
      if(!data.text)output.textContent='Изменений нет.';
      else{
        const frag=document.createDocumentFragment(),chunks=data.text.split('\n');
        for(const [i,line] of chunks.entries()){
          const span=gitNode('span',line+(i<chunks.length-1?'\n':''));
          if(line.startsWith('@@'))span.className='git-diff-hunk';
          else if(line.startsWith('+')&&!line.startsWith('+++'))span.className='git-diff-add';
          else if(line.startsWith('-')&&!line.startsWith('---'))span.className='git-diff-remove';
          frag.append(span);
        }
        output.replaceChildren(frag);
      }
      gitEl('git-diff').hidden=false;
    }
    gitStatus.textContent=data.truncated?'Показана только часть данных.':'';
  }catch(e){if(e.name!=='AbortError'&&ctx===gitRun&&!ctx.closed)gitStatus.textContent=e.message||'Запрос Git не выполнен.';}
  finally{ctx.busy=false;if(ctx===gitRun)setGitButtons(ctx);}
}
async function openGitView(token,name){
  stopGit(gitRun);
  const ctx={token,op:'overview',busy:true,closed:false,abort:new AbortController()};
  gitRun=ctx;gitEl('git-server').textContent=name;gitRepo.replaceChildren();clearGit();setGitButtons(ctx);
  if(!gitDialog.open)gitDialog.showModal();
  gitStatus.textContent='Проверяю список репозиториев…';
  try{
    const r=await gitFetch(ctx,'list');
    if(ctx!==gitRun||ctx.closed||!gitDialog.open)return;
    for(const entry of r.items){const opt=gitNode('option',entry.path);opt.value=entry.id;gitRepo.append(opt);}
    gitStatus.textContent=r.items.length?'':'Для этого SSH-сервера нет репозиториев в PANEL_GIT_REPOS.';
    ctx.busy=false;
    if(r.items.length)await loadGitOperation('overview');
  }catch(e){if(e.name!=='AbortError'&&ctx===gitRun&&!ctx.closed)gitStatus.textContent=e.message;}
  finally{ctx.busy=false;if(ctx===gitRun)setGitButtons(ctx);}
}
function notifyGitClosed(token){
  if(gitRun?.token!==token)return;
  stopGit(gitRun);setGitButtons(gitRun);gitStatus.textContent='SSH-сессия закрыта.';
}
gitEl('git-close').onclick=()=>gitDialog.close();
gitDialog.addEventListener('close',()=>{stopGit(gitRun);gitRun=null;gitRepo.replaceChildren();clearGit();});
for(const [op,id] of Object.entries(gitButtons))gitEl(id).onclick=()=>loadGitOperation(op);
gitEl('git-refresh').onclick=()=>loadGitOperation(gitRun?.op||'overview');
gitRepo.onchange=()=>loadGitOperation('overview');
