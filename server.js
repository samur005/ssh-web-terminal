'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {Client} = require('ssh2');
const {routeFor,parseJumpAuth,verifyHost,connectJumps,RouteError}=require('./ssh-route');
const {WebSocketServer, WebSocket} = require('ws');
const {serveSftp,UserError} = require('./sftp');
const {collect,summarize,INTERVAL,MonitorError}=require('./monitor');
const {inventory,logs,ServicesError,parseControlTargets,allowedActions,control}=require('./services');
const serviceControls=parseControlTargets(process.env.PANEL_SERVICE_CONTROLS);
const {GitViewError,parseRepositories,readGit}=require('./git-view');
const gitRepos=parseRepositories(process.env.PANEL_GIT_REPOS);
const api = process.env.PANEL_TOKEN || '';
const origin = new URL(process.env.PANEL_ORIGIN || 'https://localhost').origin;
if (!origin.startsWith('https://') || api.length < 32 || api.startsWith('REPLACE_')) throw Error('Set HTTPS PANEL_ORIGIN and a random PANEL_TOKEN of at least 32 characters.');
const config = JSON.parse(fs.readFileSync(process.env.HOSTS_FILE || './hosts.json','utf8'));
if (!Array.isArray(config) || !config.length || config.length > 50) throw Error('hosts.json: supply 1–50 hosts.');
const targets = new Map();
for (const h of config) {
  if (!h || typeof h.id!=='string' || typeof h.host!=='string' || typeof h.user!=='string' || !/^[a-zA-Z0-9_-]+$/.test(h.id) || targets.has(h.id) || !h.host || !h.user ||
      !Number.isInteger(h.port) || h.port < 1 || h.port > 65535 ||
      typeof h.fingerprint!=='string' || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(h.fingerprint)) throw Error('Invalid host entry.');
  targets.set(h.id,h);
}
const routes=new Map([...targets.keys()].map(id=>[id,routeFor(targets,id)]));
const profilePath = process.env.PROFILES_FILE || path.join(__dirname,'data','profiles.json');
const account=require('./account').openAccount(process.env.PANEL_ACCOUNT_FILE||path.join(path.dirname(profilePath),'account.json'),api);
const {openServers,idPattern:managedId,isPublicIP}=require('./managed-servers');
const {readHostKey}=require('./host-key');
let keyChecks=0,keyCount=0,keyUntil=0;
const managed=openServers(path.join(path.dirname(profilePath),'managed-servers.json'),process.env.PANEL_SSH_STORAGE_KEY);


const profileId = /^[a-zA-Z0-9_-]{1,100}$/;
function cleanProfile(input, id) {
  if (!input || !profileId.test(id) || typeof input.target!=='string' || !targets.has(input.target))
    throw Error('Выбери SSH-цель из разрешённого списка');
  const keys=['target','name','group','notes','id'];
  if(Object.keys(input).some(k=>!keys.includes(k)))throw Error('Поля с секретами и дополнительные поля не поддерживаются');
  const out={id,target:input.target};
  for(const [k,max] of [['name',100],['group',80],['notes',1500]]) {
    const v=input[k]??'';
    if(typeof v!=='string'||v.length>max)throw Error('Проверь длину полей профиля');
    out[k]=v.trim();
  }
  if(!out.name)throw Error('Укажи название профиля');
  return out;
}
function loadProfiles() {
  let records;
  try { records=JSON.parse(fs.readFileSync(profilePath,'utf8')); }
  catch(e) {
    if(e.code!=='ENOENT')throw e;
    return new Map([...targets.values()].map(h=>[h.id,cleanProfile({target:h.id,name:h.name||h.id},h.id)]));
  }
  if(!Array.isArray(records)||records.length>100)throw Error('Invalid profile store');
  const out=new Map();
  for(const p of records){
    if(!p||typeof p.id!=='string'||out.has(p.id))throw Error('Invalid profile store');
    // Keep a profile if its target was removed so it can be edited or deleted.
    if(!targets.has(p.target)){
      if(!profileId.test(p.id)||!profileId.test(p.target)||typeof p.name!=='string')throw Error('Invalid profile store');
      out.set(p.id,{id:p.id,target:p.target,name:p.name,group:typeof p.group==='string'?p.group:'',notes:typeof p.notes==='string'?p.notes:''});
    }else out.set(p.id,cleanProfile(p,p.id));
  }
  return out;
}
let profiles=loadProfiles();
function installManaged(h){
  if(config.some(x=>x.id===h.id))throw Error('Managed server ID conflicts with hosts.json');
  targets.set(h.id,h);routes.set(h.id,[h]);
}
for(const h of managed.all())installManaged(h);
function builtinProfile(h){return {id:h.id,target:h.id,name:h.name,group:'',notes:''};}
function lookupProfile(id){return managed.get(id)?builtinProfile(managed.get(id)):profiles.get(id);}

