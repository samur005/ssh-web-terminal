'use strict';
const q=s=>document.querySelector(s), login=q('#login'), app=q('#app'), dialog=q('#connect'), form=q('#connect-form');
const hostList=q('#hosts'), tabs=q('#tabs'), terminalList=q('#terminals'), empty=q('#empty'), shortcut=q('#shortcuts');
let hosts=[], targets=[], active=null, editingId=null;
const profileDialog=q('#profile-dialog'), profileForm=q('#profile-form'), profileError=q('#profile-error');
const profileSave=profileForm.querySelector('button[type="submit"]'), profileCopy=q('#profile-copy'), profileDelete=q('#profile-delete');
const panes=new Set();
function node(tag,text){const e=document.createElement(tag);if(text)e.textContent=text;return e;}
function refresh(){
  for(const p of panes){p.pane.hidden=p!==active;p.label.setAttribute('aria-selected',String(p===active));}
  empty.hidden=panes.size>0;
  shortcut.querySelectorAll('button').forEach(b=>b.disabled=!active?.ready);
  if(active){requestAnimationFrame(()=>{if(!panes.has(active)||!active)return;active.fit.fit();active.term.focus();});}
}
function selectHost(host){
  if(!hosts.some(h=>h.available)){openProfile();return;}
  form.reset();
  for(const h of hosts){if(h.id===host?.id)form.elements.host.value=h.id;}
  form.elements.host.dispatchEvent(new Event('change'));
  form.elements.method.dispatchEvent(new Event('change'));
  dialog.showModal();
}
form.elements.host.onchange=()=>{
  const h=hosts.find(x=>x.id===form.elements.host.value);
  q('#target').textContent=h?h.user+'@'+h.host+':'+h.port:'';
};
form.elements.method.onchange=()=>{
  const key=form.elements.method.value==='key';
  q('#password-label').hidden=key;q('#key-fields').hidden=!key;
  form.elements.password.required=!key;form.elements.key.required=key;
};
q('#new').onclick=q('#empty-new').onclick=()=>selectHost();
q('#cancel').onclick=()=>dialog.close();
dialog.addEventListener('close',()=>form.reset());
q('#quick').onsubmit=e=>{
  e.preventDefault();
  const raw=q('#quick-input').value.trim();
  const h=hosts.find(h=>h.available&&[h.id,h.host,h.user+'@'+h.host,h.user+'@'+h.host+':'+h.port].includes(raw));
  if(!h){q('#quick-input').setCustomValidity('Выбери сервер из настроенного списка.');q('#quick-input').reportValidity();return;}
  selectHost(h);
};
q('#quick-input').oninput=e=>e.target.setCustomValidity('');
q('#login-form').onsubmit=async e=>{
  e.preventDefault();const f=e.currentTarget, error=q('#login-error'), token=f.elements.token.value;
  error.textContent='';f.reset();f.querySelector('button').disabled=true;
  try{
    const r=await fetch('/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
    if(!r.ok){error.textContent=(await r.json()).error;return;}
    await boot();
  }catch{error.textContent='Не удалось связаться с панелью.';}
  finally{f.querySelector('button').disabled=false;}
};
q('#logout').onclick=async()=>{
  for(const p of [...panes])p.remove();
  try{const r=await fetch('/logout',{method:'POST'});if(!r.ok)throw Error();location.reload();}
  catch{alert('Не удалось выйти из панели. Повтори попытку.');}
};
function renderProfiles(){
  hostList.replaceChildren();form.elements.host.replaceChildren();
  const groups=new Map();
  for(const h of hosts){
    const g=h.group||'Без группы';if(!groups.has(g))groups.set(g,[]);
    groups.get(g).push(h);
  }
  for(const [g,list] of [...groups].sort(([a],[b])=>a.localeCompare(b,'ru'))){
    const section=node('section');section.className='profile-group';section.append(node('h3',g));
    for(const h of list){
      const option=node('option',h.name);option.value=h.id;
      if(h.available)form.elements.host.append(option);
      const row=node('div');row.className='profile-row';
      const button=node('button',h.name);
      const endpoint=h.available?h.user+'@'+h.host+':'+h.port:'SSH-цель недоступна';
      button.append(node('small',endpoint));button.disabled=!h.available;button.onclick=()=>selectHost(h);
      if(h.notes){const note=node('small',h.notes);note.className='profile-note';button.append(note);}
      const edit=node('button','✎');edit.setAttribute('aria-label','Редактировать '+h.name);
      edit.onclick=()=>openProfile(h);
      row.append(button,edit);section.append(row);
    }
    hostList.append(section);
  }
  if(!hosts.length)hostList.append(node('p','Нет сохранённых профилей.'));
}
async function loadInventory(){
  const [inventory, source]=await Promise.all([fetch('/profiles'),fetch('/targets')]);
  if(inventory.status===401||source.status===401){login.hidden=false;app.hidden=true;return false;}
  if(!inventory.ok||!source.ok)throw Error('Не удалось загрузить профили');
  hosts=await inventory.json();targets=await source.json();renderProfiles();return true;
}
async function boot(){
  if(!await loadInventory())return;
  login.hidden=true;app.hidden=false;refresh();
}
function openProfile(h){
  editingId=h?.id??null;profileForm.reset();profileError.textContent='';
  q('#profile-title').textContent=h?'Редактировать профиль':'Новый профиль';
  profileForm.elements.target.replaceChildren();
  for(const t of targets){
    const o=node('option',(t.name?t.name+' · ':'')+t.user+'@'+t.host+':'+t.port);o.value=t.id;
    profileForm.elements.target.append(o);
  }
  if(h){
    for(const k of ['name','group','notes','target'])profileForm.elements[k].value=h[k]||'';
  }
  profileDelete.hidden=profileCopy.hidden=!editingId;
  profileSave.disabled=!targets.length;
  if(!targets.length)profileError.textContent='Не настроено ни одной разрешённой SSH-цели.';
  if(!profileDialog.open)profileDialog.showModal();
}
async function writeProfile(method){
  const pid=editingId, isDelete=method==='DELETE';
  const data=Object.fromEntries(new FormData(profileForm));
  profileError.textContent='';profileSave.disabled=profileDelete.disabled=profileCopy.disabled=true;
  try {
    const r=await fetch('/profiles'+(method==='POST'?'':'/'+encodeURIComponent(pid)),{
      method,headers:{'Content-Type':'application/json'},body:isDelete?undefined:JSON.stringify(data)
    });
    if(!r.ok)throw Error((await r.json()).error||'Не удалось сохранить');
    profileDialog.close();
    try {await loadInventory();}catch {q('#hosts').append(node('p','Изменения сохранены. Обнови страницу, чтобы их увидеть.'));}
  } catch(e) {profileError.textContent=e.message;}
  finally {profileSave.disabled=!targets.length;profileDelete.disabled=profileCopy.disabled=false;}
}
q('#manage-new').onclick=()=>openProfile();
q('#profile-cancel').onclick=()=>profileDialog.close();
profileForm.onsubmit=e=>{e.preventDefault();writeProfile(editingId?'PUT':'POST');};
profileCopy.onclick=()=>{
  if(!editingId)return;
  editingId=null;profileDelete.hidden=profileCopy.hidden=true;
  q('#profile-title').textContent='Копия профиля';
  profileForm.elements.name.value=(profileForm.elements.name.value.slice(0,90)+' (копия)');
  profileForm.elements.name.focus();
};
profileDelete.onclick=()=>{if(editingId&&confirm('Удалить профиль? Активная SSH-сессия не прервётся.'))writeProfile('DELETE');};
form.onsubmit=e=>{
  e.preventDefault();const h=hosts.find(x=>x.id===form.elements.host.value);
  if(!h?.available)return;
  const method=form.elements.method.value;
  const params={type:'connect',id:h.id,method,secret:method==='key'?form.elements.key.value:form.elements.password.value,passphrase:method==='key'?form.elements.passphrase.value:undefined};
  form.reset();dialog.close();openTerminal(h,params);
};
function openTerminal(h,params){
  const pane=node('div'), status=node('div','Подключение…'), mount=node('div');
  pane.className='pane';status.className='status';status.setAttribute('role','status');mount.className='terminal-wrap';pane.append(status,mount);terminalList.append(pane);
  const label=node('button',h.name||h.id), close=node('button','×'), tab=node('span');
  close.setAttribute('aria-label','Закрыть '+(h.name||h.id));tab.append(label,close);tabs.append(tab);
  const term=new Terminal({cursorBlink:true,theme:{background:'#070b14',foreground:'#e8eefc'},scrollback:2000,allowProposedApi:false});
  const fit=new FitAddon.FitAddon();term.loadAddon(fit);term.open(mount);fit.fit();
  const ws=new WebSocket('wss://'+location.host+'/ssh');ws.binaryType='arraybuffer';
  const p={pane,label,term,fit,ws,ready:false};panes.add(p);active=p;refresh();
  const resize=new ResizeObserver(()=>{if(active===p)fit.fit();});resize.observe(mount);
  p.remove=()=>{resize.disconnect();ws.close();term.dispose();pane.remove();tab.remove();panes.delete(p);if(active===p)active=[...panes].at(-1)||null;refresh();};
  label.onclick=()=>{active=p;refresh();};close.onclick=p.remove;
  ws.onopen=()=>{ws.send(JSON.stringify({...params,cols:term.cols,rows:term.rows}));params.secret='';params.passphrase=undefined;};
  ws.onmessage=e=>{
    if(typeof e.data!=='string'){term.write(new Uint8Array(e.data));return;}
    let msg;try{msg=JSON.parse(e.data);}catch{return;}
    status.textContent=msg.message;
    if(msg.type==='ready'){p.ready=true;refresh();}
    if(msg.type==='end'){p.ready=false;refresh();}
  };
  ws.onclose=()=>{params.secret='';params.passphrase=undefined;p.ready=false;if(status.textContent==='Подключено'||status.textContent==='Подключение…')status.textContent='Отключено';refresh();};
  term.onData(data=>{if(p.ready&&ws.readyState===1)ws.send(JSON.stringify({type:'input',data}));});
  term.onResize(({rows,cols})=>{if(p.ready&&ws.readyState===1)ws.send(JSON.stringify({type:'resize',rows,cols}));});
}
shortcut.onclick=e=>{
  if(e.target.tagName==='BUTTON'&&active?.ready&&active.ws.readyState===1){
    active.ws.send(JSON.stringify({type:'input',data:e.target.textContent}));active.term.focus();
  }
};
boot().catch(()=>{q('#login-error').textContent='Панель временно недоступна.';});
