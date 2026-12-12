'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync('public/index.html','utf8'),js=fs.readFileSync('public/app.js','utf8');
async function run({configured,accept,choice,available=true}){
  const dom=new JSDOM(html,{url:'https://ssh.example.test',runScripts:'outside-only'});
  const w=dom.window,d=w.document,el=id=>d.getElementById(id);
  const credentials=[],loginRequests=[];
  let signed=false;
  w.matchMedia=()=>({matches:false,addEventListener(){}});
  for(const dialog of d.querySelectorAll('dialog')){dialog.showModal=()=>dialog.setAttribute('open','');dialog.close=()=>dialog.removeAttribute('open');}
  if(available){
    w.PasswordCredential=class{constructor(record){Object.assign(this,record);}};
    Object.defineProperty(w.navigator,'credentials',{value:{async store(c){credentials.push(c);}}});
  }
  w.fetch=async (route,options)=>{
    if(route==='/auth-state')return {ok:true,json:async()=>({configured,...(signed?{username:'fixture'}:{})})};
    if(route==='/login'){
      loginRequests.push(JSON.parse(options.body));signed=accept;
      return {ok:accept,status:accept?200:401,json:async()=>({error:'Неверные данные'})};
    }
    return {ok:signed,status:signed?200:401,json:async()=>[]};
  };
  try{
    w.eval(js);await new Promise(r=>setImmediate(r));
    const form=el('login-form'),eye=el('login-show-password'),password=form.elements.password;
    assert.equal(el('login-save-label').hidden,!(configured&&available));
    assert.equal(form.elements.savePassword.checked,false);
    form.elements.username.value='fixture';password.value='fixture-not-a-real-password';
    eye.click();assert.equal(password.type,'text');assert.equal(eye.getAttribute('aria-pressed'),'true');
    eye.click();assert.equal(password.type,'password');assert.equal(eye.getAttribute('aria-pressed'),'false');
    assert.equal(password.value,'fixture-not-a-real-password');
    eye.click();form.elements.savePassword.checked=choice;
    await form.onsubmit({currentTarget:form,preventDefault(){}});
    assert.equal(password.type,'password');assert.equal(password.value,'');
    assert.deepEqual(loginRequests,[{username:'fixture',password:'fixture-not-a-real-password'}]);
    assert.equal(credentials.length,Number(configured&&accept&&choice&&available));
    assert.equal(w.localStorage.length,0);
  }finally{w.close();}
}
(async()=>{
  for(const setup of [
    {configured:true,accept:true,choice:true},
    {configured:true,accept:true,choice:false},
    {configured:true,accept:false,choice:true},
    {configured:false,accept:true,choice:true},
    {configured:true,accept:true,choice:true,available:false}
  ])await run(setup);
  console.log('PASS: password visibility, browser opt-in, failed/initial login exclusion and no local storage');
})().catch(err=>{console.error(err);process.exitCode=1;});
