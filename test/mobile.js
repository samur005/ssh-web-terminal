'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync('public/index.html','utf8');
const app=fs.readFileSync('public/app.js','utf8');
const dom=new JSDOM(html,{url:'https://ssh.example.test',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window,d=w.document;
function el(id){return d.getElementById(id);}
let onMediaChange;
const media={matches:true,addEventListener(type,fn){assert.equal(type,'change');onMediaChange=fn;}};
const vv=new w.EventTarget();
vv.height=740;vv.scale=1;
Object.defineProperty(w,'visualViewport',{value:vv});
w.matchMedia=()=>media;
w.fetch=async route=>({ok:true,status:200,async json(){
  if(route==='/auth-state')return {configured:true,username:'admin',managedServers:true};
  if(route==='/profiles')return [{id:'demo',target:'t',name:'Demo',host:'ssh.example.test',port:22,user:'admin',group:'VPS',available:true}];
  if(route==='/targets')return [{id:'t',name:'Demo',host:'ssh.example.test',port:22,user:'admin'}];
  throw Error('Unexpected request '+route);
}});
for(const dlg of d.querySelectorAll('dialog')){
  dlg.showModal=()=>{dlg.setAttribute('open','');};
  dlg.close=()=>{dlg.removeAttribute('open');dlg.dispatchEvent(new w.Event('close'));};
}
w.eval(app);
async function test(){
  await new Promise(r=>setImmediate(r));
  const drawer=el('server-sidebar'), toggle=el('mobile-servers');
  assert.equal(el('app').hidden,false);
  assert.equal(d.documentElement.style.getPropertyValue('--visible-height'),'740px');
  assert.equal(drawer.inert,true);
  toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'),'true');
  assert.equal(drawer.getAttribute('aria-modal'),'true');
  assert.equal(el('terminal-main').inert,true);
  assert.equal(d.activeElement,el('mobile-close-servers'));
  d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(toggle.getAttribute('aria-expanded'),'false');
  assert.equal(d.activeElement,toggle);
  assert.equal(el('terminal-main').inert,false);
  toggle.click();el('drawer-scrim').click();assert.equal(drawer.inert,true);
  toggle.click();el('new').click();
  assert.equal(drawer.inert,true);assert.equal(el('connect').open,true);
  el('connect').close();
  toggle.click();el('account-open').click();
  assert.equal(drawer.inert,true);assert.equal(el('account-dialog').open,true);
  assert.equal(el('account-form').elements.username.value,'admin');
  el('account-close').click();
  toggle.click();el('server-add').click();
  assert.equal(drawer.inert,true);assert.equal(el('server-edit').open,true);
  assert.equal(el('server-form').elements.port.value,'22');
  assert.equal(el('server-form').elements.savePassword.checked,true);
  el('server-close').click();
  vv.height=410;vv.dispatchEvent(new w.Event('resize'));
  assert.equal(d.documentElement.style.getPropertyValue('--visible-height'),'410px');
  toggle.click();media.matches=false;onMediaChange();
  assert.equal(drawer.inert,false);assert.equal(drawer.getAttribute('role'),null);assert.equal(toggle.getAttribute('aria-expanded'),'false');
  console.log('PASS: mobile drawer, focus, keyboard viewport, session form and desktop breakpoint');
}
test().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>w.close());
