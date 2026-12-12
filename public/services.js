'use strict';

const serviceEl=id=>document.getElementById(id);
const serviceDialog=serviceEl('services-dialog'), serviceStatus=serviceEl('services-status');
let serviceRun=null;
function serviceNode(tag,value){const e=document.createElement(tag);e.textContent=value||'';return e;}
function serviceInfo(ctx,view,op,item,signal,payload){
  const params=new URLSearchParams({view,op});
  if(item){params.set('id',item.id);params.set('kind',item.kind);}
  const options={headers:{'X-ABS-Services-Session':ctx.token},signal};
  if(payload){options.method='POST';options.headers['Content-Type']='application/json';options.body=JSON.stringify(payload);}
  return fetch('/services?'+params,options).then(async r=>{
    const d=await r.json();if(!r.ok)throw new Error(d.error||'Запрос не выполнен.');return d;
  });
}
function clearServiceLog(){
  serviceEl('services-log').hidden=true;serviceEl('services-log-output').textContent='';
}
function stopServices(ctx){
  if(ctx){ctx.closed=true;ctx.abort?.abort();}
}
const actionLabels={start:'Запустить',stop:'Остановить',restart:'Перезапустить'};
function serviceButtons(ctx){
  serviceEl('services-close').disabled=Boolean(ctx?.changing);
  for(const id of ['services-docker','services-remna','services-refresh'])serviceEl(id).disabled=!ctx||ctx.closed||ctx.busy;
  for(const btn of serviceEl('services-list').querySelectorAll('button'))btn.disabled=!ctx||ctx.closed||ctx.busy;
}
function renderServiceList(items,view){
  const list=serviceEl('services-list');list.replaceChildren();
  if(!items.length){list.append(serviceNode('p',view==='docker'?'Контейнеры не найдены.':'Контейнеры и службы Remnawave не найдены.'));return;}
  for(const item of items){
    const row=serviceNode('section','');row.className='service-row';
    const meta=serviceNode('div',''),name=serviceNode('strong',item.name),state=serviceNode('small',[item.kind==='docker'?'Docker':'systemd',item.state,item.detail].filter(Boolean).join(' · '));
    meta.append(name,state);
    if(item.image||item.ports)meta.append(serviceNode('small',[item.image,item.ports].filter(Boolean).join(' · ')));
    const btn=serviceNode('button','Логи');btn.type='button';btn.setAttribute('aria-label','Логи: '+item.name);
    btn.onclick=()=>showServiceLogs(item);
    const actions=serviceNode('div','');actions.className='service-actions';actions.append(btn);
    for(const action of item.actions||[]){
      if(!Object.hasOwn(actionLabels,action))continue;
      const change=serviceNode('button',actionLabels[action]);change.type='button';
      change.setAttribute('aria-label',actionLabels[action]+': '+item.name);
      change.onclick=()=>changeService(item,action);
      actions.append(change);
    }
    row.append(meta,actions);list.append(row);
  }
}
async function requestServices(ctx,op,item){
  if(!ctx||ctx.closed||ctx.busy)return;
  ctx.busy=true;ctx.abort=new AbortController();serviceButtons(ctx);
  serviceStatus.textContent=op==='list'?'Читаю статус…':'Загружаю журнал…';
  clearServiceLog();
  try{
    const d=await serviceInfo(ctx,ctx.view,op,item,ctx.abort.signal);
    if(ctx!==serviceRun||ctx.closed||!serviceDialog.open)return;
    if(op==='list'){
      renderServiceList(d.items,ctx.view);
      serviceStatus.textContent=[...(d.warnings||[]),d.truncated?'Показана только часть результатов.':''].filter(Boolean).join(' ');
    }else{
      serviceEl('services-log-title').textContent='Логи: '+item.name;
      serviceEl('services-log-output').textContent=d.text||'Свежих записей нет.';
      serviceEl('services-log').hidden=false;
      serviceStatus.textContent=d.truncated?'Журнал сокращён до последних доступных записей.':'';
    }
  }catch(e){if(e.name!=='AbortError'&&ctx===serviceRun&&!ctx.closed)serviceStatus.textContent=e.message||'Запрос не выполнен.';}
  finally{ctx.busy=false;if(ctx===serviceRun)serviceButtons(ctx);}
}
async function changeService(item,action){
  const ctx=serviceRun;
  if(!ctx||ctx.closed||ctx.busy||!Object.hasOwn(actionLabels,action))return;
  const label=actionLabels[action];
  if(!confirm(label+' «'+item.name+'» на сервере «'+ctx.name+'»? Действие может кратковременно прервать работу сервиса.'))return;
  ctx.busy=ctx.changing=true;ctx.abort=new AbortController();serviceButtons(ctx);
  serviceStatus.textContent='Выполняется: '+label.toLowerCase()+' «'+item.name+'»…';
  clearServiceLog();
  try {
    const data=await serviceInfo(ctx,ctx.view,'control',item,ctx.abort.signal,{action,confirm:item.name});
    if(ctx!==serviceRun||ctx.closed||!serviceDialog.open)return;
    const outcome=data.verified?'Действие выполнено. Статус: '+data.state+'.':'Команда завершилась, но итоговый статус ещё не подтверждён.';
    try{
      const latest=await serviceInfo(ctx,ctx.view,'list',null,ctx.abort.signal);
      if(ctx!==serviceRun||ctx.closed)return;
      renderServiceList(latest.items,ctx.view);
      serviceStatus.textContent=[outcome,...(latest.warnings||[])].join(' ');
    }catch{if(ctx===serviceRun&&!ctx.closed){serviceEl('services-list').replaceChildren();serviceStatus.textContent=outcome+' Нажми «Обновить», чтобы перечитать список.';}}
  }catch(e){
    if(ctx===serviceRun&&!ctx.closed){
      serviceEl('services-list').replaceChildren();
      serviceStatus.textContent=(e.message||'Нет подтверждения результата.')+' Обнови статус перед повтором.';
    }
  }finally{ctx.busy=ctx.changing=false;if(ctx===serviceRun)serviceButtons(ctx);}
}
function pickServices(view){
  const ctx=serviceRun;if(!ctx||ctx.closed||ctx.busy)return;
  if(ctx.view!==view)serviceEl('services-list').replaceChildren();
  ctx.view=view;
  serviceEl('services-docker').setAttribute('aria-pressed',String(view==='docker'));
  serviceEl('services-remna').setAttribute('aria-pressed',String(view==='remnawave'));
  return requestServices(ctx,'list');
}
function showServiceLogs(item){return requestServices(serviceRun,'logs',item);}
function openServices(token,name){
  stopServices(serviceRun);serviceRun={token,name,view:'docker',busy:false,closed:false,abort:null};
  serviceEl('services-server').textContent=name;
  serviceEl('services-list').replaceChildren();clearServiceLog();
  if(!serviceDialog.open)serviceDialog.showModal();
  pickServices('docker');
}
function notifyServicesClosed(token){
  if(serviceRun?.token!==token)return;
  stopServices(serviceRun);serviceButtons(serviceRun);serviceStatus.textContent='SSH-сессия закрыта.';
}
serviceEl('services-close').onclick=()=>{if(!serviceRun?.changing)serviceDialog.close();};
serviceDialog.addEventListener('cancel',e=>{if(serviceRun?.changing)e.preventDefault();});
serviceDialog.addEventListener('close',()=>{stopServices(serviceRun);serviceRun=null;clearServiceLog();serviceEl('services-list').replaceChildren();});
serviceEl('services-docker').onclick=()=>pickServices('docker');
serviceEl('services-remna').onclick=()=>pickServices('remnawave');
serviceEl('services-refresh').onclick=()=>pickServices(serviceRun?.view||'docker');
serviceEl('services-log-close').onclick=clearServiceLog;
