'use strict';
// Preserve socket/server.js's existing current-contact call policy, strengthened
// to exact current child+assignment epoch. No new subscription/paywall decision.
const {id}=require('../staged-child-chat/childChatCore.cjs');
function createCurrentRelationshipCallPolicy({core}={}){if(typeof core?.accessCurrentConversation!=='function')throw Error('CALL_RELATIONSHIP_CORE_REQUIRED');return async(conn,{claims,scope,recipientId})=>{const a=await core.accessCurrentConversation(conn,{claims,...scope});if(id(a.recipientId)!==id(recipientId))throw Object.assign(Error('CALL_RELATIONSHIP_CHANGED'),{code:'CALL_RELATIONSHIP_CHANGED'});return {allowed:true,policy:'existing-current-relationship',recipientId:id(a.recipientId)};};}
module.exports={createCurrentRelationshipCallPolicy};
