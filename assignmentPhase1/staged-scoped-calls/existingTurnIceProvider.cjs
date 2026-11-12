'use strict';
const {createHmac}=require('node:crypto');const {id}=require('../staged-child-chat/childChatCore.cjs');
// Same Google STUN + coturn REST shared-secret credential construction as local
// original socket/server.js:250. Existing config injected, never read/logged here.
function createExistingTurnIceProvider({turnUrls=[],turnSharedSecret,now=Date.now}={}){if(!Array.isArray(turnUrls)||turnUrls.length>16||turnUrls.some(x=>typeof x!=='string'||!/^turns?:[^\s@/#]{1,250}(?:\?transport=(?:tcp|udp))?$/.test(x)))throw Error('TURN_CONFIGURATION_INVALID');if(turnUrls.length&&(typeof turnSharedSecret!=='string'||!turnSharedSecret))throw Error('EXISTING_TURN_SECRET_REQUIRED');return async({claims})=>{const iceServers=[{urls:'stun:stun.l.google.com:19302'}];if(turnUrls.length){const username=`${Math.floor(now()/1000)+3600}:${id(claims?.id)}`;iceServers.push({urls:[...turnUrls],username,credential:createHmac('sha1',turnSharedSecret).update(username).digest('base64')});}return iceServers;};}
module.exports={createExistingTurnIceProvider};
