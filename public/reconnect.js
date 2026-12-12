'use strict';
const ABSReconnect=(()=>{
  const delays=[1000,2000,4000,8000];
  return Object.freeze({
    next({allowed,hadReady,attempts,code,serverEnd}) {
      if(!allowed||!hadReady||attempts>=delays.length)return null;
      if(serverEnd ? serverEnd.retry!==true : code!==1006)return null;
      return delays[attempts];
    },
    max:delays.length
  });
})();
if(typeof module!=='undefined')module.exports=ABSReconnect;
