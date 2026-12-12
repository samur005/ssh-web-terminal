'use strict';
const fileEl=id=>document.getElementById(id);
const fileDlg=fileEl('files-dialog'), editorBox=fileEl('file-editor'), editorText=fileEl('editor-text');
let remoteFiles={token:null,path:'.',busy:false,xhr:null,closed:false};
let workingFile=null;
function fileStatus(text,error=false){
  const e=fileEl('files-status');e.textContent=text;e.toggleAttribute('data-error',error);
}
function fileURL(op,path,extra){
  return '/files?'+new URLSearchParams({op,path,...extra});
}
function filePath(parent,name){return parent==='/'?'/'+name:parent+'/'+name;}
function parentPath(path){return path.slice(0,path.lastIndexOf('/'))||'/';}
function fileButton(name,action){
  const button=document.createElement('button');button.type='button';button.textContent=name;button.onclick=action;return button;
}
function closeEditor(ask=true){
  if(ask&&workingFile&&editorText.value!==workingFile.initial&&!confirm('Закрыть редактор без сохранения изменений?'))return false;
  workingFile=null;editorText.value='';editorBox.hidden=true;return true;
}
async function runFileAction(action){
  const ctx=remoteFiles;
  if(ctx.closed||!ctx.token){fileStatus('SSH-сессия закрыта',true);return;}
  if(ctx.busy){fileStatus('Дождись завершения текущей операции.');return;}
  ctx.busy=true;
  try{await action(ctx);}catch(e){if(remoteFiles===ctx&&fileDlg.open)fileStatus(e.message||'Операция не выполнена',true);}
  finally{ctx.busy=false;}
}
async function fileJSON(ctx,op,path,{method='GET',headers={},body,params}={}){
  const r=await fetch(fileURL(op,path,params),{method,body,headers:{'X-ABS-File-Session':ctx.token,...headers}});
  const content=await r.json();
  if(!r.ok)throw Error(content.error||'Операция не выполнена');
  return content;
}
function openFiles(token){
  if(fileDlg.open&&!closeEditor())return;
  remoteFiles={token,path:'.',busy:false,xhr:null,closed:false};
  closeEditor(false);fileEl('files-list').replaceChildren();fileEl('files-path').value='.';
  if(!fileDlg.open)fileDlg.showModal();
  browseFiles('.');
}
function notifyFilesClosed(token){
  const ctx=remoteFiles;
  if(ctx.token!==token)return;
  ctx.closed=true;
  if(ctx.xhr)ctx.xhr.abort();
  if(fileDlg.open)fileStatus('SSH-сессия закрыта. Несохранённый текст можно скопировать.',true);
}
function browseFiles(path){return runFileAction(ctx=>reloadFiles(ctx,path));}
async function reloadFiles(ctx,path){
  const result=await fileJSON(ctx,'list',path);
  if(remoteFiles!==ctx||!fileDlg.open||ctx.closed)return;
  ctx.path=result.path;fileEl('files-path').value=result.path;
  const list=fileEl('files-list');list.replaceChildren();
  const items=result.items.sort((a,b)=>(a.kind==='dir'?0:1)-(b.kind==='dir'?0:1)||a.name.localeCompare(b.name,'ru'));
  for(const item of items){
    const row=document.createElement('div');row.className='file-row';const p=filePath(ctx.path,item.name);
    if(item.kind==='dir')row.append(fileButton('📁 '+item.name,()=>browseFiles(p)));
    else{
      const label=document.createElement('strong');label.textContent=item.name;row.append(label);
      if(item.kind==='file'){
        row.append(fileButton('Скачать',()=>transferFile('download',p,null,item.name)));
        if(item.size<=1024*1024)row.append(fileButton('Править',()=>editRemote(p)));
      }
    }
    row.append(fileButton('Переименовать',()=>{
      const name=prompt('Новое имя файла или папки',item.name);
      if(name&&name!==item.name)runFileAction(async context=>{
        await fileJSON(context,'rename',p,{method:'POST',params:{name}});await reloadFiles(context,context.path);
      });
    }));
    list.append(row);
  }
  fileStatus(result.truncated?'Показаны первые '+items.length+' записей.':items.length?'':'Папка пуста.');
}
function editRemote(path){
  if(!closeEditor())return;
  return runFileAction(async ctx=>{
    const f=await fileJSON(ctx,'edit',path);
    if(ctx!==remoteFiles||ctx.closed||!fileDlg.open)return;
    editorBox.hidden=false;fileEl('editor-name').textContent=path;editorText.value=f.text;
    const lf=f.text.replace(/\r\n/g,'');
    workingFile={path,revision:f.revision,initial:editorText.value,raw:f.text,crlf:f.text.includes('\r\n')&&!lf.includes('\n')&&!lf.includes('\r')};
    editorText.focus();fileStatus('');
  });
}
function saveRemote(){
  if(!workingFile)return;
  const f=workingFile, typed=editorText.value;
  const text=typed===f.initial?f.raw:f.crlf?typed.replace(/\n/g,'\r\n'):typed;
  return runFileAction(async ctx=>{
    const r=await fileJSON(ctx,'save',f.path,{method:'POST',body:text,headers:{'X-ABS-Revision':f.revision,'Content-Type':'text/plain; charset=utf-8'}});
    if(ctx!==remoteFiles||workingFile!==f||!fileDlg.open)return;
    Object.assign(f,{revision:r.revision,initial:typed,raw:text});fileStatus('Файл сохранён.');
  });
}
function transferFile(op,path,file,name){
  if(file&&file.size>16*1024*1024){fileStatus('Максимальный размер файла: 16 МиБ.',true);return;}
  return runFileAction(async ctx=>{
    const xhr=new XMLHttpRequest(), prog=fileEl('files-progress'), cancel=fileEl('files-abort');
    ctx.xhr=xhr;prog.hidden=false;prog.removeAttribute('value');cancel.hidden=false;
    try{
      const data=await new Promise((ok,fail)=>{
        xhr.open(file?'POST':'GET',fileURL(op,path));xhr.responseType='blob';xhr.timeout=120000;
        xhr.setRequestHeader('X-ABS-File-Session',ctx.token);
        if(file)xhr.setRequestHeader('X-ABS-Filename',encodeURIComponent(name));
        const progress=e=>{if(e.lengthComputable){prog.max=Math.max(1,e.total);prog.value=e.loaded;}};
        (file?xhr.upload:xhr).onprogress=progress;
        xhr.onload=async()=>{
          if(xhr.status>=200&&xhr.status<300){ok(xhr.response);return;}
          try{fail(Error(JSON.parse(await xhr.response.text()).error||'Ошибка передачи'));}catch{fail(Error('Ошибка передачи'));}
        };
        xhr.onerror=()=>fail(Error('Ошибка соединения'));xhr.ontimeout=()=>fail(Error('Время ожидания истекло. Проверь список файлов.'));
        xhr.onabort=()=>fail(Error('Передача отменена. Если загрузка уже завершилась, обнови список файлов.'));
        xhr.send(file||null);
      });
      if(remoteFiles!==ctx||!fileDlg.open)return;
      if(file)await reloadFiles(ctx,ctx.path);
      else {
        const url=URL.createObjectURL(data);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
        fileStatus('Файл передан браузеру для скачивания.');
      }
    }finally{
      ctx.xhr=null;
      if(remoteFiles===ctx){prog.hidden=true;cancel.hidden=true;}
    }
  });
}
fileEl('file-path-form').onsubmit=e=>{e.preventDefault();browseFiles(fileEl('files-path').value.trim());};
fileEl('files-parent').onclick=()=>browseFiles(parentPath(remoteFiles.path));
fileEl('files-close').onclick=()=>{if(closeEditor())fileDlg.close();};
fileDlg.addEventListener('cancel',e=>{if(!closeEditor())e.preventDefault();});
fileDlg.addEventListener('close',()=>{remoteFiles.xhr?.abort();remoteFiles.token=null;});
fileEl('files-abort').onclick=()=>remoteFiles.xhr?.abort();
fileEl('files-upload').onchange=e=>{const f=e.target.files[0];e.target.value='';if(f)transferFile('upload',remoteFiles.path,f,f.name);};
fileEl('files-mkdir').onclick=()=>{
  const name=prompt('Имя новой папки');if(!name)return;
  runFileAction(async ctx=>{await fileJSON(ctx,'mkdir',ctx.path,{method:'POST',params:{name}});await reloadFiles(ctx,ctx.path);});
};
fileEl('editor-close').onclick=()=>closeEditor();
fileEl('editor-save').onclick=saveRemote;
editorText.onkeydown=e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();saveRemote();}};
