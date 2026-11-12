'use strict';
const {createHash}=require('node:crypto');
const MAX_BYTES=10*1024*1024;
const POLICY=Object.freeze({maxBytes:MAX_BYTES,accept:'image/*,.pdf,.doc,.docx',preview:false,audio:false,scanningRequired:false});
const DOWNLOAD_EXTENSIONS=Object.freeze(['png','jpg','jpeg','gif','webp','bmp','tif','tiff','ico','pdf','doc','docx','bin']);
const fail=code=>{throw Object.assign(new Error(code),{code,status:400});};
function validateFile(file){
 if(!file||!Buffer.isBuffer(file.buffer)||!file.buffer.length||file.buffer.length>MAX_BYTES||file.size!==file.buffer.length)fail('ATTACHMENT_SIZE_INVALID');
 const name=file.originalname;
 if(typeof name!=='string'||name.length<1||name.length>120||! /^[\p{L}\p{N}][\p{L}\p{N} _().-]*\.[a-z0-9]{1,10}$/iu.test(name)||name.includes('..'))fail('ATTACHMENT_FILENAME_INVALID');
 const ext=name.split('.').at(-1).toLowerCase(),b=file.buffer,mime=file.mimetype;
 if(typeof mime!=='string'||mime.length>100||! /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime))fail('ATTACHMENT_TYPE_INVALID');
 let downloadExtension='bin',valid=false;
 const starts=bytes=>b.length>=bytes.length&&b.subarray(0,bytes.length).equals(Buffer.from(bytes));
 if(ext==='pdf'){if(mime!=='application/pdf'&&mime!=='application/octet-stream')fail('ATTACHMENT_TYPE_INVALID');valid=b.length>=8&&b.subarray(0,5).toString()==='%PDF-';downloadExtension='pdf';}
 else if(ext==='doc'){if(!['application/msword','application/octet-stream'].includes(mime))fail('ATTACHMENT_TYPE_INVALID');valid=starts([208,207,17,224,161,177,26,225]);downloadExtension='doc';}
 else if(ext==='docx'){if(!['application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/octet-stream','application/zip'].includes(mime))fail('ATTACHMENT_TYPE_INVALID');valid=starts([80,75,3,4]);downloadExtension='docx';}
 else if(mime.startsWith('image/')){
  const known={png:['image/png',()=>b.length>=24&&starts([137,80,78,71,13,10,26,10])],jpg:['image/jpeg',()=>starts([255,216,255])],jpeg:['image/jpeg',()=>starts([255,216,255])],gif:['image/gif',()=>b.length>=13&&['GIF87a','GIF89a'].includes(b.subarray(0,6).toString())],webp:['image/webp',()=>b.length>=12&&b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP'],bmp:['image/bmp',()=>b.length>=14&&b.subarray(0,2).toString()==='BM'],tif:['image/tiff',()=>starts([73,73,42,0])||starts([77,77,0,42])],tiff:['image/tiff',()=>starts([73,73,42,0])||starts([77,77,0,42])],ico:['image/x-icon',()=>starts([0,0,1,0])]};
  if(known[ext]){if(mime!==known[ext][0]&&!(ext==='ico'&&mime==='image/vnd.microsoft.icon'))fail('ATTACHMENT_TYPE_INVALID');valid=known[ext][1]();downloadExtension=ext;}
  else {valid=true;downloadExtension='bin';} // SVG and unknown images stay opaque, never decoded/rendered.
 }else fail('ATTACHMENT_TYPE_INVALID');
 if(!valid)fail('ATTACHMENT_CONTENT_INVALID');
 return {filename:name,mime,bytes:b.length,sha256:createHash('sha256').update(b).digest('hex'),downloadExtension};
}
// Signatures are format hints, NOT structural validation or malware detection.
module.exports={MAX_BYTES,POLICY,DOWNLOAD_EXTENSIONS,validateFile};
