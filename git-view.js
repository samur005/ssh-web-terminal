'use strict';

const posix=require('node:path').posix;
const {runSSHCommand,ServicesError}=require('./services');
const targetId=/^[a-zA-Z0-9_-]{1,100}$/;
const pathPattern=/^\/[a-zA-Z0-9_/. -]{1,300}$/;
class GitViewError extends Error{constructor(message,status=502){super(message);this.status=status;}}
function validPath(path){
  return typeof path==='string'&&pathPattern.test(path)&&path!=='/'&&!path.endsWith('/')&&posix.normalize(path)===path;
}
function parseRepositories(env){
  if(!env)return new Map();
  let obj;try{obj=JSON.parse(env);}catch{throw Error('PANEL_GIT_REPOS must be a JSON object');}
  if(!obj||Array.isArray(obj)||typeof obj!=='object'||Object.keys(obj).length>50)throw Error('Invalid PANEL_GIT_REPOS');
  const map=new Map();
  for(const [id,paths] of Object.entries(obj)){
    if(!targetId.test(id)||!Array.isArray(paths)||paths.length>12||!paths.every(validPath)||new Set(paths).size!==paths.length)
      throw Error('PANEL_GIT_REPOS: expected target IDs and unique normalized absolute paths');
    map.set(id,paths.map((path,i)=>({id:String(i),path})));
  }
  return map;
}
const BASE="unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR; LC_ALL=C GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 git --no-pager -c color.ui=false -c core.fsmonitor=false -c core.hooksPath=/dev/null";
const OPERATIONS=Object.freeze({
  root:'rev-parse --show-toplevel',
  status:'status --porcelain=v1 -z --branch --untracked-files=normal',
  history:"log -15 --no-show-signature --format='%H%x00%aI%x00%s%x00'",
  diff:'diff --no-color --no-ext-diff --no-textconv --',
  staged:'diff --cached --no-color --no-ext-diff --no-textconv --'
});
function gitCommand(path,operation){
  if(!validPath(path)||!Object.hasOwn(OPERATIONS,operation))throw new GitViewError('Операция Git не разрешена.',400);
  return BASE+" -C '"+path+"' "+OPERATIONS[operation];
}
const label=(s,n)=>String(s??'').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,n);
function parseStatus(raw){
  const fields=raw.split('\0');if(fields.at(-1)==='')fields.pop();else fields.pop();
  const header=fields[0]?.startsWith('## ')?fields.shift().slice(3):'';
  const empty=/^(?:No commits yet on |Initial commit on )/.test(header);
  const changes=[];let truncated=false;
  for(let i=0;i<fields.length;i++){
    const entry=fields[i];
    if(entry.length<4||entry[2]!==' ')continue;
    const state=entry.slice(0,2);
    let from=null;
    if(/[RC]/.test(state)){
      if(i+1>=fields.length){truncated=true;break;}
      from=label(fields[++i],512);
    }
    if(changes.length>=250){truncated=true;break;}
    changes.push({state,path:label(entry.slice(3),512),from});
  }
  return {branch:label(header,256),empty,changes,truncated};
}
function parseHistory(raw){
  const fields=raw.split('\0'), commits=[];
  for(let i=0;i+2<fields.length;i+=3){
    const sha=fields[i].trim();if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha))continue;
    commits.push({sha,date:label(fields[i+1],64),subject:label(fields[i+2],600)});
  }
  return commits;
}
function explain(result){
  if(result.code===127)return new GitViewError('Git не установлен на сервере.',422);
  if(/dubious ownership/i.test(result.stderr))return new GitViewError('Git заблокировал репозиторий: он принадлежит другому пользователю.',403);
  if(/not a git repository|cannot change to/i.test(result.stderr))return new GitViewError('Не найден репозиторий по указанному пути.',404);
  if(/permission denied/i.test(result.stderr))return new GitViewError('У SSH-пользователя нет доступа к репозиторию.',403);
  return new GitViewError('Git не смог прочитать репозиторий.');
}
async function execGit(ssh,path,operation){
  try{return await runSSHCommand(ssh,gitCommand(path,operation));}
  catch(e){if(e instanceof ServicesError)throw new GitViewError(e.message,e.status);throw e;}
}
async function readGit(ssh,path,operation){
  if(!['overview','diff','staged'].includes(operation))throw new GitViewError('Операция Git не разрешена.',400);
  const root=await execGit(ssh,path,'root');
  if(root.code!==0)throw explain(root);
  if(root.truncated||root.stdout.replace(/\r?\n$/,'')!==path)throw new GitViewError('Укажи точный путь к корню репозитория.',400);
  if(operation!=='overview'){
    const result=await execGit(ssh,path,operation);
    if(result.code!==0)throw explain(result);
    return {text:result.stdout.replace(/[\x00-\x08\x0b-\x1f\x7f]/g,''),truncated:result.truncated};
  }
  const r=await execGit(ssh,path,'status');
  if(r.code!==0)throw explain(r);
  const status=parseStatus(r.stdout);
  const history=status.empty?null:await execGit(ssh,path,'history');
  if(history&&history.code!==0)throw explain(history);
  return {...status,commits:history?parseHistory(history.stdout):[],truncated:status.truncated||r.truncated||Boolean(history?.truncated)};
}
module.exports={GitViewError,parseRepositories,gitCommand,parseStatus,parseHistory,readGit};
