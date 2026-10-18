"use strict";
const {limaDate,parseDate}=require('../utils/age');
// DATE columns are calendar days, never driver Date objects or UTC CURDATE().
function subscriptionValidity({state,start,end},asOf=limaDate()) {
 const known=parseDate(start)&&parseDate(end)&&parseDate(asOf)&&start<=end;
 const active=!!known&&['activa','trial'].includes(state)&&start<=asOf&&asOf<=end;
 let expiresAt=null,remainingDays=null;
 if(known){
  const last=new Date(end+'T00:00:00Z');last.setUTCDate(last.getUTCDate()+1);
  const next=last.toISOString().slice(0,10);
  if(parseDate(next))expiresAt=next+'T00:00:00-05:00';
  remainingDays=Math.max(0,Math.round((Date.parse(end+'T00:00:00Z')-Date.parse(asOf+'T00:00:00Z'))/86400000)+1);
 }
 return {active,known:!!known,startDate:known?start:null,endDate:known?end:null,asOf,timeZone:'America/Lima',expiresAt,remainingDays};
}
function requestDay(req,now=new Date()){
 if(!Object.hasOwn(req,'_subscriptionDay'))Object.defineProperty(req,'_subscriptionDay',{value:limaDate(now),enumerable:false});
 return req._subscriptionDay;
}
module.exports={subscriptionValidity,requestDay};
