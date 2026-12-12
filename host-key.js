'use strict';
const {Client}=require('ssh2');
const {fingerprint}=require('./ssh-route');
function readHostKey(host,port){
  return new Promise((resolve,reject)=>{
    const ssh=new Client();
    let done=false;
    const finish=(error,value)=>{
      if(done)return;
      done=true;clearTimeout(timer);
      if(error)reject(error);else resolve(value);
    };
    const unavailable=()=>finish(Error('Не удалось получить ключ. Проверь IP, порт и доступность SSH.'));
    const timer=setTimeout(()=>{unavailable();ssh.destroy();},7000);
    ssh.on('error',unavailable);
    ssh.on('close',unavailable);
    try{
      ssh.connect({
        host,port,username:'host-key-check',readyTimeout:6000,
        hostVerifier:key=>{
          finish(null,fingerprint(key));
          // Deliberately reject the handshake: never request authentication here.
          return false;
        }
      });
    }catch{unavailable();}
  });
}
module.exports={readHostKey};