function changeProfiles(next) {
  fs.mkdirSync(path.dirname(profilePath),{recursive:true,mode:0o700});
  const tmp=profilePath+'.'+crypto.randomUUID()+'.tmp';
  try {
    fs.writeFileSync(tmp,JSON.stringify([...next.values()],null,2)+'\n',{flag:'wx',mode:0o600});
    fs.renameSync(tmp,profilePath);
    profiles=next;
  } finally { fs.rmSync(tmp,{force:true}); }
}
function targetInfo({id,name,host,user,port}){return {id,name,host,user,port};}
function resolveTarget(p){return p&&targets.get(p.target);}
function profileInfo(p) {
  const t=resolveTarget(p);return {...p,host:t?.host,user:t?.user,port:t?.port,available:Boolean(t),managed:managedId.test(p.id)&&Boolean(managed.get(p.id)),savedPassword:!!t?.savedPassword,savedKey:!!t?.savedKey,authMethod:t?.authMethod||'password',jumps:t?routes.get(t.id).slice(0,-1).map(targetInfo):[]};
}
async function smallJson(req,limit=16384) {
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>limit)throw Error('Слишком большой запрос');chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('Неверный JSON');}
}
const files = new Map([
  ['/', ['public/index.html','text/html; charset=utf-8']],
  ['/app.js',['public/app.js','text/javascript; charset=utf-8']],
  ['/reconnect.js',['public/reconnect.js','text/javascript; charset=utf-8']],
  ['/profile-vault.js',['public/profile-vault.js','text/javascript; charset=utf-8']],
  ['/profile-backup.js',['public/profile-backup.js','text/javascript; charset=utf-8']],
  ['/files.js',['public/files.js','text/javascript; charset=utf-8']],
  ['/monitor.js',['public/monitor.js','text/javascript; charset=utf-8']],
  ['/services.js',['public/services.js','text/javascript; charset=utf-8']],
  ['/git-view.js',['public/git-view.js','text/javascript; charset=utf-8']],
  ['/fonts/jetbrains-mono.woff2',['public/fonts/jetbrains-mono.woff2','font/woff2']],
  ['/fonts/ibm-plex-mono.woff2',['public/fonts/ibm-plex-mono.woff2','font/woff2']],
  ['/style.css',['public/style.css','text/css; charset=utf-8']],
  ['/vendor/xterm.js',['node_modules/@xterm/xterm/lib/xterm.js','text/javascript; charset=utf-8']],
  ['/vendor/xterm.css',['node_modules/@xterm/xterm/css/xterm.css','text/css; charset=utf-8']],
  ['/vendor/fit.js',['node_modules/@xterm/addon-fit/lib/addon-fit.js','text/javascript; charset=utf-8']],
  ['/vendor/search.js',['node_modules/@xterm/addon-search/lib/addon-search.js','text/javascript; charset=utf-8']],
]);
const sessions = new Map(), sockets = new Set(), windowMs = 60000;
const fileSessions=new Map();
let failures=0, reset=0, fileRequests=0, monitorRequests=0,servicesRequests=0,gitRequests=0;
function permitAttempt(){
  const now=Date.now();
  if(now>=reset){reset=now+windowMs;failures=0;}
  if(failures>=8)return false;
  failures++;return true;
}
function issueSession(res){
  const now=Date.now();
  for(const [k,v] of sessions)if(v<=now)sessions.delete(k);
  if(sessions.size>=64)return false;
  const key=crypto.randomBytes(32).toString('hex');sessions.set(key,now+3600000);
  res.setHeader('Set-Cookie','__Host-abs='+key+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=3600');
  return true;
}
function hasSession(req) {
  const match = /(?:^|;\s*)__Host-abs=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '');
  const id = match?.[1];
  if (!id || (sessions.get(id) || 0) <= Date.now()) return null;
  return id;
}
function json(res, code, payload) {
  res.writeHead(code, {'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(payload));
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' "+origin.replace(/^https:/,'wss:')+"; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  res.setHeader('Strict-Transport-Security','max-age=31536000');
  const route=req.url, id=hasSession(req);
  if(req.method==='GET' && files.has(route)){
    const [file,type]=files.get(route);
    try {const b=fs.readFileSync(path.join(__dirname,file));res.writeHead(200,{'Content-Type':type});res.end(b);}
    catch {json(res,500,{error:'Не удалось загрузить файл интерфейса'});}
    return;
  }
  if(route==='/monitor'&&req.method==='GET'){
    if(!id)return json(res,401,{error:'Требуется вход'});
    const link=fileSessions.get(req.headers['x-abs-monitor-session']);
    if(!link||link.sessionId!==id||link.ws.readyState!==WebSocket.OPEN)return json(res,403,{error:'Требуется открытая SSH-сессия'});
    if(link.current&&Date.now()-link.sampleAt<INTERVAL-300)return json(res,200,link.current);
    if(link.monitoring||monitorRequests>=4)return json(res,429,{error:'Сбор показателей уже выполняется'});
    if(link.lastAttempt&&Date.now()-link.lastAttempt<INTERVAL-300)return json(res,429,{error:'Подожди перед следующим запросом'});
    link.lastAttempt=Date.now();link.monitoring=true;monitorRequests++;
    try{
      const data=await collect(link.ssh);
      if(link.ws.readyState!==WebSocket.OPEN||hasSession(req)!==id)return json(res,403,{error:'SSH-сессия закрыта'});
      link.current=summarize(data,link.previous);link.previous=data;link.sampleAt=Date.now();
      return json(res,200,link.current);
    }catch(e){if(!res.destroyed)return json(res,e instanceof MonitorError?e.status:502,{error:''+(e instanceof MonitorError?e.message:'Сбор показателей не удался')});}
    finally{link.monitoring=false;monitorRequests--;}
    return;
  }
  if((route==='/services'||route.startsWith('/services?'))&&['GET','POST'].includes(req.method)){
    if(!id)return json(res,401,{error:'Требуется вход'});
    const link=fileSessions.get(req.headers['x-abs-services-session']);
    if(!link||link.sessionId!==id||link.ws.readyState!==WebSocket.OPEN)return json(res,403,{error:'Требуется открытая SSH-сессия'});
    if(link.serviceBusy||servicesRequests>=4)return json(res,429,{error:'Дождись завершения текущего запроса.'});
    const params=new URL(route,origin).searchParams;
    const view=params.get('view'), op=params.get('op');
    const changing=req.method==='POST';
    if(changing&&req.headers.origin!==origin)return json(res,403,{error:'Неверный источник запроса'});
    if(!['docker','remnawave'].includes(view)||(changing?op!=='control':!['list','logs'].includes(op)))return json(res,400,{error:'Неизвестный раздел или команда.'});
    if(changing&&!serviceControls.size)return json(res,403,{error:'Управление службами отключено.'});
    const snapshots=link.serviceSnapshots ||= new Map();
    const previous=snapshots.get(view), now=Date.now();
    if(op==='list'&&previous&&now-previous.at<2000)return json(res,200,previous.result);
    if(link.lastServiceRequest&&now-link.lastServiceRequest<500)return json(res,429,{error:'Слишком частые запросы.'});
    const item=op!=='list'&&previous&&now-previous.at<120000&&previous.result.items.find(x=>x.kind===params.get('kind')&&x.id===params.get('id'));
    if(op!=='list'&&!item)return json(res,400,{error:'Обнови список и выбери контейнер или службу.'});
    link.serviceBusy=true;link.lastServiceRequest=now;servicesRequests++;
    try{
      let result;
      if(changing){
        let body;
        try{body=await smallJson(req);}catch(e){return json(res,400,{error:e.message});}
        if(link.ws.readyState!==WebSocket.OPEN||hasSession(req)!==id)return json(res,403,{error:'SSH-сессия закрыта'});
        if(!body||typeof body.action!=='string'||body.confirm!==item.name)return json(res,400,{error:'Подтверждение цели не совпадает.'});
        if(!allowedActions(item,serviceControls).includes(body.action))return json(res,403,{error:'Управление этой целью не разрешено.'});
        snapshots.clear();
        result=await control(link.ssh,item,body.action,serviceControls,()=>link.ws.readyState===WebSocket.OPEN&&hasSession(req)===id&&!res.destroyed);
      }else if(op==='list'){
        result=await inventory(link.ssh,view);
        for(const entry of result.items)entry.actions=allowedActions(entry,serviceControls);
      }else result=await logs(link.ssh,item);
      if(link.ws.readyState!==WebSocket.OPEN||hasSession(req)!==id)return json(res,403,{error:'SSH-сессия закрыта'});
      if(op==='list')snapshots.set(view,{at:Date.now(),result});
      return json(res,200,result);
    }catch(e){if(!res.destroyed)return json(res,e instanceof ServicesError?e.status:502,{error:e instanceof ServicesError?e.message:'Не удалось получить статус или журнал.'});}
    finally{link.serviceBusy=false;servicesRequests--;}
  }
  if((route==='/git'||route.startsWith('/git?'))&&req.method==='GET'){
    if(!id)return json(res,401,{error:'Требуется вход'});
    const link=fileSessions.get(req.headers['x-abs-git-session']);
    if(!link||link.sessionId!==id||link.ws.readyState!==WebSocket.OPEN)return json(res,403,{error:'Требуется открытая SSH-сессия'});
    const items=gitRepos.get(link.targetId)||[];
    const params=new URL(route,origin).searchParams;
    const op=params.get('op'), repo=items.find(r=>r.id===params.get('id'));
    if(op==='list')return json(res,200,{items});
    if(!['overview','diff','staged'].includes(op)||!repo)return json(res,400,{error:'Выбери разрешённый репозиторий и операцию.'});
    if(link.gitBusy||gitRequests>=4||(link.lastGit&&Date.now()-link.lastGit<500))return json(res,429,{error:'Дождись завершения текущего запроса.'});
    link.gitBusy=true;link.lastGit=Date.now();gitRequests++;
    try{
      const data=await readGit(link.ssh,repo.path,op);
      if(link.ws.readyState!==WebSocket.OPEN||hasSession(req)!==id)return json(res,403,{error:'SSH-сессия закрыта'});
      return json(res,200,data);
    }catch(e){if(!res.destroyed)return json(res,e instanceof GitViewError?e.status:502,{error:e instanceof GitViewError?e.message:'Не удалось получить данные Git.'});}
    finally{link.gitBusy=false;gitRequests--;}
  }
  if(route==='/files'||route.startsWith('/files?')){
    if(!id)return json(res,401,{error:'Требуется вход'});
    if(req.method!=='GET'&&req.headers.origin!==origin)return json(res,403,{error:'Неверный источник запроса'});
    const link=fileSessions.get(req.headers['x-abs-file-session']);
    if(!link||link.sessionId!==id||link.ws.readyState!==WebSocket.OPEN)return json(res,403,{error:'Требуется открытая SSH-сессия'});
    if(fileRequests>=2||link.busy)return json(res,429,{error:'Дождись завершения текущей операции с файлами'});
    link.busy=true;fileRequests++;
    try{
      const ch=await link.channel();
      if(link.ws.readyState!==WebSocket.OPEN||hasSession(req)!==id)return json(res,403,{error:'SSH-сессия закрыта'});
      link.touch();
      await serveSftp({req,res,url:new URL(route,origin),ch,json});
    }catch(e){
      if(!res.headersSent&&!res.destroyed){
        const err=e instanceof UserError?e:e.code===2?new UserError('Файл или папка не найдены',404):e.code===3?new UserError('Нет прав на эту операцию',403):new UserError('Операция SFTP не выполнена или не поддерживается сервером',502);
        json(res,err.status,{error:err.message});
      }
    }finally{link.busy=false;fileRequests--;}
    return;
  }
  if(req.method==='GET' && ['/hosts','/profiles','/targets'].includes(route)){
    if(!id)return json(res,401,{error:'Требуется вход'});
    return json(res,200,route==='/targets'?[...targets.values()].map(targetInfo):[...profiles.values(),...managed.all().map(builtinProfile)].map(profileInfo));
  }
  if(route==='/managed-servers/check-key'&&req.method==='POST'){
    if(!id)return json(res,401,{error:'Требуется вход'});
    if(!managed.enabled||!account.info().configured||req.headers.origin!==origin)return json(res,403,{error:'Проверка ключа недоступна'});
    let body;
    try{body=await smallJson(req,1024);}catch(e){return json(res,400,{error:e.message});}
    if(hasSession(req)!==id)return json(res,401,{error:'Требуется вход'});
    if(!isPublicIP(body?.host)||!Number.isInteger(body?.port)||body.port<1||body.port>65535)
      return json(res,400,{error:'Укажи публичный IP и SSH-порт от 1 до 65535.'});
    const now=Date.now();if(now>=keyUntil){keyUntil=now+30000;keyCount=0;}
    if(keyChecks>=2||keyCount>=8)return json(res,429,{error:'Слишком много проверок. Попробуй через полминуты.'});
    keyCount++;keyChecks++;
    try{
      const fingerprint=await readHostKey(body.host,body.port);
      if(hasSession(req)!==id)return json(res,401,{error:'Требуется вход'});
      return json(res,200,{fingerprint});
    }catch(e){return json(res,502,{error:e.message});}
    finally{keyChecks--;}
  }
  const managedPrefix='/managed-servers/';
  if(route.startsWith(managedPrefix)&&route.endsWith('/reveal-password')&&req.method==='POST'){
    if(!id)return json(res,401,{error:'Требуется вход'});
    if(!managed.enabled||!account.info().configured||req.headers.origin!==origin)return json(res,403,{error:'Просмотр пароля недоступен'});
    const key=route.slice(managedPrefix.length,-'/reveal-password'.length);
    if(!managedId.test(key)||!managed.get(key)?.savedPassword)return json(res,404,{error:'Сохранённого пароля нет'});
    if(!permitAttempt())return json(res,429,{error:'Слишком много попыток. Подожди минуту.'});
    let body;
    try{body=await smallJson(req,4096);}catch{return json(res,400,{error:'Неверный запрос'});}
    try{
      if(hasSession(req)!==id||!await account.login({username:account.info().username,password:body?.current}))return json(res,401,{error:'Неверный пароль панели'});
      if(hasSession(req)!==id||res.destroyed)return json(res,401,{error:'Требуется вход'});
      const password=managed.password(key);
      if(!password)return json(res,404,{error:'Сохранённого пароля нет'});
      failures=0;return json(res,200,{password});
    }catch(e){return json(res,e.status||500,{error:e.status?e.message:'Не удалось открыть сохранённый пароль'});}
  }
  if(route==='/managed-servers'||route.startsWith(managedPrefix)){
    if(!id)return json(res,401,{error:'Требуется вход'});
    if(!managed.enabled||!account.info().configured)return json(res,403,{error:'Сначала настрой пароль панели и хранилище SSH.'});
    const add=route==='/managed-servers'&&req.method==='POST', key=route.slice(managedPrefix.length);
    if(!add&&(!managedId.test(key)||!managed.get(key)))return json(res,404,{error:'Сервер не найден'});
    if(req.method==='GET'&&!add)return json(res,200,managed.get(key));
    if(req.headers.origin!==origin)return json(res,403,{error:'Неверный источник запроса'});
    if(!add&&!['PUT','DELETE'].includes(req.method))return json(res,405,{error:'Недопустимый метод'});
    if(req.method==='DELETE'){
      if([...profiles.values()].some(p=>p.target===key))return json(res,409,{error:'Сначала удали дополнительные профили этого сервера.'});
      try{managed.remove(key);}catch{return json(res,500,{error:'Не удалось удалить сервер'});}
      targets.delete(key);routes.delete(key);return json(res,200,{ok:true});
    }
    let body;
    try{body=await smallJson(req,65536);}catch(e){return json(res,400,{error:e.message});}
    if(hasSession(req)!==id)return json(res,401,{error:'Требуется вход'});
    if(!add&&!managed.get(key))return json(res,404,{error:'Сервер не найден'});
    const nextId=add?'web-'+crypto.randomUUID():key;
    if(add&&targets.has(nextId))return json(res,409,{error:'Повтори сохранение сервера.'});
    try{
      const h=managed.put(body,nextId);installManaged(h);
      return json(res,add?201:200,profileInfo(builtinProfile(h)));
    }catch(e){return json(res,e.code?500:400,{error:e.code?'Не удалось сохранить сервер':e.message});}
  }
  if(route==='/profiles/import'&&req.method==='POST'){
    if(!id)return json(res,401,{error:'Требуется вход'});
    if(req.headers.origin!==origin)return json(res,403,{error:'Неверный источник запроса'});
    let body;
    try{body=await smallJson(req,1048576);}catch(e){return json(res,400,{error:e.message});}
    if(hasSession(req)!==id)return json(res,401,{error:'Требуется вход'});
    if(!body||!['preview','merge'].includes(body.mode)||!Array.isArray(body.profiles)||body.profiles.length>100)
      return json(res,400,{error:'Некорректный список профилей'});
    const next=new Map(profiles);
    const signature=p=>JSON.stringify([p.target,p.name,p.group,p.notes]);
    const existing=new Set([...next.values()].map(signature));
    let added=0,skipped=0;
    for(const entry of body.profiles){
      if(!entry||Object.keys(entry).some(k=>!['target','name','group','notes'].includes(k)))
        return json(res,400,{error:'Импорт поддерживает только настройки профилей без секретов.'});
      const pid=crypto.randomUUID();let p;
      try{p=cleanProfile(entry,pid);}catch(e){return json(res,400,{error:e.message});}
      const fingerprint=signature(p);
      if(existing.has(fingerprint)){skipped++;continue;}
      existing.add(fingerprint);next.set(pid,p);added++;
    }
    if(next.size>100)return json(res,409,{error:'Импорт превышает лимит в 100 профилей.'});
    if(body.mode==='merge'&&added)try{changeProfiles(next);}catch{return json(res,500,{error:'Не удалось сохранить профили на диске'});}
    return json(res,200,{added,skipped});
  }
  const routeId=/^\/profiles\/([a-zA-Z0-9_-]{1,100})$/.exec(route);
  const add=route==='/profiles'&&req.method==='POST';
  if(add||(routeId&&['PUT','DELETE'].includes(req.method))){
    if(!id)return json(res,401,{error:'Требуется вход'});
    if(req.headers.origin!==origin)return json(res,403,{error:'Неверный источник запроса'});
    let body;
    if(req.method!=='DELETE')try{body=await smallJson(req);}catch(e){return json(res,400,{error:e.message});}
    if(hasSession(req)!==id)return json(res,401,{error:'Требуется вход'});
    const pid=add?crypto.randomUUID():routeId[1], next=new Map(profiles);
    if(!add&&!next.has(pid))return json(res,404,{error:'Профиль не найден'});
    if(add&&next.size>=100)return json(res,409,{error:'Достигнут лимит профилей'});
    let p;
    if(req.method==='DELETE')next.delete(pid);
    else {
      try {p=cleanProfile(body,pid);}catch(e){return json(res,400,{error:e.message});}
      next.set(pid,p);
    }
    try{changeProfiles(next);}catch{return json(res,500,{error:'Не удалось сохранить профили на диске'});}
    return json(res,add?201:200,p?profileInfo(p):{ok:true});
  }
  if(req.method==='GET'&&route==='/auth-state'){
    const {configured,username}=account.info();
    return json(res,200,id?{configured,username,managedServers:configured&&managed.enabled}:{configured});
  }
  if(req.method==='POST' && ['/login','/logout','/account'].includes(route)){
    if(req.headers.origin!==origin)return json(res,403,{error:'Неверный источник запроса'});
    if(route==='/logout'){
      if(id){sessions.delete(id);for(const ws of sockets)if(ws.sessionId===id)ws.close(1000);}
      res.setHeader('Set-Cookie','__Host-abs=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0');return json(res,200,{ok:true});
    }
    if(route==='/account'&&!id)return json(res,401,{error:'Требуется вход'});
    if(!permitAttempt())return json(res,429,{error:'Слишком много попыток. Подожди минуту.'});
    let body;
    try{body=await smallJson(req,4096);}catch{return json(res,400,{error:'Неверный запрос'});}
    try{
      if(route==='/account'){
        await account.update(body,()=>hasSession(req)===id&&!res.destroyed);
        sessions.clear();
        for(const ws of sockets)ws.terminate();
      }else if(!await account.login(body))return json(res,401,{error:'Неверный логин, пароль или код доступа'});
    }catch(e){return json(res,e.status||500,{error:e.status?e.message:'Не удалось сохранить или проверить данные входа'});}
    failures=0;
    if(!issueSession(res))return json(res,503,{error:'Достигнут лимит входов'});
    return json(res,200,{ok:true});
  }
  json(res,404,{error:'Не найдено'});
});
server.requestTimeout=15000;
const wss=new WebSocketServer({noServer:true,maxPayload:128*1024,perMessageDeflate:false});
server.on('upgrade',(req,socket,head)=>{
  const id=hasSession(req);
  if(req.url!=='/ssh'||req.headers.origin!==origin||!id||sockets.size>=8){
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;
  }
  wss.handleUpgrade(req,socket,head,ws=>{ws.sessionId=id;sockets.add(ws);wss.emit('connection',ws);});
});
wss.on('connection',ws=>{
  const ssh=new Client(),hopClients=new Set();
  let stream, started=false, ending=false, keyMismatch=false,idle, fileToken, sftp,terminalReady=false,shellExited=false,shellCloseTimer,routeTimer;
  const lifetime=setTimeout(()=>finish('Сессия панели истекла'),Math.max(1,(sessions.get(ws.sessionId)||0)-Date.now()));
  function finish(msg,retry=false){
    if(ending)return;ending=true;if(fileToken)fileSessions.delete(fileToken);
    if(msg&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'end',message:msg,retry}));
    clearTimeout(idle);clearTimeout(lifetime);clearTimeout(startTimer);clearTimeout(shellCloseTimer);clearTimeout(routeTimer);
    ssh.end();for(const hop of [...hopClients].reverse())hop.end();if(ws.readyState===WebSocket.OPEN)ws.close(1000);
  }
  function touch(){clearTimeout(idle);idle=setTimeout(()=>finish('Отключено по бездействию'),15*60000);}
  const startTimer=setTimeout(()=>finish('Не получены параметры'),10000);
  ws.on('error',()=>finish());
  ws.on('close',()=>{sockets.delete(ws);finish();});
  ssh.on('error',e=>{
    if(keyMismatch)return finish('Ключ хоста не совпадает. Проверь отпечаток через консоль VPS.');
    if(e?.level==='client-authentication')return finish('SSH-сервер отклонил данные входа.');
    const temporary=['client-timeout','client-socket'].includes(e?.level)||['ETIMEDOUT','ECONNRESET','ECONNREFUSED','EPIPE','EHOSTUNREACH','ENETUNREACH'].includes(e?.code);
    finish(temporary?'Связь с SSH-сервером прервана.':'SSH-соединение не удалось.',!shellExited&&(temporary||terminalReady));
  });
  ssh.on('close',()=>finish(terminalReady&&!shellExited?'Канал SSH потерян.':'SSH-сессия завершена',terminalReady&&!shellExited));
  ws.on('message',async(buf,binary)=>{
    if(ending||binary)return;
    let m;try{m=JSON.parse(buf.toString());}catch{return finish('Неверные данные');}
    if(!m||typeof m!=='object')return finish('Неверные данные');
    if(m.type==='connect'&&!started){
      started=true;clearTimeout(startTimer);touch();
      const h=resolveTarget(lookupProfile(m.id));if(!h)return finish('Сервера нет в списке разрешённых');
      const stored=m.method==='saved'||m.method==='saved-key';
      if(!['password','key','saved','saved-key'].includes(m.method)||(!stored&&(typeof m.secret!=='string'||!m.secret||m.secret.length>64000))||(m.passphrase!==undefined&&(typeof m.passphrase!=='string'||m.passphrase.length>4096)))return finish('Проверь данные для входа');
      let saved;
      if(stored){
        if(!account.info().configured||(sessions.get(ws.sessionId)||0)<=Date.now())return finish('Требуется вход в панель.');
        try{saved=m.method==='saved-key'?managed.privateKey(h.id):managed.password(h.id);}catch{return finish('Не удалось открыть сохранённые данные.');}
        if(!saved)return finish(m.method==='saved-key'?'Для этого сервера нет сохранённого SSH-ключа.':'Для этого сервера нет сохранённого пароля.');
      }
      const route=routes.get(h.id);let jumpAuth;
      try{jumpAuth=parseJumpAuth(route,m.jumps);}catch(e){return finish(e.message);}
      const pty={term:'xterm-256color',cols:clamp(m.cols,120),rows:clamp(m.rows,30)};
      ssh.once('ready',()=>ssh.shell(pty,(err,ch)=>{
        if(err||ending){if(ch)ch.close();return finish('Не удалось открыть терминал');}
        clearTimeout(routeTimer);stream=ch;terminalReady=true;
        ch.on('exit',()=>{shellExited=true;});
        ch.on('close',(code,signal)=>{
          if(shellExited||typeof code==='number'||signal)return finish('SSH-сессия завершена');
          shellCloseTimer=setTimeout(()=>finish('SSH-сессия завершена'),180);
        });
        ch.on('error',()=>finish('Ошибка терминала'));
        const output=data=>{
          if(ws.readyState!==WebSocket.OPEN)return;
          if(ws.bufferedAmount>1024*1024)return finish('Браузер не успевает получать вывод');
          ws.send(data,{binary:true});
        };
        ch.on('data',output);ch.stderr.on('data',output);
        fileToken=crypto.randomBytes(24).toString('hex');
        fileSessions.set(fileToken,{sessionId:ws.sessionId,ws,ssh,touch,targetId:h.id,busy:false,channel(){
          if(sftp)return Promise.resolve(sftp);
          return new Promise((ok,fail)=>ssh.sftp((err,channel)=>{
            if(err)return fail(err);
            if(ending){channel.end();return fail(new UserError('SSH-сессия закрыта',403));}
            sftp=channel;channel.on('error',()=>{sftp=undefined;});channel.on('close',()=>{if(sftp===channel)sftp=undefined;});ok(channel);
          }));
        }});
        if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'ready',message:'Подключено',fileToken}));
      }));
      try{
        const auth=m.method==='saved-key'?saved:m.method==='key'?{privateKey:m.secret,passphrase:m.passphrase}:{password:m.method==='saved'?saved:m.secret};
        routeTimer=setTimeout(()=>finish('Истекло время подключения к SSH-маршруту.',true),75000);
        const sock=jumpAuth.length?await connectJumps(route,jumpAuth,{Client,clients:hopClients,active:()=>!ending,onLost:e=>finish(e.message,e.retry&&!shellExited)}):null;
        if(ending){sock?.destroy();return;}
        ssh.connect({host:h.host,port:h.port,username:h.user,...auth,...(sock?{sock}:{}),readyTimeout:12000,keepaliveInterval:20000,keepaliveCountMax:2,
          hostVerifier:key=>{const ok=verifyHost(key,h.fingerprint);keyMismatch=!ok;return ok;}
        });
      }catch(e){finish(e instanceof RouteError?e.message:'Не удалось начать вход. Проверь формат ключа.',e instanceof RouteError&&e.retry);}
    }else if(stream&&m.type==='input'&&typeof m.data==='string'){
      touch();stream.write(m.data);
    }else if(stream&&m.type==='resize'){
      stream.setWindow(clamp(m.rows,30),clamp(m.cols,120),0,0);
    }
  });
});
function clamp(x,d){return Number.isInteger(x)?Math.max(2,Math.min(x,500)):d;}
server.listen(8080,'0.0.0.0');
