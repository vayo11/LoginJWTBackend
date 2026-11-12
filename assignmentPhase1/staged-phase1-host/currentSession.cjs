'use strict';
// Uses the exact host services/sessionVersion.js, not a second JWT policy.
// Signature verification stays in source middleware/auth.middleware.authenticate.
// Session reads use the protected operation's transaction, never the pool.
function createCurrentSessionAdapter({sessionVersion}={}){
 if(typeof sessionVersion?.readCurrent!=='function'||typeof sessionVersion?.accessClaims!=='function')throw Error('CURRENT_SESSION_SOURCE_REQUIRED');
 return async(conn,claims,{lock=true}={})=>{
  if(!conn||typeof conn.execute!=='function'||typeof lock!=='boolean')throw Error('CURRENT_SESSION_TRANSACTION_REQUIRED');
  sessionVersion.accessClaims(claims);
  return sessionVersion.readCurrent(conn,claims,{lock});
 };
}
module.exports={createCurrentSessionAdapter};
