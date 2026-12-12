'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const {parse,summarize}=require('../monitor');
const sample=require('./monitor-sample');

const previous=parse(sample()), current=parse(sample({
  uptime:'104.00',cpu:'130 1 60 900 20 5 3 2 99 0',rx:'14000',tx:'22000'
}));
const first=summarize(previous), next=summarize(current,previous);
assert.equal(first.cpuPercent,null);
assert.equal(first.interfaces[0].rxBytesPerSecond,null);
assert.equal(next.cpuPercent,40); // 40 busy ticks of 100; guest ticks are not added a second time.
assert.equal(next.memory.used,512*1024*1024);
assert.equal(next.disks[0].mount,'/my disk');
assert.equal(next.disks.length,1);
assert.deepEqual(next.interfaces,[{name:'eth0',rxBytesPerSecond:1000,txBytesPerSecond:500}]);
assert.equal(summarize(parse(sample({uptime:'104.00',rx:'1',tx:'0'})),previous).interfaces[0].rxBytesPerSecond,null);
assert.equal(summarize(parse(sample({uptime:'1.00'})),previous).cpuPercent,null);
assert.throws(()=>parse(sample().replace('::ABS_END::','')),/показатели/);
assert.equal(summarize(parse(sample().replace('/dev/sda1 100000 40000 60000 40% /my disk','::ABS_DISK_UNAVAILABLE::'))).disks,null);
async function testDom(){
  const dom=new JSDOM(fs.readFileSync('public/index.html','utf8'),{url:'https://ssh.example.test',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,d=w.document, dialog=d.getElementById('monitor-dialog');
  try{
    dialog.showModal=()=>dialog.setAttribute('open','');
    dialog.close=()=>{dialog.removeAttribute('open');dialog.dispatchEvent(new w.Event('close'));};
    let fetches=0;
    w.fetch=async(url,opt)=>{
      assert.equal(url,'/monitor');assert.equal(opt.headers['X-ABS-Monitor-Session'],'fixture');fetches++;
      return {ok:true,json:async()=>next};
    };
    w.eval(fs.readFileSync('public/monitor.js','utf8')+';window.openMonitor=openMonitor;window.notifyMonitorClosed=notifyMonitorClosed;');
    w.openMonitor('fixture','<fixture>');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(d.getElementById('monitor-server').textContent,'<fixture>');
    assert.match(d.getElementById('monitor-summary').textContent,/40\s*%/);
    assert.match(d.getElementById('monitor-network').textContent,/eth0/);
    assert.equal(fetches,1);
    w.notifyMonitorClosed('fixture');
    assert.match(d.getElementById('monitor-status').textContent,/закрыта/);
    dialog.close();
    assert.equal(dialog.open,false);
  }finally{w.close();}
}
testDom().then(()=>console.log('PASS: Linux monitor counters, safe display and stopping on SSH close')).catch(e=>{console.error(e);process.exitCode=1;});
