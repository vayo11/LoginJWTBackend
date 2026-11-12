'use strict';
// Narrow parser for the complete audit CHECK expressions, not a SQL evaluator.
// Grouping is parsed with precedence; only identical expression trees compare.
// Metadata quote rendering is accepted only for ASCII _utf8mb4 literals observed
// in local MySQL INFORMATION_SCHEMA. Unknown syntax always fails closed.
function parseCheck(input){
 if(typeof input!=='string'||input.length>16000)throw Error('CHECK_SYNTAX');
 const tokens=[];let i=0;
 const fail=()=>{throw Error('CHECK_SYNTAX');};
 while(i<input.length){
  if(/\s/.test(input[i])){i++;continue;}
  let prefix=false;
  if(input.slice(i,i+8).toLowerCase()==='_utf8mb4'){
   prefix=true;i+=8;if(input[i]!=="'"&&input.slice(i,i+2)!=="\\'")fail();
  }
  if(input[i]==="'"||prefix&&input.slice(i,i+2)==="\\'"){
   const delimiter=input[i]==="'"?"'":"\\'";i+=delimiter.length;
   const start=i;while(i<input.length&&!input.startsWith(delimiter,i)){if(input[i]==='\\'||input[i]==="'"||input.charCodeAt(i)>127||input.charCodeAt(i)<32)fail();i++;}
   if(i===input.length)fail();tokens.push(['string',input.slice(start,i)]);i+=delimiter.length;continue;
  }
  if(prefix)fail();
  if(input[i]==='`'){
   const end=input.indexOf('`',i+1);if(end<0)fail();const name=input.slice(i+1,end);if(!/^[a-z_][a-z0-9_]*$/i.test(name))fail();tokens.push(['quoted-id',name.toLowerCase()]);i=end+1;continue;
  }
  const word=/^[a-z_][a-z0-9_]*/i.exec(input.slice(i));
  if(word){const value=word[0].toLowerCase();if(value==='true'||value==='false')fail();tokens.push([['and','or','not','is','in','null'].includes(value)?'keyword':'id',value]);i+=word[0].length;continue;}
  const number=/^(?:0|[1-9][0-9]*)/.exec(input.slice(i));
  if(number){tokens.push(['number',number[0]]);i+=number[0].length;continue;}
  if(input.startsWith('<=>',i)){tokens.push(['operator','<=>']);i+=3;continue;}
  if('()>,='.includes(input[i])){const value=input[i++];tokens.push(['(),'.includes(value)?'punctuation':'operator',value]);continue;}
  fail();
 }
 let pos=0,depth=0;
 const at=(type,value)=>tokens[pos]?.[0]===type&&tokens[pos]?.[1]===value;
 function take(type,value){if(!at(type,value))fail();pos++;}
 function primary(){
  if(++depth>100)fail();let result;
  if(at('punctuation','(')){take('punctuation','(');result=or();take('punctuation',')');}
  else {const token=tokens[pos++];if(!token)fail();
   if(token[0]==='string'||token[0]==='number')result=token;
   else if(token[0]==='id'||token[0]==='quoted-id'){
    if(token[0]==='id'&&token[1]==='regexp_like'&&at('punctuation','(')){take('punctuation','(');const args=[or()];while(at('punctuation',',')){take('punctuation',',');args.push(or());}take('punctuation',')');if(args.length!==3)fail();result=['call','regexp_like',...args];}
    else if(at('punctuation','('))fail();
    else result=['id',token[1]];
   }else if(token[0]==='keyword'&&token[1]==='null')result=['null'];
   else fail();
  }depth--;return result;
 }
 function comparison(){let left=primary();
  if(at('keyword','is')){take('keyword','is');let neg=false;if(at('keyword','not')){take('keyword','not');neg=true;}take('keyword','null');return [neg?'is-not-null':'is-null',left];}
  if(at('keyword','in')){take('keyword','in');take('punctuation','(');const values=[primary()];while(at('punctuation',',')){take('punctuation',',');values.push(primary());}take('punctuation',')');return ['in',left,...values];}
  if(['=','>','<=>'].some(value=>at('operator',value))){const op=tokens[pos++][1];return [op,left,primary()];}
  return left;
 }
 function not(){if(at('keyword','not')){take('keyword','not');return ['not',not()];}return comparison();}
 function and(){let tree=not();while(at('keyword','and')){take('keyword','and');tree=['and',tree,not()];}return tree;}
 function or(){let tree=and();while(at('keyword','or')){take('keyword','or');tree=['or',tree,and()];}return tree;}
 const tree=or();if(pos!==tokens.length||!tokens.length)fail();return tree;
}
function checksEquivalent(actual,expected){try{return JSON.stringify(parseCheck(actual))===JSON.stringify(parseCheck(expected));}catch{return false;}}
module.exports={parseCheck,checksEquivalent};
