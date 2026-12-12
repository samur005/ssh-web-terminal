'use strict';
const q=s=>document.querySelector(s), login=q('#login'), app=q('#app'), dialog=q('#connect'), form=q('#connect-form');
const hostList=q('#hosts'), tabs=q('#tabs'), terminalList=q('#terminals'), empty=q('#empty'), shortcut=q('#shortcuts');
let hosts=[], active=null;
const panes=new Set();
function node(tag,text){const e=document.createElement(tag);if(text)e.textContent=text;return e;}
function refresh(){
  for(const p of panes){p.pane.hidden=p!==active;p.label.setAttribute('aria-selected',String(p===active));}
  empty.hidden=panes.size>0;
  shortcut.querySelectorAll('button').forEach(b=>b.disabled=!active?.ready);
  if(active){requestAnimationFrame(()=>{if(!panes.has(active)||!active)return;active.fit.fit();active.term.focus();});}
}
function selectHost(host){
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
  const h=hosts.find(h=>[h.id,h.host,h.user+'@'+h.host,h.user+'@'+h.host+':'+h.port].includes(raw));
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
async function boot(){
  const r=await fetch('/hosts');
  if(r.status===401){login.hidden=false;app.hidden=true;return;}
  if(!r.ok)throw Error();
  hosts=await r.json();hostList.replaceChildren();form.elements.host.replaceChildren();
  for(const h of hosts){
    const button=node('button',h.name||h.id);button.append(node('small',h.user+'@'+h.host));button.onclick=()=>selectHost(h);hostList.append(button);
    const option=node('option',h.name||h.id);option.value=h.id;form.elements.host.append(option);
  }
  login.hidden=true;app.hidden=false;refresh();
}
form.onsubmit=e=>{
  e.preventDefault();const h=hosts.find(x=>x.id===form.elements.host.value);
  if(!h)return;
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
