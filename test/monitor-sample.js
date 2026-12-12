'use strict';

function sample({cpu='100 1 50 850 10 5 3 2 20 0',uptime='100.00',rx='10000',tx='20000'}={}){
  return [
    '::ABS_CPU::','cpu '+cpu,
    '::ABS_MEM::','MemTotal: 1048576 kB','MemAvailable: 524288 kB','SwapTotal: 65536 kB','SwapFree: 32768 kB',
    '::ABS_UP::',uptime+' 300.00',
    '::ABS_LOAD::','0.15 0.38 1.01 1/100 0',
    '::ABS_NET::','  lo: 99 0 0 0 0 0 0 0 99 0 0 0 0 0 0 0','  eth0: '+rx+' 0 0 0 0 0 0 0 '+tx+' 0 0 0 0 0 0 0',
    '::ABS_DISK::','Filesystem 1024-blocks Used Available Capacity Mounted on','/dev/sda1 100000 40000 60000 40% /my disk','tmpfs 1024 0 1024 0% /dev/shm',
    '::ABS_END::',''
  ].join('\n');
}
module.exports=sample;
