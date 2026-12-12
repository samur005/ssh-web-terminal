'use strict';

const TIMEOUT = 8000, LIMIT = 80 * 1024, INTERVAL = 3000;
const COMMAND = [
  'export LC_ALL=C',
  '[ -r /proc/stat ] && [ -r /proc/meminfo ] && [ -r /proc/uptime ] || exit 44',
  "printf '::ABS_CPU::\\n'; head -n 1 /proc/stat || exit 44",
  "printf '::ABS_MEM::\\n'; cat /proc/meminfo || exit 44",
  "printf '::ABS_UP::\\n'; cat /proc/uptime || exit 44",
  "printf '::ABS_LOAD::\\n'; cat /proc/loadavg 2>/dev/null || true",
  "printf '::ABS_NET::\\n'; cat /proc/net/dev 2>/dev/null || true",
  "printf '::ABS_DISK::\\n'; df -kP -l 2>/dev/null || printf '::ABS_DISK_UNAVAILABLE::\\n'",
  "printf '::ABS_END::\\n'"
].join('\n');

class MonitorError extends Error {
  constructor(message,status=502){super(message);this.status=status;}
}
const integer = s => /^\d+$/.test(s||'') ? BigInt(s) : null;
const safe = x => x >= 0n && x <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(x) : null;
const rounded = x => Math.round(x*10)/10;
function parse(raw){
  const sections=new Map();let active=null,ended=false;
  for(const line of raw.split(/\r?\n/)){
    const marker=/^::ABS_(CPU|MEM|UP|LOAD|NET|DISK|END)::$/.exec(line);
    if(marker){
      active=marker[1];
      if(active==='END'){ended=true;break;}
      if(sections.has(active))throw new MonitorError('Сервер вернул неполные показатели.');
      sections.set(active,[]);
    }else if(active)sections.get(active).push(line);
  }
  if(!ended)throw new MonitorError('Не удалось получить показатели Linux.');
  const fields=(sections.get('CPU')?.[0]||'').trim().split(/\s+/);
  if(fields.shift()!=='cpu')throw new MonitorError('Не удалось прочитать счётчики CPU.');
  const ticks=fields.slice(0,8).map(integer);
  if(ticks.length<4||ticks.includes(null))throw new MonitorError('Некорректные счётчики CPU.');
  const idle=ticks[3]+(ticks[4]||0n), total=ticks.reduce((a,b)=>a+b,0n);
  const memory=new Map();
  for(const line of sections.get('MEM')||[]){
    const m=/^([A-Za-z_()]+):\s+(\d+)\s+kB$/.exec(line.trim());
    if(m)memory.set(m[1],safe(BigInt(m[2])*1024n));
  }
  const upText=(sections.get('UP')?.[0]||'').trim().split(/\s+/)[0];
  const uptime=/^\d+(?:\.\d+)?$/.test(upText)?Number(upText):NaN;
  if(!Number.isFinite(uptime)||!memory.get('MemTotal'))throw new MonitorError('Сервер вернул неполные показатели памяти или времени работы.');
  const load=(sections.get('LOAD')?.[0]||'').trim().split(/\s+/).slice(0,3).map(Number);
  const available=memory.get('MemAvailable') ?? (memory.get('MemFree')||0)+(memory.get('Buffers')||0)+(memory.get('Cached')||0);
  const ram=memory.get('MemTotal'), swap=memory.get('SwapTotal')||0;
  const interfaces=new Map();
  for(const line of sections.get('NET')||[]){
    const m=/^\s*([^:\s]+):\s*(.+)$/.exec(line);
    if(!m||m[1]==='lo'||interfaces.size>=64)continue;
    const cols=m[2].trim().split(/\s+/);
    const rx=integer(cols[0]),tx=integer(cols[8]);
    if(rx!==null&&tx!==null)interfaces.set(m[1].slice(0,64),{rx,tx});
  }
  const disks=[];const diskLines=sections.get('DISK');
  for(const line of diskLines||[]){
    const m=/^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/.exec(line.trim());
    if(!m||['tmpfs','devtmpfs','udev'].includes(m[1])||disks.length>=40)continue;
    const [total,used,available]=m.slice(2,5).map(x=>safe(BigInt(x)*1024n));
    if([total,used,available].includes(null))continue;
    const percent=Number(m[5]);if(!Number.isFinite(percent))continue;
    disks.push({device:m[1].slice(0,256),mount:m[6].slice(0,512),total,used,available,percent});
  }
  return {cpu:{total,idle},uptime,load:load.length===3&&load.every(Number.isFinite)?load:null,
    memory:{total:ram,used:Math.max(0,ram-Math.min(ram,available)),swapTotal:swap,swapUsed:Math.max(0,swap-(memory.get('SwapFree')||0))},
    interfaces,disks:diskLines?.includes('::ABS_DISK_UNAVAILABLE::')?null:disks};
}
function summarize(now,before){
  const elapsed=before?now.uptime-before.uptime:0;
  let cpuPercent=null;
  if(before&&elapsed>0){
    const t=now.cpu.total-before.cpu.total, i=now.cpu.idle-before.cpu.idle;
    if(t>0n&&i>=0n&&i<=t)cpuPercent=rounded(Number((t-i)*1000n/t)/10);
  }
  return {cpuPercent,uptimeSeconds:now.uptime,load:now.load,memory:now.memory,disks:now.disks,
    interfaces:[...now.interfaces].map(([name,c])=>{
      const prev=before?.interfaces.get(name);
      const rate=(v,p)=>elapsed>0&&prev&&v>=p?Math.round(Number(v-p)/elapsed):null;
      return {name,rxBytesPerSecond:rate(c.rx,prev?.rx),txBytesPerSecond:rate(c.tx,prev?.tx)};
    })};
}
function collect(ssh){
  return new Promise((resolve,reject)=>{
    let ch=null, size=0,done=false;const chunks=[];
    const timer=setTimeout(()=>finish(new MonitorError('Сервер не ответил вовремя.')),TIMEOUT);
    function finish(err,value){
      if(done)return;done=true;clearTimeout(timer);
      if(err){try{ch?.close();}catch{}reject(err);}else resolve(value);
    }
    try{ssh.exec(COMMAND,(err,c)=>{
      if(done){try{c?.close();}catch{}return;}
      if(err)return finish(new MonitorError('SSH-сервер не разрешил чтение показателей.'));
      ch=c;ch.on('error',()=>finish(new MonitorError('SSH-канал мониторинга закрыт.')));
      ch.on('data',data=>{
        size+=data.length;if(size>LIMIT)return finish(new MonitorError('Ответ сервера превышает лимит.'));
        if(!done)chunks.push(data);
      });
      ch.stderr.on('data',data=>{size+=data.length;if(size>LIMIT)finish(new MonitorError('Ответ сервера превышает лимит.'));});
      ch.on('close',code=>{
        if(code===44)return finish(new MonitorError('Мониторинг доступен для Linux с /proc.',422));
        if(typeof code==='number'&&code!==0)return finish(new MonitorError('Не удалось прочитать показатели Linux.'));
        if(!done)try{finish(null,parse(Buffer.concat(chunks).toString('utf8')));}catch(e){finish(e);}
      });
    });}catch{finish(new MonitorError('Не удалось открыть SSH-канал.'));}
  });
}
module.exports={COMMAND,INTERVAL,MonitorError,collect,parse,summarize};
