'use strict';

const ProfileVault=(()=>{
  const format='ssh-web-terminal-profiles',rounds=600000;
  const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
  const additionalData=encoder.encode(format+':1:PBKDF2-SHA256:AES-GCM');
  const toB64=arr=>{
    let s='';for(let i=0;i<arr.length;i+=8192)s+=String.fromCharCode(...arr.subarray(i,i+8192));return btoa(s);
  };
  function fromB64(s,max){
    if(typeof s!=='string'||s.length>Math.ceil(max/3)*4||!/^[A-Za-z0-9+/]*={0,2}$/.test(s)||s.length%4!==0)throw Error('Повреждён файл резервной копии.');
    const value=Uint8Array.from(atob(s),x=>x.charCodeAt(0));
    if(value.length>max)throw Error('Повреждён файл резервной копии.');
    return value;
  }
  function clean(profiles){
    if(!Array.isArray(profiles)||profiles.length>100)throw Error('Некорректный список профилей.');
    return profiles.map(p=>{
      if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!['target','name','group','notes'].includes(k))||
         typeof p.target!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(p.target)||
         typeof p.name!=='string'||!p.name.trim()||p.name.length>100||
         typeof p.group!=='string'||p.group.length>80||typeof p.notes!=='string'||p.notes.length>1500)
        throw Error('Некорректный профиль или неподдерживаемые поля.');
      return {target:p.target,name:p.name,group:p.group,notes:p.notes};
    });
  }
  async function derived(pass,salt,usage){
    if(typeof pass!=='string'||pass.length<12||pass.length>1024)throw Error('Фраза должна содержать от 12 до 1024 символов.');
    if(!globalThis.crypto?.subtle)throw Error('Для шифрования нужен современный браузер и HTTPS.');
    const raw=encoder.encode(pass);
    try{
      const k=await crypto.subtle.importKey('raw',raw,'PBKDF2',false,['deriveKey']);
      return await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:rounds},k,{name:'AES-GCM',length:256},false,[usage]);
    }finally{raw.fill(0);}
  }
  async function seal(profiles,pass){
    const plaintext=encoder.encode(JSON.stringify(clean(profiles)));
    const salt=crypto.getRandomValues(new Uint8Array(16));
    const iv=crypto.getRandomValues(new Uint8Array(12));
    try{
      const key=await derived(pass,salt,'encrypt');
      const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,plaintext));
      return {format,version:1,kdf:'PBKDF2-SHA256',iterations:rounds,cipher:'AES-256-GCM',salt:toB64(salt),iv:toB64(iv),data:toB64(encrypted)};
    }finally{plaintext.fill(0);}
  }
  async function open(object,pass){
    if(!object||object.format!==format||object.version!==1||object.kdf!=='PBKDF2-SHA256'||object.iterations!==rounds||object.cipher!=='AES-256-GCM')
      throw Error('Неподдерживаемый формат резервной копии.');
    const salt=fromB64(object.salt,16),iv=fromB64(object.iv,12),data=fromB64(object.data,1048576);
    if(salt.length!==16||iv.length!==12||data.length<16)throw Error('Повреждён файл резервной копии.');
    const key=await derived(pass,salt,'decrypt');
    let plain;
    try{plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData},key,data));}
    catch{throw Error('Неверная фраза или файл повреждён.');}
    try{return clean(JSON.parse(decoder.decode(plain)));}finally{plain.fill(0);}
  }
  return Object.freeze({seal,open});
})();
if(typeof module!=='undefined')module.exports=ProfileVault;
