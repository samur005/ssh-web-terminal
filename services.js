'use strict';

const TIMEOUT=8000, OUTPUT_LIMIT=96*1024, MAX_ITEMS=150;
const DOCKER_LIST="LC_ALL=C docker ps -a --no-trunc --format '{{json .}}'";
const UNITS=['remnawave.service','remnanode.service','remnawave-node.service','remnawave-panel.service','remnawave-x.service','remnawave-x-node.service'];
const SYSTEMD_LIST='LC_ALL=C systemctl --no-pager --no-legend --plain list-units --all --type=service -- '+UNITS.join(' ');
const dockerId=/^[a-f0-9]{64}$/;
class ServicesError extends Error{constructor(message,status=502){super(message);this.status=status;}}
function text(value,limit=300){return String(value??'').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,limit);}
function remna(value){return /(?:^|[^a-z0-9])(?:remnawave(?:-?x)?|remnanode)(?:[^a-z0-9]|$)/i.test(value);}
function dockerRows(raw){
  const rows=[];const seen=new Set();
  for(const line of raw.split(/\r?\n/)){
    if(rows.length>=MAX_ITEMS)break;
    let row;try{row=JSON.parse(line);}catch{continue;}
    if(!row||typeof row.ID!=='string'||!dockerId.test(row.ID)||seen.has(row.ID))continue;
    seen.add(row.ID);
    const name=text(row.Names,160), image=text(row.Image,180);
    rows.push({kind:'docker',id:row.ID,name,image,state:text(row.State,40),detail:text(row.Status,160),ports:text(row.Ports,300),remnawave:remna(name)||remna(image)});
  }
  return rows.sort((a,b)=>a.name.localeCompare(b.name));
}
function systemdRows(raw){
  const rows=[];const seen=new Set();
  for(const line of raw.split(/\r?\n/)){
    const parts=line.trim().split(/\s+/,5);
    const [unit,load,active,sub]=parts;
    if(!UNITS.includes(unit)||load==='not-found'||!active||!sub||seen.has(unit))continue;
    seen.add(unit);rows.push({kind:'systemd',id:unit,name:unit,state:text(active,32),detail:text(sub,32),remnawave:true});
  }
  return rows;
}
function runSSHCommand(ssh,command,{keepTail=false,timeout=TIMEOUT}={}){
  return new Promise((resolve,reject)=>{
    let ch=null,done=false,total=0,truncated=false;const out=[],err=[];
    const timer=setTimeout(()=>finish(new ServicesError('Сервер не ответил вовремя.')),timeout);
    function finish(error,value){
      if(done)return;done=true;clearTimeout(timer);
      if(error){try{ch?.close();}catch{}reject(error);}else resolve(value);
    }
    const add=(arr,chunk)=>{
      if(done)return;
      if(chunk.length>OUTPUT_LIMIT){chunk=keepTail?chunk.subarray(chunk.length-OUTPUT_LIMIT):chunk.subarray(0,OUTPUT_LIMIT);truncated=true;}
      if(!keepTail&&total+chunk.length>OUTPUT_LIMIT){chunk=chunk.subarray(0,Math.max(0,OUTPUT_LIMIT-total));truncated=true;}
      if(chunk.length){total+=chunk.length;arr.push(chunk);}
      while(total>OUTPUT_LIMIT){
        const src=(arr===out?err:out).length?(arr===out?err:out):arr, first=src[0], drop=Math.min(first.length,total-OUTPUT_LIMIT);
        total-=drop;if(drop===first.length)src.shift();else src[0]=first.subarray(drop);
        truncated=true;
      }
    };
    try{ssh.exec(command,(error,c)=>{
      if(done){try{c?.close();}catch{}return;}
      if(error)return finish(new ServicesError('SSH-сервер не разрешил запуск команды.'));
      ch=c;ch.on('data',d=>add(out,d));ch.stderr.on('data',d=>add(err,d));
      ch.on('error',()=>finish(new ServicesError('SSH-канал закрыт.')));
      ch.on('close',(code,signal)=>finish(null,{code:typeof code==='number'?code:signal?1:0,stdout:Buffer.concat(out).toString('utf8'),stderr:Buffer.concat(err).toString('utf8'),truncated}));
    });}catch{finish(new ServicesError('Не удалось открыть SSH-канал.'));}
  });
}
function inaccessible(result,tool){
  if(result.code===127)return tool==='docker'?'Docker CLI не найден.':'systemd недоступен.';
  if(/permission denied|access denied|insufficient permissions/i.test(result.stderr))return 'У SSH-пользователя нет доступа.';
  return tool==='docker'?'Не удалось получить данные Docker. Проверь доступ к Docker daemon.':'Не удалось получить список служб systemd.';
}
async function inventory(ssh,view){
  if(!['docker','remnawave'].includes(view))throw new ServicesError('Неизвестный раздел.',400);
  const items=[],warnings=[];let truncated=false;
  async function inspect(command,label,parse){
    try{
      const data=await runSSHCommand(ssh,command);
      if(data.code!==0){warnings.push(inaccessible(data,label));return;}
      const rows=parse(data.stdout);
      if(data.truncated||rows.length===MAX_ITEMS)truncated=true;
      items.push(...rows);
    }catch(error){warnings.push(error instanceof ServicesError?error.message:'Команда чтения завершилась ошибкой.');}
  }
  await inspect(DOCKER_LIST,'docker',dockerRows);
  if(view==='remnawave')await inspect(SYSTEMD_LIST,'systemd',systemdRows);
  return {items:view==='remnawave'?items.filter(x=>x.remnawave):items,warnings:[...new Set(warnings)],truncated};
}
function stripControls(logs){
  return logs.replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g,'').replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'');
}
async function logs(ssh,item){
  if(!item||typeof item.id!=='string')throw new ServicesError('Выбери запись из списка.',400);
  const {kind,id}=item;
  let cmd;
  if(kind==='docker'&&dockerId.test(id))cmd='LC_ALL=C docker logs --timestamps --tail 100 -- '+id;
  else if(kind==='systemd'&&UNITS.includes(id))cmd='LC_ALL=C journalctl --no-pager --output=short-iso --lines=100 --unit='+id;
  else throw new ServicesError('Неизвестный контейнер или служба.',400);
  const data=await runSSHCommand(ssh,cmd,{keepTail:true});
  if(data.code!==0)throw new ServicesError(/permission denied|access denied/i.test(data.stderr)?'У SSH-пользователя нет доступа к журналу.':'Не удалось прочитать журнал.');
  if(kind==='systemd'&&/insufficient permissions|not seeing messages from other users/i.test(data.stderr)&&!data.stdout.trim())throw new ServicesError('У SSH-пользователя нет доступа к журналу.');
  const output=stripControls([data.stdout,data.stderr].filter(Boolean).join('\n'));
  const lines=output.split('\n');if(lines.at(-1)==='')lines.pop();
  return {text:lines.slice(-100).join('\n'),truncated:data.truncated||lines.length>100};
}
const CONTROL_NAME=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
function parseControlTargets(raw=''){
  const allow=new Set(), values=raw.split(',').map(x=>x.trim()).filter(Boolean);
  if(values.length>50)throw Error('PANEL_SERVICE_CONTROLS: a maximum of 50 targets is supported');
  for(const entry of values){
    const [kind,name,...rest]=entry.split(':');
    if(rest.length||!((kind==='docker'&&CONTROL_NAME.test(name||''))||(kind==='systemd'&&UNITS.includes(name))))
      throw Error('PANEL_SERVICE_CONTROLS: specify exact docker:container or supported systemd:unit');
    allow.add(entry);
  }
  return allow;
}
function allowedActions(item,allow){
  if(!item||!allow.has(item.kind+':'+item.name))return [];
  if(item.kind==='docker'&&dockerId.test(item.id)){
    if(item.state==='running')return ['stop','restart'];
    if(['exited','created'].includes(item.state))return ['start'];
  }
  if(item.kind==='systemd'&&UNITS.includes(item.id)&&item.name===item.id&&['active','inactive','failed'].includes(item.state))return ['restart'];
  return [];
}
async function control(ssh,item,action,allow,stillAuthorized=()=>true){
  if(!allowedActions(item,allow).includes(action))throw new ServicesError('Действие не разрешено для этого состояния или цели.',403);
  const {kind,id}=item;
  const statusCommand=kind==='docker'
    ? "LC_ALL=C docker inspect --type container --format '{{.Name}} {{.State.Status}}' -- "+id
    : 'LC_ALL=C systemctl is-active -- '+id;
  const getState=async()=>{
    const r=await runSSHCommand(ssh,statusCommand);
    if(kind==='docker'&&r.code!==0)return null;
    const output=r.stdout.trim();
    const [containerName,state]=kind==='docker'?output.split(/\s+/):[null,output];
    if(kind==='docker'&&containerName!=='/'+item.name)return null;
    const known=kind==='docker'?['created','running','paused','restarting','removing','exited','dead']:['active','inactive','activating','deactivating','failed','reloading'];
    return known.includes(state)?state:null;
  };
  const stateBefore=await getState();
  if(!stateBefore||!allowedActions({...item,state:stateBefore},allow).includes(action))throw new ServicesError('Состояние изменилось. Обнови список и выбери действие ещё раз.',409);
  const command=kind==='docker'?'LC_ALL=C docker '+action+(action==='start'?'':' --time 10')+' -- '+id
    :'LC_ALL=C systemctl --no-ask-password restart -- '+id;
  if(!stillAuthorized())throw new ServicesError('SSH-сессия закрыта.',403);
  let result;
  try {result=await runSSHCommand(ssh,command,{timeout:25000});}
  catch {throw new ServicesError('Нет подтверждения результата. Обнови статус перед повтором.');}
  const gotState=await getState().catch(()=>null);
  if(result.code!==0)throw new ServicesError('Команда завершилась ошибкой. Обнови статус и проверь права или журнал.');
  const wanted=action==='stop'?['exited']:kind==='docker'?['running']:['active'];
  return {state:gotState,verified:wanted.includes(gotState)};
}
module.exports={DOCKER_LIST,SYSTEMD_LIST,ServicesError,dockerRows,systemdRows,inventory,logs,runSSHCommand,parseControlTargets,allowedActions,control};
