'use strict';

const monEl=id=>document.getElementById(id);
const monDialog=monEl('monitor-dialog');
const monStatus=monEl('monitor-status');
let monRun=null;

function monNode(tag,text){const e=document.createElement(tag);e.textContent=text;return e;}
function monBytes(value){
  if(!Number.isFinite(value)||value<0)return '—';
  let x=value,idx=0;const units=['Б','КиБ','МиБ','ГиБ','ТиБ','ПиБ'];
  while(x>=1024&&idx<units.length-1){x/=1024;idx++;}
  return x.toLocaleString('ru-RU',{maximumFractionDigits:1})+' '+units[idx];
}
function monPercent(n){return Number.isFinite(n)?n.toLocaleString('ru-RU',{maximumFractionDigits:1})+' %':'—';}
function monUptime(seconds){
  if(!Number.isFinite(seconds))return '—';
  const days=Math.floor(seconds/86400),hours=Math.floor(seconds%86400/3600),minutes=Math.floor(seconds%3600/60);
  return [days?days+' д.':'',hours?hours+' ч.':'',minutes+' мин.'].filter(Boolean).join(' ');
}
function monStat(name,value,description){
  const card=monNode('section','');card.className='monitor-card';
  card.append(monNode('h3',name),monNode('strong',value));if(description)card.append(monNode('small',description));
  return card;
}
function monTable(id,headers,rows,empty){
  const element=monEl(id);
  if(!rows.length){element.replaceChildren(monNode('p',empty));return;}
  const t=monNode('table',''),head=t.createTHead().insertRow(),body=t.createTBody();
  for(const s of headers){const th=monNode('th',s);th.scope='col';head.append(th);}
  for(const row of rows){const line=body.insertRow();for(const s of row)line.append(monNode('td',s));}
  element.replaceChildren(t);
}
function displayMonitor(d){
  const mem=d.memory, pending=d.cpuPercent==null;
  const cpuInfo=[];
  if(Array.isArray(d.load))cpuInfo.push('Нагрузка: '+d.load.join(' / '));
  if(pending)cpuInfo.push('Ожидаю второй замер');
  monEl('monitor-summary').replaceChildren(
    monStat('CPU',monPercent(d.cpuPercent),cpuInfo.join(' · ')),
    monStat('RAM',monPercent(mem.used/mem.total*100),monBytes(mem.used)+' из '+monBytes(mem.total)),
    monStat('Swap',mem.swapTotal?monBytes(mem.swapUsed)+' / '+monBytes(mem.swapTotal):'Нет'),
    monStat('Аптайм',monUptime(d.uptimeSeconds))
  );
  monTable('monitor-disks',['Точка монтирования','Занято','Доступно','Использовано'],(d.disks||[]).map(x=>[x.mount,monBytes(x.used),monBytes(x.available),monPercent(x.percent)]),d.disks===null?'Команда df не вернула данные.':'Нет данных о локальных дисках.');
  monTable('monitor-network',['Интерфейс','Приём','Передача'],d.interfaces.map(x=>[x.name,x.rxBytesPerSecond==null?'—':monBytes(x.rxBytesPerSecond)+'/с',x.txBytesPerSecond==null?'—':monBytes(x.txBytesPerSecond)+'/с']),'Нет сетевых интерфейсов в отчёте.');
}
function endMonitor(run){
  if(!run)return;
  run.stopped=true;clearTimeout(run.timer);run.abort?.abort();
}
async function monPoll(run){
  if(monRun!==run||run.stopped||run.suspended||run.pending||!monDialog.open||document.hidden)return;
  run.pending=true;run.abort=new AbortController();
  try{
    const response=await fetch('/monitor',{headers:{'X-ABS-Monitor-Session':run.token},signal:run.abort.signal});
    const data=await response.json();
    if(monRun!==run||run.stopped||run.suspended)return;
    if(!response.ok){
      if([401,403,422].includes(response.status))endMonitor(run);
      throw new Error(data.error||'Сбор показателей не удался');
    }
    displayMonitor(data);
    monStatus.textContent='Обновлено: '+new Date().toLocaleTimeString('ru-RU');
  }catch(e){if(e.name!=='AbortError'&&monRun===run)monStatus.textContent=e.message||'Нет данных';}
  finally{
    run.pending=false;
    if(monRun===run&&!run.stopped&&!run.suspended&&monDialog.open&&!document.hidden)run.timer=setTimeout(()=>monPoll(run),3000);
  }
}
function openMonitor(token,label){
  endMonitor(monRun);
  monRun={token,stopped:false,suspended:false,pending:false,timer:null,abort:null};
  monEl('monitor-server').textContent=label;
  monStatus.textContent='Читаю показатели…';
  for(const id of ['monitor-summary','monitor-disks','monitor-network'])monEl(id).replaceChildren();
  if(!monDialog.open)monDialog.showModal();
  monPoll(monRun);
}
function notifyMonitorClosed(token){
  if(monRun?.token===token){endMonitor(monRun);monStatus.textContent='SSH-сессия закрыта.';}
}
monEl('monitor-close').onclick=()=>monDialog.close();
monDialog.addEventListener('close',()=>{endMonitor(monRun);monRun=null;});
document.addEventListener('visibilitychange',()=>{
  const run=monRun;if(!run||run.stopped)return;
  clearTimeout(run.timer);run.suspended=document.hidden;
  if(run.suspended)run.abort?.abort();else monPoll(run);
});
