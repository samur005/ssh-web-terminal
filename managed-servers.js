'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),net=require('node:net');
const {utils:{parseKey}}=require('ssh2');
const v4=new net.BlockList(), v6=new net.BlockList(), public6=new net.BlockList();
for(const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]])v4.addSubnet(ip,bits,'ipv4');
for(const [ip,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])v6.addSubnet(ip,bits,'ipv6');
public6.addSubnet('2000::',3,'ipv6');
const idPattern=/^web-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function isPublicIP(host){
  if(typeof host!=='string'||host.includes('%'))return false;
  const family=net.isIP(host);
  return family===4?!v4.check(host,'ipv4'):family===6&&public6.check(host,'ipv6')&&!v6.check(host,'ipv6');
}
function validate(h,id){
  const name=typeof h?.name==='string'?h.name.trim():'';
  const user=typeof h?.user==='string'?h.user.trim():'';
  const host=typeof h?.host==='string'?h.host.trim():'';
  const fingerprint=typeof h?.fingerprint==='string'?h.fingerprint.trim():'';
  const port=h?.port;
  if(!idPattern.test(id)||!name||name.length>100)throw Error('Укажи название сервера (до 100 символов).');
  if(!isPublicIP(host))throw Error('Укажи публичный IPv4 или IPv6. Локальные адреса добавляются через hosts.json.');
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Укажи SSH-порт от 1 до 65535.');
  if(!/^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,63}$/.test(user))throw Error('Укажи SSH-логин.');
  if(!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint))throw Error('Укажи проверенный отпечаток ключа SSH (SHA256).');
  const authMethod=h.authMethod===undefined?'password':h.authMethod;
  if(authMethod!=='password'&&authMethod!=='key')throw Error('Выбери пароль или SSH-ключ.');
  return {id,name,host,port,user,fingerprint,authMethod};
}
const aad=h=>Buffer.from(JSON.stringify([1,h.id,h.host,h.port,h.user,h.fingerprint]));
const secretPattern={iv:/^[0-9a-f]{24}$/,tag:/^[0-9a-f]{32}$/,data:/^(?:[0-9a-f]{2}){1,4096}$/};
function openServers(file,supplied){
  if(supplied&&!/^[0-9a-fA-F]{64}$/.test(supplied))throw Error('PANEL_SSH_STORAGE_KEY must be 32 random bytes in hex');
  const key=supplied?Buffer.from(supplied,'hex'):null;
  let records=new Map();
  const keyAAD=h=>Buffer.concat([aad(h),Buffer.from(':private-key')]);
  function encrypt(h,secret,associated=aad(h)){
    const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);
    c.setAAD(associated);const data=Buffer.concat([c.update(secret,'utf8'),c.final()]);
    return {iv:iv.toString('hex'),tag:c.getAuthTag().toString('hex'),data:data.toString('hex')};
  }
  function decrypt(h,field='secret'){
    if(!h?.[field]||!key)return null;
    const {iv,tag,data}=h[field],c=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'hex'));
    c.setAAD(field==='keySecret'?keyAAD(h):aad(h));c.setAuthTag(Buffer.from(tag,'hex'));
    return Buffer.concat([c.update(Buffer.from(data,'hex')),c.final()]).toString('utf8');
  }
  try{
    const rows=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!Array.isArray(rows)||rows.length>50)throw Error('Invalid managed server store');
    if(!key&&rows.length)throw Error('PANEL_SSH_STORAGE_KEY is required for the existing server store');
    for(const row of rows){
      const h=validate(row,row.id);
      if(records.has(h.id))throw Error('Duplicate managed server');
      if(row.secret!==undefined){
        if(!row.secret||Object.entries(secretPattern).some(([k,p])=>typeof row.secret[k]!=='string'||!p.test(row.secret[k])))throw Error('Invalid encrypted SSH password');
        h.secret=row.secret;
        try{decrypt(h);}catch{throw Error('Unable to verify encrypted SSH password');}
      }
      if(row.keySecret!==undefined){
        const {iv,tag,data}=row.keySecret||{};
        if(!secretPattern.iv.test(iv)||!secretPattern.tag.test(tag)||typeof data!=='string'||data.length>131072||data.length%2||!/^[a-f0-9]+$/.test(data))throw Error('Invalid encrypted SSH key');
        h.keySecret={iv,tag,data};
        try{JSON.parse(decrypt(h,'keySecret'));}catch{throw Error('Unable to verify encrypted SSH key');}
      }
      records.set(h.id,h);
    }
  }catch(e){if(e.code!=='ENOENT')throw e;}
  function save(next){
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    const tmp=file+'.'+crypto.randomUUID()+'.tmp';
    try{fs.writeFileSync(tmp,JSON.stringify([...next.values()])+'\n',{mode:0o600,flag:'wx'});fs.renameSync(tmp,file);records=next;}
    finally{fs.rmSync(tmp,{force:true});}
  }
  const clean=({secret,keySecret,...fields})=>({...fields,savedPassword:!!secret,savedKey:!!keySecret});
  return {
    enabled:!!key, all:()=>[...records.values()].map(clean),
    get:id=>records.has(id)?clean(records.get(id)):undefined,
    password:id=>decrypt(records.get(id)),
    privateKey:id=>JSON.parse(decrypt(records.get(id),'keySecret')),
    put(body,id){
      if(!key)throw Error('Хранилище SSH не настроено.');
      const old=records.get(id),h=validate(body,id);
      if(!old&&records.size>=50)throw Error('Достигнут лимит в 50 серверов.');
      const same=old&&aad(old).equals(aad(h));
      if(h.authMethod==='key'){
        if(body.saveKey!==undefined&&typeof body.saveKey!=='boolean')throw Error('Проверь настройки сохранения SSH-ключа.');
        if(body.privateKey!==undefined||body.passphrase!==undefined){
          if(body.saveKey!==true||typeof body.privateKey!=='string'||!body.privateKey.trim()||Buffer.byteLength(body.privateKey)>16384||
            (body.passphrase!==undefined&&(typeof body.passphrase!=='string'||Buffer.byteLength(body.passphrase)>4096)))throw Error('Проверь SSH-ключ и парольную фразу.');
          const parsed=parseKey(body.privateKey,body.passphrase||undefined);
          if(parsed instanceof Error||Array.isArray(parsed)||!parsed.isPrivateKey())throw Error('Неверный приватный SSH-ключ или парольная фраза.');
          h.keySecret=encrypt(h,JSON.stringify({privateKey:body.privateKey,passphrase:body.passphrase||undefined}),keyAAD(h));
        }else if(body.saveKey!==false&&same&&old.keySecret)h.keySecret=old.keySecret;
        else if(body.saveKey===true)throw Error('Введи приватный SSH-ключ для этого сервера.');

        if(body.password!==undefined||body.savePassword!==undefined)throw Error('Для SSH-ключа не передавай пароль SSH.');
        if(old?.secret&&aad(old).equals(aad(h)))h.secret=old.secret;
      }else if(typeof body.savePassword!=='boolean'||(body.password!==undefined&&(typeof body.password!=='string'||Buffer.byteLength(body.password)>4096))){
        throw Error('Проверь пароль SSH.');
      }else if(body.savePassword){
        if(body.password)h.secret=encrypt(h,body.password);
        else if(old?.secret&&aad(old).equals(aad(h)))h.secret=old.secret;
        else throw Error('Введи пароль для этого сервера.');
      }
      if(h.authMethod==='password'&&same&&old.keySecret)h.keySecret=old.keySecret;
      save(new Map(records).set(id,h));return clean(h);
    },
    remove(id){
      if(!key)throw Error('Хранилище SSH не настроено.');
      const next=new Map(records);next.delete(id);save(next);
    }
  };
}
module.exports={openServers,isPublicIP,idPattern};
