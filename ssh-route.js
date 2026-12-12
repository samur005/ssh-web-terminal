'use strict';
const crypto=require('node:crypto');
const MAX_HOPS=5;
class RouteError extends Error{
  constructor(message,retry=false){super(message);this.retry=retry;}
}
function routeFor(targets,id){
  const reverse=[],seen=new Set();
  for(let next=id;next!==undefined;){
    if(typeof next!=='string'||seen.has(next))throw Error('hosts.json: invalid jump reference or loop');
    const h=targets.get(next);
    if(!h)throw Error('hosts.json: jump target is not in the allowlist');
    if(reverse.length>=MAX_HOPS+1)throw Error('hosts.json: up to five SSH jump hosts are supported');
    seen.add(next);reverse.push(h);next=h.jump;
  }
  if(!reverse.length)throw Error('hosts.json: target ID required');
  return reverse.reverse();
}
function parseJumpAuth(route,data){
  if(route.length===1&&(data===undefined||(Array.isArray(data)&&data.length===0)))return [];
  if(!Array.isArray(data)||data.length!==route.length-1)throw new RouteError('Укажи данные входа для каждого jump host.');
  return data.map((x,i)=>{
    if(!x||x.id!==route[i].id||!['password','key'].includes(x.method)||typeof x.secret!=='string'||!x.secret||x.secret.length>16384||
      (x.passphrase!==undefined&&(typeof x.passphrase!=='string'||x.passphrase.length>4096)))
      throw new RouteError('Некорректные данные входа для jump host.');
    return x.method==='key'?{privateKey:x.secret,passphrase:x.passphrase}:{password:x.secret};
  });
}
function fingerprint(key){return 'SHA256:'+crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/,'');}
function verifyHost(key,expected){
  const actual=fingerprint(key);
  return Buffer.byteLength(actual)===Buffer.byteLength(expected)&&crypto.timingSafeEqual(Buffer.from(actual),Buffer.from(expected));
}
function isTemporary(e){
  return ['client-timeout','client-socket'].includes(e?.level)||['ETIMEDOUT','ECONNRESET','ECONNREFUSED','EPIPE','EHOSTUNREACH','ENETUNREACH'].includes(e?.code);
}
async function connectJumps(route,auth,{Client,clients,active,onLost}){
  let sock;
  for(let i=0;i<route.length-1;i++){
    if(!active())throw new RouteError('SSH-сессия закрыта.');
    const h=route[i],target=route[i+1],hop=new Client();
    clients.add(hop);
    let mismatch=false,ready=false;
    await new Promise((resolve,reject)=>{
      hop.on('error',e=>{
        if(!active())return reject(new RouteError('SSH-сессия закрыта.'));
        const failure=mismatch?new RouteError('Ключ jump host не совпадает. Проверь отпечаток.'):
          e?.level==='client-authentication'?new RouteError('Jump host отклонил данные входа.'):
          new RouteError('Не удалось связаться с jump host.',ready||isTemporary(e));
        if(ready)onLost(failure);else reject(failure);
      });
      hop.on('close',()=>{
        const failure=new RouteError('Канал jump host закрыт.',!mismatch);
        if(ready){if(active())onLost(failure);}else reject(failure);
      });
      hop.once('ready',()=>{ready=true;resolve();});
      try{hop.connect({host:h.host,port:h.port,username:h.user,...auth[i],...(sock?{sock}:{}),readyTimeout:12000,keepaliveInterval:20000,keepaliveCountMax:2,
        hostVerifier:key=>{const ok=verifyHost(key,h.fingerprint);mismatch=!ok;return ok;}
      });}catch{reject(new RouteError('Не удалось начать вход на jump host. Проверь формат ключа.'));}
    });
    if(!active())throw new RouteError('SSH-сессия закрыта.');
    sock=await new Promise((ok,fail)=>{
      hop.forwardOut('127.0.0.1',0,target.host,target.port,(error,stream)=>{
        if(error)return fail(new RouteError('Jump host не открыл туннель к следующей разрешённой цели.'));
        if(!active()){stream.destroy();return fail(new RouteError('SSH-сессия закрыта.'));}
        ok(stream);
      });
    });
  }
  return sock;
}
module.exports={MAX_HOPS,RouteError,routeFor,parseJumpAuth,fingerprint,verifyHost,connectJumps};
