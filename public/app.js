'use strict';
const q=s=>document.querySelector(s), login=q('#login'), app=q('#app'), dialog=q('#connect'), form=q('#connect-form');
const hostList=q('#hosts'), tabs=q('#tabs'), terminalList=q('#terminals'), empty=q('#empty'), shortcut=q('#shortcuts');
let hosts=[], targets=[], active=null, editingId=null;
const profileDialog=q('#profile-dialog'), profileForm=q('#profile-form'), profileError=q('#profile-error');
const profileSave=profileForm.querySelector('button[type="submit"]'), profileCopy=q('#profile-copy'), profileDelete=q('#profile-delete');
const panes=new Set();
const mobileLayout=matchMedia('(max-width: 700px), (pointer: coarse) and (max-height: 500px)');
const drawer=q('#server-sidebar'), drawerToggle=q('#mobile-servers'), drawerClose=q('#mobile-close-servers'), scrim=q('#drawer-scrim'), mobileHeader=q('#mobile-header'), mobileCommands=q('#mobile-commands');
let drawerOpen=false;
function setDrawer(requested,returnFocus=true){
  const mobile=mobileLayout.matches, open=mobile&&requested, wasOpen=drawerOpen;
  drawerOpen=open;
  app.classList.toggle('drawer-open',open);
  drawerToggle.setAttribute('aria-expanded',String(open));
  drawer.inert=mobile&&!open;
  scrim.hidden=!open;
  mobileHeader.inert=open;q('#terminal-main').inert=open;
  if(open){
    drawer.setAttribute('role','dialog');drawer.setAttribute('aria-modal','true');
    drawerClose.focus({preventScroll:true});
  }else{
    drawer.removeAttribute('role');drawer.removeAttribute('aria-modal');
    if(wasOpen&&mobile&&returnFocus)drawerToggle.focus({preventScroll:true});
  }
}
function toggleCommands(open){
  app.classList.toggle('show-mobile-commands',open);
  mobileCommands.setAttribute('aria-expanded',String(open));
}
drawerToggle.onclick=()=>setDrawer(!drawerOpen);
drawerClose.onclick=scrim.onclick=()=>setDrawer(false);
mobileCommands.onclick=()=>toggleCommands(mobileCommands.getAttribute('aria-expanded')!=='true');
mobileLayout.addEventListener('change',()=>{setDrawer(false,false);toggleCommands(false);});
document.addEventListener('keydown',e=>{
  if(!drawerOpen)return;
  if(e.key==='Escape'){e.preventDefault();setDrawer(false);return;}
  if(e.key!=='Tab')return;
  const items=[...drawer.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled)')].filter(el=>el.getClientRects().length);
  if(!items.length)return;
  if(e.shiftKey&&document.activeElement===items[0]){e.preventDefault();items.at(-1).focus();}
  if(!e.shiftKey&&document.activeElement===items.at(-1)){e.preventDefault();items[0].focus();}
});
function measureMobileViewport(){
  const vp=window.visualViewport;
  const height=Math.round(vp&&vp.scale===1?vp.height:window.innerHeight);
  document.documentElement.style.setProperty('--visible-height',height+'px');
}
window.addEventListener('resize',measureMobileViewport);
window.visualViewport?.addEventListener('resize',measureMobileViewport);
measureMobileViewport();
setDrawer(false,false);
const themes={
  night:{background:'#070b14',foreground:'#e8eefc',cursor:'#82aaff'},
  dracula:{background:'#282a36',foreground:'#f8f8f2',cursor:'#ff79c6',green:'#50fa7b',red:'#ff5555',blue:'#bd93f9'},
  monokai:{background:'#272822',foreground:'#f8f8f2',cursor:'#f8f8f0',green:'#a6e22e',red:'#f92672',blue:'#66d9ef'},
  light:{background:'#f7f8fb',foreground:'#1d2433',cursor:'#283548',green:'#135928',red:'#a41d20',blue:'#244fa3'}
};
function readLocal(key,fallback){try{const v=localStorage.getItem('abs-'+key);return v===null?fallback:JSON.parse(v);}catch{return fallback;}}
function writeLocal(key,value){try{localStorage.setItem('abs-'+key,JSON.stringify(value));return true;}catch{return false;}}
const themeSelect=q('#terminal-theme'), keybar=q('#keybar'), searchForm=q('#term-search'), snippetDialog=q('#snippets-dialog');
const mods={ctrl:false,alt:false};
const storedTheme=readLocal('theme','night');
themeSelect.value=Object.hasOwn(themes,storedTheme)?storedTheme:'night';
const fontSelect=q('#terminal-font'),fontStatus=q('#terminal-font-status');
const fallbackFont='ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const fontChoices={system:null,jetbrains:'JetBrains Mono',plex:'IBM Plex Mono'};
let appliedFont='system',terminalFont=fallbackFont,fontGeneration=0;
const storedFont=readLocal('font','system');
if(fontSelect)fontSelect.value=Object.hasOwn(fontChoices,storedFont)?storedFont:'system';
async function applyTerminalFont(choice){
  if(!Object.hasOwn(fontChoices,choice))return;
  const generation=++fontGeneration,family=fontChoices[choice];
  if(fontStatus){fontStatus.hidden=true;fontStatus.textContent='';}
  if(family){
    try{
      const faces=await document.fonts.load('14px "'+family+'"','AА0═');
      if(!faces.length)throw Error('Missing local font');
    }catch{
      if(generation!==fontGeneration)return;
      fontSelect.value=appliedFont;
      if(fontStatus){fontStatus.textContent='Не удалось загрузить шрифт.';fontStatus.hidden=false;}
      return;
    }
  }
  if(generation!==fontGeneration)return;
  appliedFont=choice;terminalFont=family?'"'+family+'", '+fallbackFont:fallbackFont;
  writeLocal('font',choice);
  for(const p of panes){p.term.options.fontFamily=terminalFont;if(p===active){p.fit.fit();p.term.refresh(0,p.term.rows-1);}}
}
if(fontSelect){
  fontSelect.onchange=()=>applyTerminalFont(fontSelect.value);
  if(fontSelect.value!=='system')applyTerminalFont(fontSelect.value);
}

