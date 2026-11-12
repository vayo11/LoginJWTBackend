'use strict';
// Called by transformed startup, not import. Reads an explicitly selected local
// evidence document; no credentials in that document, no create/set ACL calls.
const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const {verifyInstalledFiles,requireActivationEvidence}=require('./preflight.cjs');
function readConfiguration(argv){const indexes=argv.flatMap((v,i)=>v==='--phase1-config'?[i]:[]);if(indexes.length!==1)throw Error('EXPLICIT_PHASE1_CONFIG_REQUIRED');const file=argv[indexes[0]+1];if(!file||!path.isAbsolute(file))throw Error('ABSOLUTE_PHASE1_CONFIG_REQUIRED');const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink())throw Error('REGULAR_PHASE1_CONFIG_REQUIRED');return JSON.parse(fs.readFileSync(file,'utf8'));}
function configureHost({appRoot,appKind,argv=process.argv,env=process.env,config=readConfiguration(argv),load=createRequire(path.join(appRoot,'package.json')),runtime=require('./runtimeEntry.cjs')}={}){
 if(!['api1','login','api2','socket'].includes(appKind)||config.version!==1||!/^[0-9a-f]{64}$/.test(config.releaseDigest))throw Error('REVIEWED_PHASE1_CONFIG_REQUIRED');
 requireActivationEvidence(config.evidence);verifyInstalledFiles(appRoot,config.apps?.[appKind]?.files);
 const readiness=async()=>({...config.evidence}),options={readiness,releaseDigest:config.releaseDigest};
 if(appKind==='api1'){
  const name=config.existingPrivateContainerName;
  if(typeof name!=='string'||!/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(name)||name.includes('--'))throw Error('EXISTING_PRIVATE_CONTAINER_SELECTION_REQUIRED');
  if(typeof env.AZURE_STORAGE_CONNECTION_STRING!=='string'||!env.AZURE_STORAGE_CONNECTION_STRING)throw Error('EXISTING_AZURE_CONFIGURATION_REQUIRED');
  const {BlobServiceClient,BlobClient}=load('@azure/storage-blob'),service=BlobServiceClient.fromConnectionString(env.AZURE_STORAGE_CONNECTION_STRING);options.privateContainer=service.getContainerClient(name);
  options.legacyPublicContainer=service.getContainerClient('autismodocumentos');options.createAnonymousLegacyBlobClient=url=>new BlobClient(url);
  options.multer=load('multer'); // exact existing host multipart service
 }
 if(appKind!=='socket')runtime.configure(options);
 return {releaseDigest:config.releaseDigest,readiness,existingPrivateContainerSelected:appKind==='api1',networkCalls:0};
}
module.exports={readConfiguration,configureHost};
