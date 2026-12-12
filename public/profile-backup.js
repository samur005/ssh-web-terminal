'use strict';

const backupEl=id=>document.getElementById(id);
const backupDialog=backupEl('backup-dialog'), backupForm=backupEl('backup-form'), backupStatus=backupEl('backup-status');
const backupApply=backupEl('backup-apply'), backupSubmit=backupEl('backup-submit');
let backupPending=null, backupBusy=false, backupEpoch=0;
function backupClear(){backupPending=null;backupApply.hidden=true;}
function backupMode(){
  backupClear();backupStatus.textContent='';
  const importing=backupForm.elements.mode.value==='import';
  backupEl('backup-file-label').hidden=!importing;
  backupForm.elements.file.required=importing;
  backupSubmit.textContent=importing?'Проверить копию':'Скачать зашифрованный файл';
}
function setBackupBusy(value){
  backupBusy=value;backupSubmit.disabled=backupApply.disabled=backupForm.elements.mode.disabled=backupForm.elements.file.disabled=value;
}
async function backupRequest(mode,profiles){
  const r=await fetch('/profiles/import',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode,profiles})});
  const data=await r.json();if(!r.ok)throw Error(data.error||'Не удалось импортировать профили.');return data;
}
function downloadProfileBackup(data){
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download='ssh-profiles-'+new Date().toISOString().slice(0,10)+'.abs-profile-backup.json';
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
function openProfileBackup(){
  setDrawer(false);backupForm.reset();backupMode();backupDialog.showModal();
}
backupEl('profile-backup').onclick=openProfileBackup;
backupEl('backup-close').onclick=()=>backupDialog.close();
backupDialog.addEventListener('close',()=>{backupEpoch++;backupClear();backupForm.reset();setBackupBusy(false);});
backupForm.elements.mode.onchange=backupMode;
backupForm.elements.file.onchange=()=>{backupClear();backupStatus.textContent='';};
backupForm.elements.pass.oninput=()=>{if(backupPending){backupClear();backupStatus.textContent='';}};
backupForm.onsubmit=async e=>{
  e.preventDefault();if(backupBusy)return;
  backupClear();const mode=backupForm.elements.mode.value,file=backupForm.elements.file.files[0],pass=backupForm.elements.pass.value;
  backupForm.elements.pass.value='';
  const epoch=++backupEpoch;setBackupBusy(true);
  backupStatus.textContent=mode==='import'?'Проверяю копию…':'Шифрую профили…';
  try{
    if(mode==='export'){
      const r=await fetch('/profiles');if(!r.ok)throw Error('Не удалось получить профили.');
      const current=await r.json();
      const records=current.filter(p=>p.available).map(({target,name,group,notes})=>({target,name,group,notes}));
      const encrypted=await ProfileVault.seal(records,pass);
      if(epoch!==backupEpoch||!backupDialog.open)return;
      downloadProfileBackup(encrypted);
      backupStatus.textContent='Профилей в копии: '+records.length+'.'+(records.length<current.length?' Недоступные SSH-цели пропущены.':'');
    }else{
      if(!file||file.size>1500000)throw Error('Выбери зашифрованный файл до 1,5 МБ.');
      let envelope;try{envelope=JSON.parse(await file.text());}catch{throw Error('Не удалось прочитать файл как JSON.');}
      const records=await ProfileVault.open(envelope,pass);
      if(epoch!==backupEpoch)return;
      const preview=await backupRequest('preview',records);
      if(epoch!==backupEpoch||!backupDialog.open)return;
      backupStatus.textContent='Будет добавлено: '+preview.added+'. Совпадений пропущено: '+preview.skipped+'.';
      if(preview.added){backupPending=records;backupApply.hidden=false;}
    }
  }catch(error){if(epoch===backupEpoch)backupStatus.textContent=error.message||'Не удалось обработать копию.';}
  finally{if(epoch===backupEpoch)setBackupBusy(false);}
};
backupApply.onclick=async()=>{
  if(backupBusy||!backupPending)return;
  const epoch=++backupEpoch, records=backupPending;backupClear();setBackupBusy(true);
  backupStatus.textContent='Добавляю профили…';
  try{
    const result=await backupRequest('merge',records);
    if(epoch!==backupEpoch)return;
    backupStatus.textContent='Добавлено: '+result.added+'. Пропущено: '+result.skipped+'.';
    await loadInventory();
  }catch(error){if(epoch===backupEpoch)backupStatus.textContent=error.message||'Проверь, изменился ли список профилей.';}
  finally{if(epoch===backupEpoch)setBackupBusy(false);}
};