let snippets=readLocal('snippets',[]);
if(!Array.isArray(snippets))snippets=[];
snippets=snippets.filter(s=>s&&typeof s.name==='string'&&typeof s.command==='string'&&s.command.length<=512&&!/[\x00-\x1f\x7f]/.test(s.command)).slice(0,30);
function inputToSSH(p,data){if(p?.ready&&p.ws.readyState===1)p.ws.send(JSON.stringify({type:'input',data}));}
function resetModifiers(){mods.ctrl=mods.alt=false;keybar.querySelectorAll('[data-mod]').forEach(b=>b.setAttribute('aria-pressed','false'));}
function inputWithModifiers(p,data){
  if(p!==active)return;
  if(mods.ctrl&&data.length===1){const code=data.toUpperCase().charCodeAt(0);if(code>=64&&code<=95)data=String.fromCharCode(code-64);else if(data===' ')data='\0';}
  if(mods.alt)data='\x1b'+data;
  resetModifiers();inputToSSH(p,data);
}
function node(tag,text){const e=document.createElement(tag);if(text)e.textContent=text;return e;}
function refresh(){
  for(const p of panes){p.pane.hidden=p!==active;p.label.setAttribute('aria-selected',String(p===active));}
  empty.hidden=panes.size>0;keybar.hidden=!active;
  q('#mobile-session-name').textContent=active?.label.textContent||'SSH Web Terminal';
  mobileCommands.hidden=!active;
  if(!active)toggleCommands(false);
  keybar.querySelectorAll('[data-key],[data-mod]').forEach(b=>b.disabled=!active?.ready);
  if(!active)searchForm.hidden=true;
  for(const p of panes){p.fileButton.disabled=p.monitorButton.disabled=p.servicesButton.disabled=p.gitButton.disabled=!p.ready||!p.fileToken;}
  shortcut.querySelectorAll('button').forEach(b=>b.disabled=!active?.ready);
  if(active){requestAnimationFrame(()=>{if(!active||!panes.has(active))return;active.fit.fit();if(!mobileLayout.matches&&searchForm.hidden&&!snippetDialog.open)active.term.focus();});}
}
function selectHost(host){
  setDrawer(false);
  if(!hosts.some(h=>h.available)){authState.managedServers?openServerForm():openProfile();return;}
  form.reset();
  for(const h of hosts){if(h.id===host?.id)form.elements.host.value=h.id;}
  form.elements.host.dispatchEvent(new Event('change'));
  dialog.showModal();
}
let jumpFields=[];
function renderJumpFields(h){
  const area=q('#jump-fields');area.replaceChildren();jumpFields=[];
  const chain=h?.jumps||[];area.hidden=!chain.length;
  for(const [index,hop] of chain.entries()){
    const f=node('fieldset');f.className='jump-hop';
    f.append(node('legend','Jump host '+(index+1)+': '+hop.user+'@'+hop.host+':'+hop.port));
    const method=node('select');
    for(const [value,title] of [['password','Пароль'],['key','Приватный SSH-ключ']]){
      const option=node('option',title);option.value=value;method.append(option);
    }
    const label=(title,field)=>{const box=node('label',title);box.append(field);f.append(box);return box;};
    label('Способ входа',method);
    const pw=node('input');pw.type='password';pw.autocomplete='off';pw.maxLength=16384;
    const password=label('Пароль jump host',pw);
    const key=node('textarea');key.rows=3;key.spellcheck=false;key.autocomplete='off';key.maxLength=16384;
    const priv=label('Приватный ключ jump host',key);
    const pass=node('input');pass.type='password';pass.autocomplete='off';pass.maxLength=4096;
    const phrase=label('Passphrase ключа jump host',pass);
    function change(){const k=method.value==='key';password.hidden=k;priv.hidden=phrase.hidden=!k;pw.required=!k;key.required=k;if(k)pw.value='';else key.value=pass.value='';}
    method.onchange=change;change();jumpFields.push({id:hop.id,method,pw,key,pass});area.append(f);
  }
}
form.elements.host.onchange=()=>{
  const h=hosts.find(x=>x.id===form.elements.host.value);
  q('#target').textContent=h?h.user+'@'+h.host+':'+h.port:'';
  renderJumpFields(h);
  const saved=q('#connect-saved');saved.hidden=saved.disabled=!h?.savedPassword;
  const savedKey=q('#connect-saved-key');savedKey.hidden=savedKey.disabled=!h?.savedKey;
  form.elements.method.value=h?.authMethod==='key'?(h.savedKey?'saved-key':'key'):h?.savedPassword?'saved':'password';
  form.elements.method.dispatchEvent(new Event('change'));
};
form.elements.method.onchange=()=>{
  const key=form.elements.method.value==='key';
  const manual=form.elements.method.value==='password';
  q('#password-label').hidden=!manual;q('#key-fields').hidden=!key;
  form.elements.password.required=manual;form.elements.key.required=key;
};
q('#empty-new').onclick=()=>selectHost();
q('#cancel').onclick=()=>dialog.close();
dialog.addEventListener('close',()=>{form.reset();renderJumpFields(null);});
q('#quick').onsubmit=e=>{
  e.preventDefault();
  const raw=q('#quick-input').value.trim();
  const h=hosts.find(h=>h.available&&[h.id,h.host,h.user+'@'+h.host,h.user+'@'+h.host+':'+h.port].includes(raw));
  if(!h){q('#quick-input').setCustomValidity('Выбери сервер из настроенного списка.');q('#quick-input').reportValidity();return;}
  selectHost(h);
};
q('#quick-input').oninput=e=>e.target.setCustomValidity('');
const accountDialog=q('#account-dialog'),accountForm=q('#account-form');
let authState={configured:true};
const loginForm=q('#login-form'),loginEye=q('#login-show-password'),loginSave=q('#login-save-label');
const browserCanStore=()=>typeof window.PasswordCredential==='function'&&typeof navigator.credentials?.store==='function';
function setLoginPasswordVisible(visible){
  if(!loginEye)return;
  loginForm.elements.password.type=visible?'text':'password';
  loginEye.setAttribute('aria-pressed',String(visible));
  loginEye.title=visible?'Скрыть пароль':'Показать пароль';
  q('#login-eye-slash')?.toggleAttribute('hidden',!visible);
}
if(loginEye)loginEye.onclick=()=>setLoginPasswordVisible(loginForm.elements.password.type==='password');

