'use strict';
const posix=require('node:path').posix;
const {randomUUID,createHash,timingSafeEqual}=require('node:crypto');
const MAX_EDIT=1024*1024;
const MAX_TRANSFER=16*1024*1024;
const MAX_ITEMS=1500;
const sha=b=>createHash('sha256').update(b).digest('hex');
class UserError extends Error{constructor(message,status=400){super(message);this.status=status;}}
function validPath(value){
  if(typeof value!=='string'||value.length>2048||!value||/[\x00-\x1f\x7f]/.test(value)||!(value==='.'||value.startsWith('/')))throw new UserError('Недопустимый путь');
  return posix.normalize(value);
}
function filename(value){
  if(typeof value!=='string'||!value||value.length>250||value==='.'||value==='..'||/[\/\x00-\x1f\x7f]/.test(value))throw new UserError('Недопустимое имя файла');
  return value;
}
function itemPath(value){
  const pathname=validPath(value);
  if(pathname==='/'||pathname==='.')throw new UserError('Выбери файл или папку');
  return pathname;
}
function call(c,m,...args) {
  return new Promise((ok,fail)=>c[m](...args,(err,out)=>err?fail(err):ok(out)));
}
async function walk(channel,dir){
  const h=await call(channel,'opendir',dir), items=[];
  try {
    while(true){
      let list;
      try{list=await call(channel,'readdir',h);}catch(e){if(e.code===1)break;throw e;}
      if(!Array.isArray(list)||!list.length)break;
      for(const row of list){
        if(row.filename==='.'||row.filename==='..')continue;
        if(items.length>=MAX_ITEMS)return {items,truncated:true};
        const attrs=row.attrs;
        items.push({name:row.filename,size:attrs.size,mtime:attrs.mtime,kind:attrs.isDirectory()?'dir':attrs.isFile()?'file':attrs.isSymbolicLink()?'link':'other'});
      }
    }
    return {items,truncated:false};
  }finally{await call(channel,'close',h).catch(()=>{});}
}
async function exists(ch,p){
  try{await call(ch,'lstat',p);return true;}catch(e){if(e.code===2)return false;throw e;}
}
async function readFile(ch,p,max){
  const stats=await call(ch,'lstat',p);
  if(!stats.isFile())throw new UserError('Поддерживаются только обычные файлы.');
  if(!Number.isSafeInteger(stats.size)||stats.size>max)throw new UserError('Файл превышает лимит размера',413);
  const chunks=[];let total=0;
  for await (const chunk of ch.createReadStream(p)){
    total+=chunk.length;if(total>max)throw new UserError('Файл превышает лимит размера',413);
    chunks.push(chunk);
  }
  return {bytes:Buffer.concat(chunks,total),stats};
}
async function requestBody(req,limit){
  const chunks=[];let total=0;
  for await(const c of req){total+=c.length;if(total>limit)throw new UserError('Запрос превышает лимит размера',413);chunks.push(c);}
  return Buffer.concat(chunks,total);
}
async function writeAtomic(ch,dest,data,{replace=false,expected='',original,aborted=()=>false}={}){
  const tmp=posix.join(posix.dirname(dest),'.abs-'+randomUUID()+'.part');
  let temp=false;
  try {
    const fd=await call(ch,'open',tmp,'wx',0o600);
    temp=true;
    try {
      for(let offset=0;offset<data.length;){
        const chunk=Math.min(32768,data.length-offset);
        await call(ch,'write',fd,data,offset,chunk,offset);offset+=chunk;
      }
      if(replace){
        let attrs=await call(ch,'fstat',fd);
        if(Number.isInteger(original.uid)&&Number.isInteger(original.gid)&&(attrs.uid!==original.uid||attrs.gid!==original.gid)){
          await call(ch,'fsetstat',fd,{uid:original.uid,gid:original.gid});
          attrs=await call(ch,'fstat',fd);
          if(attrs.uid!==original.uid||attrs.gid!==original.gid)throw new UserError('Не удалось сохранить владельца файла',409);
        }
        await call(ch,'fsetstat',fd,{mode:original.mode&0o7777});
      }
    } finally {await call(ch,'close',fd);}
    if(aborted())throw new UserError('Передача отменена');
    if(replace){
      const current=await readFile(ch,dest,MAX_EDIT);
      if(!/^[a-f0-9]{64}$/.test(expected)||!timingSafeEqual(Buffer.from(expected),Buffer.from(sha(current.bytes)))||['mode','uid','gid'].some(k=>current.stats[k]!==original[k]))
        throw new UserError('Файл изменился на сервере. Открой его заново.',409);
      if(aborted())throw new UserError('Передача отменена');
      // Do not fall back to delete + rename if POSIX atomic rename is unavailable.
      try{await call(ch,'ext_openssh_rename',tmp,dest);}catch{throw new UserError('Не удалось атомарно заменить файл. Исходный файл оставлен на сервере.',409);}
    } else {
      if(await exists(ch,dest))throw new UserError('Файл с таким именем уже есть',409);
      if(aborted())throw new UserError('Передача отменена');
      await call(ch,'rename',tmp,dest);
    }
    temp=false;
  }finally{if(temp)await call(ch,'unlink',tmp).catch(()=>{});}
}
async function serveSftp({req,res,url,ch,json}){
  const aborted=()=>res.destroyed&&!res.writableFinished;
  const op=url.searchParams.get('op'), p=validPath(url.searchParams.get('path')||'.');
  if(req.method==='GET'){
    if(op==='list'){
      const canonical=await call(ch,'realpath',p);
      const out=await walk(ch,canonical);
      return json(res,200,{path:canonical,...out});
    }
    if(op==='edit'||op==='download'){
      const {bytes}=await readFile(ch,itemPath(p),op==='edit'?MAX_EDIT:MAX_TRANSFER);
      if(op==='edit'){
        let text;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw new UserError('Редактор открывает только текст UTF-8');}
        if(text.includes('\0'))throw new UserError('Редактор открывает только текстовые файлы');
        return json(res,200,{text,revision:sha(bytes)});
      }
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'Content-Disposition':'attachment'});res.end(bytes);return;
    }
  }
  if(req.method==='POST'){
    if(op==='mkdir'){await call(ch,'mkdir',posix.join(p,filename(url.searchParams.get('name'))),{mode:0o700});return json(res,201,{ok:true});}
    if(op==='rename'){
      const dest=posix.join(posix.dirname(itemPath(p)),filename(url.searchParams.get('name')));
      if(await exists(ch,dest))throw new UserError('Такое имя уже занято',409);
      await call(ch,'rename',p,dest);return json(res,200,{ok:true});
    }
    if(op==='upload'){const dest=posix.join(p,filename(req.headers['x-abs-filename']?decodeURIComponent(req.headers['x-abs-filename']):''));await writeAtomic(ch,dest,await requestBody(req,MAX_TRANSFER),{aborted});return json(res,201,{ok:true});}
    if(op==='save'){
      itemPath(p);const expected=req.headers['x-abs-revision']||'';
      if(!/^[a-f0-9]{64}$/.test(expected))throw new UserError('Не указан отпечаток открытого файла');
      const body=await requestBody(req,MAX_EDIT);
      let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(body);}catch{throw new UserError('Редактор сохраняет только UTF-8');}
      if(text.includes('\0'))throw new UserError('Редактор сохраняет только текст');
      const {stats}=await readFile(ch,p,MAX_EDIT);
      await writeAtomic(ch,p,body,{replace:true,expected,original:stats,aborted});
      return json(res,200,{revision:sha(body)});
    }
  }
  throw new UserError('Операция не поддерживается',405);
}
module.exports={serveSftp,UserError,MAX_TRANSFER};
