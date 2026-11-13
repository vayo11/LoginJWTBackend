'use strict';
// Diagnostic local-only auth server. NOT the Phase1 application or a production entrypoint.
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const {randomBytes} = require('node:crypto');
const ISSUER = 'autismo-amigo-local-only';
const AUDIENCE = 'local-login-diagnostic';
function createApp({pool, secret = randomBytes(32).toString('hex')} = {}) {
  if (!pool || typeof pool.execute !== 'function') throw Error('LOCAL_READ_POOL_REQUIRED');
  const app = express();
  const attempts = new Map();
  app.disable('x-powered-by');
  app.use((req,res,next) => {
    const host = req.headers.host || '';
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return res.status(403).json({success:false,error:'LOCAL_HOST_REQUIRED'});
    const origin=req.headers.origin;
    if (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return res.status(403).json({success:false,error:'LOCAL_ORIGIN_REQUIRED'});
    res.set('Cache-Control','no-store');
    if(origin){res.set('Access-Control-Allow-Origin',origin);res.vary('Origin');res.set('Access-Control-Allow-Headers','Content-Type, Authorization');res.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');}
    if(req.method==='OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({limit:'8kb'}));
  const limited={mode:'local-only',phase1Ready:false,remoteApisCompatible:false};
  app.get('/health',(_req,res)=>res.json({ok:true,service:'login-local-diagnostic',...limited}));
  const invalid=res=>res.status(401).json({success:false,message:'Credenciales invalidas o cuenta no activa/verificada.'});
  const publicUser=u=>({id:u.id,name:u.name,email:u.email,role:u.user_type,user_type:u.user_type,status:u.status,is_verified:u.is_verified});
  const fields='id, name, email, password, user_type, status, is_verified';
  app.post('/api/auth/login',async(req,res)=>{
    const key=req.socket.remoteAddress;
    const now=Date.now();let a=attempts.get(key);
    if(!a||now-a.start>=60000){a={start:now,count:0};attempts.set(key,a);}
    if(++a.count>10) return res.status(429).json({success:false,error:'LOCAL_LOGIN_RATE_LIMIT'});
    const email=typeof req.body?.email==='string'?req.body.email.trim().toLowerCase():'';
    const password=req.body?.password;
    if(!email||email.length>254||typeof password!=='string'||!password||password.length>1024) return invalid(res);
    try {
      const [rows]=await pool.execute(`SELECT ${fields} FROM users WHERE LOWER(email) = ? LIMIT 2`,[email]);
      const u=rows.length===1?rows[0]:null;
      if(!u||typeof u.password!=='string'||!await bcrypt.compare(password,u.password)||u.status!=='active'||Number(u.is_verified)!==1) return invalid(res);
      const token=jwt.sign({id:u.id,scope:'local:self:read'},secret,{algorithm:'HS256',expiresIn:'15m',issuer:ISSUER,audience:AUDIENCE});
      return res.json({success:true,message:'Sesión de diagnóstico local. No habilita el resto del sistema.',token,user:publicUser(u),...limited});
    }catch{return res.status(503).json({success:false,error:'LOCAL_DATABASE_UNAVAILABLE'});}
  });
  app.get('/api/auth/me',async(req,res)=>{
    let claims;
    try{const token=req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];claims=jwt.verify(token,secret,{algorithms:['HS256'],issuer:ISSUER,audience:AUDIENCE});if(claims.scope!=='local:self:read'||!/^\d+$/.test(String(claims.id)))throw Error();}catch{return invalid(res);}
    try {
      const [rows]=await pool.execute(`SELECT ${fields} FROM users WHERE id = ? LIMIT 2`,[claims.id]);
      if(rows.length!==1||rows[0].status!=='active'||Number(rows[0].is_verified)!==1)return invalid(res);
      return res.json({success:true,user:publicUser(rows[0]),...limited});
    }catch{return res.status(503).json({success:false,error:'LOCAL_DATABASE_UNAVAILABLE'});}
  });
  app.use((_req,res)=>res.status(503).json({success:false,error:'LOCAL_MODE_LIMITED',message:'Solo /health, POST /api/auth/login y GET /api/auth/me. Registro, perfiles, asignaciones, chat y pagos deshabilitados.',...limited}));
  app.use((_err,_req,res,_next)=>res.status(400).json({success:false,error:'INVALID_LOCAL_REQUEST'}));
  return app;
}
async function main(){
  const fs=require('node:fs'),path=require('node:path');
  const argv=process.argv.slice(2);
  if(process.env.NODE_ENV!=='development'||!argv.includes('--local-only'))throw Error('REQUIRES_NODE_ENV_DEVELOPMENT_AND_LOCAL_ONLY');
  const indexes=argv.flatMap((v,i)=>v==='--local-env'?[i]:[]);
  const file=indexes.length===1?argv[indexes[0]+1]:null;
  if(!file||!path.isAbsolute(file)||!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink())throw Error('EXPLICIT_REGULAR_ABSOLUTE_ENV_FILE_REQUIRED');
  const env=require('dotenv').parse(fs.readFileSync(file));
  const local=['127.0.0.1','localhost'].includes(env.DB_HOST);
  if(!local && !(env.DB_HOST==='devautismoamigo11.mysql.database.azure.com'&&env.DB_NAME==='autismoamigodev'))throw Error('ISOLATED_DEV_DATABASE_REQUIRED');
  if(!env.DB_NAME||!env.DB_USER||!env.DB_PASSWORD)throw Error('DEV_DATABASE_SETTINGS_REQUIRED');
  const port=Number(env.LOCAL_PORT||5050);if(!Number.isInteger(port)||port<1024||port>65535)throw Error('INVALID_LOCAL_PORT');
  const pool=require('mysql2/promise').createPool({host:env.DB_HOST,user:env.DB_USER,password:env.DB_PASSWORD,database:env.DB_NAME,port:3306,connectionLimit:2,connectTimeout:10000,...(!local?{ssl:{rejectUnauthorized:true,verifyIdentity:true,minVersion:'TLSv1.2'}}:{})});
  try{await pool.execute('SELECT 1');const server=createApp({pool}).listen(port,'127.0.0.1',()=>console.log(`LOCAL ONLY http://127.0.0.1:${port} | login/me únicamente; NO Phase1, NO chat/pagos; tokens no válidos en APIs remotas.`));server.on('error',async()=>{console.error('LOCAL_LISTENER_FAILED');await pool.end();process.exitCode=1;});for(const s of ['SIGTERM','SIGINT'])process.once(s,()=>server.close(()=>pool.end()));}
  catch(e){await pool.end();throw e;}
}
if(require.main===module)main().catch(()=>{console.error('LOCAL_START_FAILED: revisar NODE_ENV, --local-only, --local-env absoluto y conexión a DB Dev. No se cargó .env ni configuración productiva.');process.exitCode=1;});
module.exports={createApp};
