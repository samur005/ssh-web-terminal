'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {promisify}=require('node:util');
const scrypt=promisify(crypto.scrypt);
const usernamePattern=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const key=(password,salt)=>scrypt(password,Buffer.from(salt,'hex'),32,{N:32768,r:8,p:1,maxmem:48*1024*1024});
const tokenEqual=(a,b)=>crypto.timingSafeEqual(...[a,b].map(x=>crypto.createHash('sha256').update(x).digest()));
function openAccount(file,token){
  let state=null, busy=0;
  try {
    state=JSON.parse(fs.readFileSync(file,'utf8'));
    if(state?.version!==1||typeof state.username!=='string'||!usernamePattern.test(state.username)||
      typeof state.salt!=='string'||! /^[0-9a-f]{32}$/.test(state.salt)||
      typeof state.hash!=='string'||! /^[0-9a-f]{64}$/.test(state.hash)) throw Error('Invalid panel account store');
  }catch(e){if(e.code!=='ENOENT')throw e;}
  async function limited(fn){
    if(busy>=2)throw Object.assign(Error('Вход занят. Повтори попытку.'),{status:429});
    busy++;try{return await fn();}finally{busy--;}
  }
  async function verify(old,password){
    if(typeof password!=='string'||!password||Buffer.byteLength(password)>1024)return false;
    if(!old)return tokenEqual(password,token);
    return crypto.timingSafeEqual(await key(password,old.salt),Buffer.from(old.hash,'hex'));
  }
  return {
    info:()=>({configured:!!state,username:state?.username||'admin'}),
    async login(body){
      if(!body||typeof body!=='object')return false;
      const old=state;
      const username=body.username??(!old&&typeof body.token==='string'?'admin':null);
      if(username!==(old?.username||'admin'))return false;
      const valid=await limited(()=>verify(old,body.password??(!old?body.token:undefined)));
      return valid&&old===state;
    },
    async update(body,stillAuthorized){
      const old=state, username=body?.username, password=body?.password;
      if(typeof username!=='string'||!usernamePattern.test(username))throw Object.assign(Error('Логин: от 1 до 64 латинских букв, цифр или знаков . _ -'),{status:400});
      if(typeof password!=='string'||[...password].length<14||Buffer.byteLength(password)>256||
        password.toLowerCase()===username.toLowerCase()||/^(.{1,4})\1+$/u.test(password))
        throw Object.assign(Error('Укажи уникальный пароль: от 14 символов, максимум 256 байт.'),{status:400});
      return limited(async()=>{
        if(!await verify(old,body.current))throw Object.assign(Error('Неверный текущий пароль или код.'),{status:401});
        if(password===body.current||tokenEqual(password,token))throw Object.assign(Error('Выбери новый пароль, отличный от текущего кода или пароля.'),{status:400});
        const salt=crypto.randomBytes(16).toString('hex'),hash=(await key(password,salt)).toString('hex');
        if(old!==state||!stillAuthorized())throw Object.assign(Error('Сессия изменилась. Войди снова.'),{status:409});
        fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
        const tmp=file+'.'+crypto.randomUUID()+'.tmp';
        try{
          fs.writeFileSync(tmp,JSON.stringify({version:1,username,salt,hash})+'\n',{mode:0o600,flag:'wx'});
          fs.renameSync(tmp,file);
          state={version:1,username,salt,hash};
        }finally{fs.rmSync(tmp,{force:true});}
      });
    }
  };
}
module.exports={openAccount};
