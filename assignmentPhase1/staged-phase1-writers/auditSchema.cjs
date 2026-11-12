'use strict';
// Read-only INFORMATION_SCHEMA subset inspection. Never executes DDL or grants
// readiness; genuine MySQL/DDL/constraint/race proof remains independently gated.
const TABLE='aa_phase1_assignment_audit';
const COLUMNS=Object.freeze({
 id:{type:'bigint unsigned',nullable:false,extra:'auto_increment'},
 operation_id:{type:'char(36)',nullable:false,ascii:true},
 child_id:{type:'int',nullable:false},parent_id:{type:'int',nullable:false},
 actor_user_id:{type:'int',nullable:true},actor_kind:{type:"enum('admin','parent','system')",nullable:false,ascii:true},
 previous_therapist_id:{type:'int',nullable:true},new_therapist_id:{type:'int',nullable:true},
 previous_epoch_id:{type:'char(36)',nullable:true,ascii:true},new_epoch_id:{type:'char(36)',nullable:false,ascii:true},
 source:{type:"enum('payment_activation','api_subscription','login_quick_profile','admin_legacy','subscription_cancellation')",nullable:false,ascii:true},
 event_kind:{type:"enum('assignment','bootstrap')",nullable:false,ascii:true},
 created_at:{type:'timestamp(6)',nullable:false,default:'current_timestamp(6)'}
});
const UUID="^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$";
const CHECKS=Object.freeze({
 ck_phase1_audit_ids:'((child_id > 0) AND (parent_id > 0) AND ((actor_user_id IS NULL) OR (actor_user_id > 0)) AND ((previous_therapist_id IS NULL) OR (previous_therapist_id > 0)) AND ((new_therapist_id IS NULL) OR (new_therapist_id > 0)))',
 ck_phase1_audit_operation:`REGEXP_LIKE(operation_id,'${UUID}','c')`,
 ck_phase1_audit_epochs:`(REGEXP_LIKE(new_epoch_id,'${UUID}','c') AND ((previous_epoch_id IS NULL) OR REGEXP_LIKE(previous_epoch_id,'${UUID}','c')) AND (NOT (previous_epoch_id <=> new_epoch_id)))`,
 ck_phase1_audit_actor:"(((actor_kind = 'system') AND (actor_user_id IS NULL) AND (source = 'payment_activation')) OR ((actor_kind = 'admin') AND (actor_user_id IS NOT NULL) AND (source = 'admin_legacy')) OR ((actor_kind = 'parent') AND (actor_user_id IS NOT NULL) AND (actor_user_id = parent_id) AND (source IN ('payment_activation','api_subscription','login_quick_profile','subscription_cancellation'))))",
 ck_phase1_audit_event:"(((event_kind = 'bootstrap') AND (source = 'login_quick_profile') AND (previous_epoch_id IS NULL) AND (previous_therapist_id IS NULL)) OR ((event_kind = 'assignment') AND (previous_epoch_id IS NOT NULL) AND (NOT (previous_therapist_id <=> new_therapist_id))))",
 ck_phase1_audit_target:"(((source = 'subscription_cancellation') AND (event_kind = 'assignment') AND (new_therapist_id IS NULL)) OR ((source = 'login_quick_profile') AND ((event_kind = 'bootstrap') OR (new_therapist_id IS NOT NULL))) OR ((source IN ('payment_activation','api_subscription','admin_legacy')) AND (event_kind = 'assignment') AND (new_therapist_id IS NOT NULL)))"
});
const INDEXES=Object.freeze({PRIMARY:{columns:['id'],unique:true},uq_phase1_audit_operation:{columns:['operation_id'],unique:true},ix_phase1_audit_child_time:{columns:['child_id','created_at']},ix_phase1_audit_parent_time:{columns:['parent_id','created_at']},ix_phase1_audit_previous_therapist:{columns:['previous_therapist_id']},ix_phase1_audit_new_therapist:{columns:['new_therapist_id']},ix_phase1_audit_previous_epoch:{columns:['previous_epoch_id']},ix_phase1_audit_new_epoch:{columns:['new_epoch_id']}});
const FOREIGN_KEYS=Object.freeze({fk_phase1_audit_previous_epoch:'previous_epoch_id',fk_phase1_audit_new_epoch:'new_epoch_id'});
// Conservative normalization only. Unknown engine rendering fails closed for
// review; removing grouping or accepting only constraint names would be unsafe.
const {checksEquivalent}=require('./sqlCheckComparison.cjs');
async function inspectPhase1AuditSchema(conn){
 const [tables]=await conn.query('SELECT ENGINE AS engine FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?',[TABLE]);
 const [columns]=await conn.query('SELECT COLUMN_NAME AS name,COLUMN_TYPE AS type,IS_NULLABLE AS nullable,CHARACTER_SET_NAME AS charset,COLLATION_NAME AS collation,COLUMN_DEFAULT AS defaultValue,EXTRA AS extra FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION',[TABLE]);
 const [indexes]=await conn.query('SELECT INDEX_NAME AS name,NON_UNIQUE AS nonUnique,SEQ_IN_INDEX AS position,COLUMN_NAME AS columnName,SUB_PART AS subPart FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY INDEX_NAME,SEQ_IN_INDEX',[TABLE]);
 const [checks]=await conn.query("SELECT t.CONSTRAINT_NAME AS name,t.ENFORCED AS enforced,c.CHECK_CLAUSE AS clause FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS t JOIN INFORMATION_SCHEMA.CHECK_CONSTRAINTS c ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME WHERE t.TABLE_SCHEMA=DATABASE() AND t.TABLE_NAME=? AND t.CONSTRAINT_TYPE='CHECK'",[TABLE]);
 const [foreignKeys]=await conn.query('SELECT k.CONSTRAINT_NAME AS name,k.COLUMN_NAME AS columnName,k.REFERENCED_TABLE_SCHEMA AS referencedSchema,k.REFERENCED_TABLE_NAME AS referencedTable,k.REFERENCED_COLUMN_NAME AS referencedColumn,r.DELETE_RULE AS deleteRule,r.UPDATE_RULE AS updateRule FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE k JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME WHERE k.TABLE_SCHEMA=DATABASE() AND k.TABLE_NAME=? AND k.REFERENCED_TABLE_NAME IS NOT NULL',[TABLE]);
 const [triggers]=await conn.query('SELECT TRIGGER_NAME AS name FROM INFORMATION_SCHEMA.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE=?',[TABLE]);
 const [[session]]=await conn.query('SELECT DATABASE() AS schemaName,@@SESSION.sql_mode AS sqlMode,@@SESSION.foreign_key_checks AS foreignKeyChecks');
 const exactColumns=columns.length===Object.keys(COLUMNS).length&&Object.entries(COLUMNS).every(([name,want])=>{const rows=columns.filter(r=>r.name===name),r=rows[0];return rows.length===1&&r.type===want.type&&r.nullable===(want.nullable?'YES':'NO')&&(!want.ascii||r.charset==='ascii'&&r.collation==='ascii_bin')&&(want.extra?r.extra===want.extra:!r.extra||r.extra==='DEFAULT_GENERATED')&&(want.default?String(r.defaultValue).toLowerCase()===want.default:r.defaultValue===null);});
 const exactIndexes=indexes.length===Object.values(INDEXES).reduce((n,x)=>n+x.columns.length,0)&&Object.entries(INDEXES).every(([name,want])=>{const rows=indexes.filter(r=>r.name===name);return rows.length===want.columns.length&&rows.every((r,i)=>Number(r.position)===i+1&&r.columnName===want.columns[i]&&Number(r.nonUnique)===(want.unique?0:1)&&r.subPart===null);});
 const enforcedChecks=checks.length===Object.keys(CHECKS).length&&Object.entries(CHECKS).every(([name,clause])=>{const rows=checks.filter(r=>r.name===name);return rows.length===1&&rows[0].enforced==='YES'&&checksEquivalent(rows[0].clause,clause);});
 const retainedEpochReferences=foreignKeys.length===2&&Object.entries(FOREIGN_KEYS).every(([name,columnName])=>{const rows=foreignKeys.filter(r=>r.name===name),r=rows[0];return rows.length===1&&r.columnName===columnName&&r.referencedSchema===session?.schemaName&&r.referencedTable==='aa_chat_assignment_epochs'&&r.referencedColumn==='id'&&r.deleteRule==='RESTRICT'&&r.updateRule==='RESTRICT';});
 const result={present:tables.length===1,innoDB:tables.length===1&&tables[0].engine==='InnoDB',exactColumns,exactIndexes,enforcedChecks,retainedEpochReferences,noTriggers:triggers.length===0,strictMode:/(^|,)(STRICT_TRANS_TABLES|STRICT_ALL_TABLES)(,|$)/.test(session?.sqlMode||''),foreignKeysEnabled:Number(session?.foreignKeyChecks)===1};
 return {...result,structuralSubsetPassed:Object.values(result).every(x=>x===true),completeSchemaVerified:false};
}
module.exports={TABLE,COLUMNS,CHECKS,INDEXES,FOREIGN_KEYS,inspectPhase1AuditSchema};