async function readAuthState(){
  const r=await fetch('/auth-state');
  if(!r.ok)throw Error('Не удалось проверить состояние входа.');
  authState=await r.json();
  q('#server-add').hidden=!authState.managedServers;
  q('#login-hint').hidden=authState.configured;
  if(loginSave)loginSave.hidden=!authState.configured||!browserCanStore();
  if(loginForm.elements.savePassword)loginForm.elements.savePassword.disabled=!authState.configured||!browserCanStore();
  loginForm.elements.password.autocomplete=authState.configured?'current-password':'off';
  q('#login-password-label').textContent=authState.configured?'Пароль':'Код установки';
  if(!authState.configured)q('#login-form').elements.username.value='admin';
}
function openAccountForm(){
  setDrawer(false);accountForm.reset();
  accountForm.elements.username.value=authState.username||'admin';
  q('#account-current-label').textContent=authState.configured?'Текущий пароль':'Код установки';
  q('#account-result').textContent='';
  if(!accountDialog.open)accountDialog.showModal();
}
q('#account-open').onclick=openAccountForm;
q('#account-close').onclick=()=>accountDialog.close();
accountDialog.addEventListener('close',()=>accountForm.reset());
accountForm.onsubmit=async e=>{
  e.preventDefault();const f=e.currentTarget, result=q('#account-result'), submit=f.querySelector('button[type=submit]');
  const {username,current,password,confirm}=Object.fromEntries(new FormData(f));
  if(password!==confirm){result.textContent='Пароли не совпадают.';return;}
  result.textContent='';submit.disabled=true;
  try{
    const r=await fetch('/account',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,current,password})});
    if(!r.ok){result.textContent=(await r.json()).error;return;}
    for(const p of [...panes])p.remove();
    await readAuthState();
    f.reset();f.elements.username.value=username;
    q('#account-current-label').textContent='Текущий пароль';
    result.textContent='Логин и пароль сохранены.';
  }catch{result.textContent='Не удалось связаться с панелью.';}
  finally{submit.disabled=false;}
};
loginForm.onsubmit=async e=>{
  e.preventDefault();const f=e.currentTarget, error=q('#login-error'), submit=f.querySelector('button[type=submit]')||f.querySelector('button:not([type])');
  const {username,password}=Object.fromEntries(new FormData(f));
  const shouldSave=authState.configured&&f.elements.savePassword?.checked&&browserCanStore();
  error.textContent='';setLoginPasswordVisible(false);submit.disabled=true;
  if(loginEye)loginEye.disabled=true;
  try{
    const r=await fetch('/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})});
    if(!r.ok){error.textContent=(await r.json()).error;return;}
    if(shouldSave)try{
      Promise.resolve(navigator.credentials.store(new window.PasswordCredential({id:username,password}))).catch(()=>{});
    }catch{}
    await boot();
  }catch{error.textContent='Не удалось связаться с панелью.';}
  finally{f.elements.password.value='';submit.disabled=false;if(loginEye)loginEye.disabled=false;}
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
      edit.onclick=()=>h.managed?openServerForm(h):openProfile(h);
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
  await readAuthState();
  if(!await loadInventory())return;
  login.hidden=true;app.hidden=false;refresh();
  if(!authState.configured)openAccountForm();
}
const serverDialog=q('#server-edit'),serverForm=q('#server-form'),serverError=q('#server-error');
const serverTrust=q('#server-trust'),serverTrustForm=q('#server-trust-form');
let managedEditing=null,knownServer=null,pendingTrust=null,serverFormVersion=0;
const revealDialog=q('#server-reveal'),revealForm=q('#server-reveal-form'),passwordEye=q('#server-password-eye'),passwordDisplay=q('#server-password-display');
let passwordHideTimer,revealVersion=0;
function hideSavedPassword(){
  clearTimeout(passwordHideTimer);
  passwordDisplay.value='';passwordDisplay.type='password';
  passwordEye.setAttribute('aria-pressed','false');
  passwordEye.setAttribute('aria-label','Показать сохранённый пароль SSH');passwordEye.title='Показать пароль';
  q('#server-password-eye-slash').hidden=true;
}
passwordEye.onclick=()=>{
  if(passwordDisplay.type==='text'){hideSavedPassword();return;}
  if(!knownServer?.savedPassword||!managedEditing)return;
  revealVersion++;revealForm.reset();q('#server-reveal-error').textContent='';revealDialog.showModal();
};
q('#server-reveal-cancel').onclick=()=>revealDialog.close();
revealDialog.addEventListener('close',()=>{revealVersion++;revealForm.reset();});
document.addEventListener('visibilitychange',()=>{if(document.hidden){revealVersion++;hideSavedPassword();}});
revealForm.onsubmit=async e=>{
  e.preventDefault();
  const version=++revealVersion,id=managedEditing,current=revealForm.elements.current.value,submit=e.submitter;
  revealForm.elements.current.value='';
  submit.disabled=true;
  const error=q('#server-reveal-error');error.textContent='';
  try{
    const r=await fetch('/managed-servers/'+encodeURIComponent(id)+'/reveal-password',{
      method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify({current})
    });
    const data=await r.json();
    if(version!==revealVersion||!revealDialog.open||id!==managedEditing||document.hidden)return;
    if(!r.ok)throw Error(data.error||'Не удалось показать пароль.');
    revealDialog.close();
    passwordDisplay.value=data.password;passwordDisplay.type='text';
    passwordEye.setAttribute('aria-pressed','true');
    passwordEye.setAttribute('aria-label','Скрыть сохранённый пароль SSH');passwordEye.title='Скрыть пароль';
    q('#server-password-eye-slash').hidden=false;
    passwordHideTimer=setTimeout(hideSavedPassword,30000);
  }catch(e){if(version===revealVersion&&revealDialog.open)error.textContent=e.message;}
  finally{submit.disabled=false;}
};
function updateServerAuthFields(){
  const f=serverForm.elements,key=f.authMethod.value==='key';
  q('#server-password-fields').hidden=key;
  q('#server-key-fields').hidden=!key;
  f.password.disabled=f.savePassword.disabled=key;
  f.key.disabled=f.passphrase.disabled=f.saveKey.disabled=!key;
  if(key)f.password.value='';
  else f.key.value=f.passphrase.value='';
}
serverForm.elements.authMethod.onchange=updateServerAuthFields;
async function openServerForm(h){
  setDrawer(false);const version=++serverFormVersion;managedEditing=h?.id??null;knownServer=null;serverForm.reset();serverError.textContent='';
  q('#server-edit-title').textContent=h?'Редактировать сервер':'Добавить сервер';
  q('#server-delete').hidden=!h;q('#server-keep').hidden=true;q('#server-key-keep').hidden=true;q('#server-saved-password').hidden=true;hideSavedPassword();updateServerAuthFields();
  const buttons=[...serverForm.querySelectorAll('button[type=submit]')];
  for(const b of buttons)b.disabled=!!h;
  if(!serverDialog.open)serverDialog.showModal();
  if(!h)return;
  try{
    const r=await fetch('/managed-servers/'+encodeURIComponent(h.id));
    if(!r.ok)throw Error((await r.json()).error);
    const v=await r.json();
    if(version!==serverFormVersion||managedEditing!==h.id||!serverDialog.open)return;
    knownServer=v;
    for(const k of ['name','host','port','user'])serverForm.elements[k].value=v[k];
    serverForm.elements.authMethod.value=v.authMethod==='key'?'key':'password';
    serverForm.elements.savePassword.checked=v.savedPassword;
    serverForm.elements.saveKey.checked=!!v.savedKey;
    q('#server-key-keep').hidden=!v.savedKey;q('#server-saved-password').hidden=q('#server-keep').hidden=!v.savedPassword;updateServerAuthFields();
    for(const b of buttons)b.disabled=false;
  }catch(e){serverError.textContent=e.message||'Не удалось открыть сервер.';}
}
q('#server-add').onclick=()=>openServerForm();
q('#server-close').onclick=()=>serverDialog.close();
serverDialog.addEventListener('close',()=>{serverFormVersion++;managedEditing=knownServer=pendingTrust=null;serverForm.reset();hideSavedPassword();if(revealDialog.open)revealDialog.close();if(serverTrust.open)serverTrust.close();});
q('#server-trust-cancel').onclick=()=>serverTrust.close();
function serverButtons(disabled){for(const b of serverForm.querySelectorAll('button[type=submit]'))b.disabled=disabled;}
serverTrust.addEventListener('close',()=>{if(pendingTrust){pendingTrust=null;serverButtons(false);}});
serverTrustForm.onsubmit=e=>{
  e.preventDefault();const p=pendingTrust;pendingTrust=null;serverTrust.close();
  if(p&&serverDialog.open&&p.version===serverFormVersion)saveManagedServer(p);
};

q('#server-delete').onclick=async()=>{
  if(!managedEditing||!confirm('Удалить сервер и сохранённые данные входа?'))return;
  try{
    const r=await fetch('/managed-servers/'+encodeURIComponent(managedEditing),{method:'DELETE'});
    if(!r.ok)throw Error((await r.json()).error);
    serverDialog.close();await loadInventory();
  }catch(e){serverError.textContent=e.message;}
};
serverForm.onsubmit=async e=>{
  e.preventDefault();serverError.textContent='';
  const {name,host,port,user,password,key,passphrase,authMethod}=Object.fromEntries(new FormData(serverForm));
  const connect=e.submitter?.value==='connect';
  const saveKey=serverForm.elements.saveKey.checked;
  const keepKey=saveKey&&knownServer?.savedKey&&knownServer.host===host.trim()&&knownServer.port===Number(port)&&knownServer.user===user.trim();
  if(authMethod==='key'&&(connect||saveKey)&&!key?.trim()&&!keepKey){
    serverError.textContent='Введи приватный SSH-ключ для подключения.';
    serverForm.elements.key.focus();return;
  }
  if(authMethod==='key'&&key&&new TextEncoder().encode(key).length>16384){
    serverError.textContent='Слишком большой SSH-ключ.';return;
  }
  const p={id:managedEditing,connect,password,key:connect?key:undefined,passphrase:connect?passphrase:undefined,version:serverFormVersion,
    body:{name,host:host.trim(),port:Number(port),user,authMethod,
      ...(authMethod==='password'?{savePassword:serverForm.elements.savePassword.checked}:{saveKey,...(saveKey&&key?.trim()?{privateKey:key,passphrase}: {})})}};
  serverButtons(true);
  if(knownServer?.host===p.body.host&&knownServer.port===p.body.port){
    p.body.fingerprint=knownServer.fingerprint;await saveManagedServer(p);return;
  }
  try{
    const r=await fetch('/managed-servers/check-key',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({host:p.body.host,port:p.body.port})});
    const result=await r.json();
    if(p.version!==serverFormVersion||!serverDialog.open)return;
    if(!r.ok||!result.fingerprint)throw Error(result.error||'Не удалось проверить ключ сервера.');
    p.body.fingerprint=result.fingerprint;pendingTrust=p;
    q('#server-trust-target').textContent=(p.body.host.includes(':')?'['+p.body.host+']':p.body.host)+':'+p.body.port;
    serverTrust.showModal();
  }catch(e){
    if(p.version===serverFormVersion&&serverDialog.open){serverError.textContent=e.message;serverButtons(false);}
  }
};
async function saveManagedServer(p){
  const {id,connect,password,key,passphrase,body,version}=p;
  try{
    const r=await fetch('/managed-servers'+(id?'/'+encodeURIComponent(id):''),{
      method:id?'PUT':'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...body,...(body.savePassword?{password}:{})})
    });
    if(!r.ok)throw Error((await r.json()).error);
    const h=await r.json();
    if(version!==serverFormVersion||!serverDialog.open){await loadInventory();return;}
    serverDialog.close();await loadInventory();
    if(connect){
      if(body.authMethod==='key'&&h.savedKey)openTerminal(h,{type:'connect',id:h.id,method:'saved-key',jumps:[]});
      else if(body.authMethod==='key')openTerminal(h,{type:'connect',id:h.id,method:'key',secret:key,passphrase,jumps:[]});
      else if(h.savedPassword)openTerminal(h,{type:'connect',id:h.id,method:'saved',jumps:[]});
      else if(password)openTerminal(h,{type:'connect',id:h.id,method:'password',secret:password,jumps:[]});
      else selectHost(h);
    }
  }catch(e){if(version===serverFormVersion)serverError.textContent=e.message||'Не удалось сохранить сервер.';}
  finally{if(version===serverFormVersion){const f=serverForm.elements;f.password.value=f.key.value=f.passphrase.value='';serverButtons(false);}}
}
function openProfile(h){
  setDrawer(false);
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
  const params={type:'connect',id:h.id,method,secret:['saved','saved-key'].includes(method)?undefined:method==='key'?form.elements.key.value:form.elements.password.value,passphrase:method==='key'?form.elements.passphrase.value:undefined};
  params.jumps=jumpFields.map(x=>({id:x.id,method:x.method.value,secret:x.method.value==='key'?x.key.value:x.pw.value,passphrase:x.method.value==='key'?x.pass.value:undefined}));
  if(new TextEncoder().encode(JSON.stringify(params)).length>115000){alert('Слишком большой объём ключей для маршрута.');return;}
  const allowReconnect=form.elements.reconnect.checked;
  form.reset();dialog.close();openTerminal(h,params,allowReconnect);
};
function openTerminal(h,params,allowReconnect=false){
  const pane=node('div'), status=node('div','Подключение…'), mount=node('div');
  const fileButton=node('button','Файлы SFTP'),monitorButton=node('button','Мониторинг'),servicesButton=node('button','Службы'),gitButton=node('button','Git'),bar=node('div'),tools=node('div');fileButton.type=monitorButton.type=servicesButton.type=gitButton.type='button';bar.className='session-bar';tools.className='session-tools';tools.append(fileButton,monitorButton,servicesButton,gitButton);
  pane.className='pane';status.className='status';status.setAttribute('role','status');mount.className='terminal-wrap';bar.append(status,tools);pane.append(bar,mount);terminalList.append(pane);
  const label=node('button',h.name||h.id), close=node('button','×'), tab=node('span');
  label.className='tab-label'; close.setAttribute('aria-label','Закрыть '+(h.name||h.id));tab.append(label,close);tabs.append(tab);
  const term=new Terminal({cursorBlink:true,fontFamily:terminalFont,theme:themes[themeSelect.value],scrollback:2000,allowProposedApi:false});
  const fit=new FitAddon.FitAddon(), search=new SearchAddon.SearchAddon();term.loadAddon(fit);term.loadAddon(search);term.open(mount);fit.fit();
  const p={pane,label,term,fit,ws:null,fileButton,monitorButton,servicesButton,gitButton,search,ready:false};
  let retries=0,hadReady=false,retryTimer,stableTimer,removed=false;
  function dropAuth(){params.secret='';params.passphrase=undefined;params.jumps=[];}panes.add(p);active=p;refresh();
  fileButton.onclick=()=>{if(p.fileToken&&p.ready)openFiles(p.fileToken);};
  monitorButton.onclick=()=>{if(p.fileToken&&p.ready)openMonitor(p.fileToken,h.name||h.id);};
  servicesButton.onclick=()=>{if(p.fileToken&&p.ready)openServices(p.fileToken,h.name||h.id);};
  gitButton.onclick=()=>{if(p.fileToken&&p.ready)openGitView(p.fileToken,h.name||h.id);};
  const resize=new ResizeObserver(()=>{if(active===p)fit.fit();});resize.observe(mount);
  p.remove=()=>{removed=true;clearTimeout(retryTimer);clearTimeout(stableTimer);dropAuth();resize.disconnect();p.ws?.close();term.dispose();pane.remove();tab.remove();panes.delete(p);if(active===p)active=[...panes].at(-1)||null;refresh();};
  label.onclick=()=>{if(active!==p){active?.search.clearDecorations();searchForm.hidden=true;resetModifiers();}active=p;refresh();};close.onclick=p.remove;
  function openSocket(){
    if(removed)return;
    const ws=new WebSocket('wss://'+location.host+'/ssh');ws.binaryType='arraybuffer';p.ws=ws;
    let endMessage=null;
    ws.onopen=()=>{
      if(removed)return;
      ws.send(JSON.stringify({...params,cols:term.cols,rows:term.rows}));
      if(!allowReconnect)dropAuth();
    };
    ws.onmessage=e=>{
      if(removed||p.ws!==ws)return;
      if(typeof e.data!=='string'){term.write(new Uint8Array(e.data));return;}
      let msg;try{msg=JSON.parse(e.data);}catch{return;}
      status.textContent=msg.message;
      if(msg.type==='ready'){
        p.ready=true;hadReady=true;p.fileToken=msg.fileToken;
        clearTimeout(stableTimer);stableTimer=setTimeout(()=>{retries=0;},30000);
        refresh();
      }
      if(msg.type==='end'){endMessage=msg;p.ready=false;refresh();}
    };
    ws.onclose=e=>{
      clearTimeout(stableTimer);
      if(p.fileToken){notifyFilesClosed(p.fileToken);notifyMonitorClosed(p.fileToken);notifyServicesClosed(p.fileToken);notifyGitClosed(p.fileToken);p.fileToken=null;}
      p.ready=false;
      if(removed)return;
      const delay=ABSReconnect.next({allowed:allowReconnect&&(['saved','saved-key'].includes(params.method)||Boolean(params.secret)),hadReady,attempts:retries,code:e.code,serverEnd:endMessage});
      if(delay!==null){
        retries++;status.textContent='Переподключение '+retries+'/'+ABSReconnect.max+' через '+delay/1000+' с';
        retryTimer=setTimeout(openSocket,delay);
      }else{
        dropAuth();
        status.textContent=endMessage?.message||(retries?'Не удалось переподключиться':'Отключено');
      }
      refresh();
    };
  }
  term.onData(data=>inputWithModifiers(p,data));
  term.onResize(({rows,cols})=>{if(p.ready&&p.ws?.readyState===1)p.ws.send(JSON.stringify({type:'resize',rows,cols}));});
  openSocket();
}
shortcut.onclick=e=>{
  if(e.target.tagName==='BUTTON'&&active?.ready&&active.ws.readyState===1){
    inputToSSH(active,e.target.textContent);active.term.focus();
  }
};
const keycodes={esc:'\x1b',tab:'\t',up:'\x1b[A',down:'\x1b[B',right:'\x1b[C',left:'\x1b[D',home:'\x1b[H',end:'\x1b[F'};
const appKeycodes={up:'\x1bOA',down:'\x1bOB',right:'\x1bOC',left:'\x1bOD',home:'\x1bOH',end:'\x1bOF'};
const modifiedKey={up:'A',down:'B',right:'C',left:'D',home:'H',end:'F'};
keybar.onclick=e=>{
  const {key,mod}=e.target.dataset;
  if(!active?.ready||(!key&&!mod))return;
  if(mod){
    mods[mod]=!mods[mod];
    e.target.setAttribute('aria-pressed',String(mods[mod]));
  } else {
    let code=active.term.modes.applicationCursorKeysMode&&appKeycodes[key]||keycodes[key];
    if(modifiedKey[key]&&(mods.alt||mods.ctrl))code='\x1b[1;'+(1+(mods.alt?2:0)+(mods.ctrl?4:0))+modifiedKey[key];
    else if(mods.alt)code='\x1b'+code;
    inputToSSH(active,code);resetModifiers();
  }
  if(!mobileLayout.matches||mod)active.term.focus();
};
themeSelect.onchange=()=>{
  const theme=themes[themeSelect.value];if(!theme)return;
  for(const p of panes)p.term.options.theme=theme;
  writeLocal('theme',themeSelect.value);
};
function showSearch(){if(!active)return;searchForm.hidden=false;searchForm.elements.search.focus();}
function advanceSearch(previous){
  const v=searchForm.elements.search.value;if(!active||!v)return;
  const found=previous?active.search.findPrevious(v):active.search.findNext(v);
  q('#search-status').textContent=found?'':'Не найдено';
}
q('#search-open').onclick=showSearch;
searchForm.onsubmit=e=>{e.preventDefault();advanceSearch(false);};
q('#search-prev').onclick=()=>advanceSearch(true);
q('#search-close').onclick=()=>{searchForm.hidden=true;active?.search.clearDecorations();active?.term.focus();};
function renderSnippets(){
  const list=q('#custom-snippets');list.replaceChildren();
  for(const [i,s] of snippets.entries()){
    const row=node('div');row.className='file-row';
    const insert=node('button',s.name);insert.type='button';insert.title=s.command;
    insert.onclick=()=>{if(active?.ready){inputToSSH(active,s.command);snippetDialog.close();active.term.focus();}};
    const remove=node('button','Удалить');remove.type='button';
    remove.onclick=()=>{const next=snippets.filter((_,k)=>k!==i);if(writeLocal('snippets',next)){snippets=next;renderSnippets();}};
    row.append(insert,remove);list.append(row);
  }
  if(!snippets.length)list.append(node('p','Сохранённых шаблонов пока нет.'));
}
q('#snippet-open').onclick=()=>{if(active){renderSnippets();snippetDialog.showModal();}};
q('#snippets-close').onclick=()=>snippetDialog.close();
q('#snippet-form').onsubmit=e=>{
  e.preventDefault();const f=e.currentTarget, name=f.elements.name.value.trim(), command=f.elements.command.value;
  const error=q('#snippet-status');
  if(!name||!command.trim()||/[\x00-\x1f\x7f]/.test(command)){error.textContent='Укажи название и одну строку команды.';return;}
  if(snippets.length>=30){error.textContent='Лимит: 30 шаблонов.';return;}
  const next=[...snippets,{name,command}];
  if(!writeLocal('snippets',next)){error.textContent='Браузер запретил сохранить шаблон.';return;}
  snippets=next;error.textContent='';f.reset();renderSnippets();
};
boot().catch(()=>{q('#login-error').textContent='Панель временно недоступна.';});
