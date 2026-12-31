'use strict';
// Provider function calls are draft suggestions only. These names have no arbitrary
// network, shell, or business-write executor; a teacher must review in the UI.
const definitions=[
 {type:'function',function:{name:'classlens_draft_todo',description:'Prepare a teaching task draft for the teacher to review. Never executes or sends anything. Do not include student names, class IDs, or personal details. The teacher will select the permitted class and subject locally.',parameters:{type:'object',additionalProperties:false,required:['title'],properties:{title:{type:'string',description:'A short task title'},description:{type:'string',description:'Task details without identifiable student data'},dueDate:{type:'string',description:'Optional ISO date YYYY-MM-DD only if clear'},priority:{type:'string',enum:['HIGH','MEDIUM','LOW']}}}}},
 {type:'function',function:{name:'classlens_draft_teaching_plan',description:'Prepare a teaching-plan proposal for teacher review. It does not create a record. Never supply identifiers or student data. The teacher selects the class and subject locally.',parameters:{type:'object',additionalProperties:false,required:['unitTitle'],properties:{unitTitle:{type:'string'},objectives:{type:'string'},plannedHours:{type:'integer',minimum:1,maximum:120},keyPoints:{type:'string'},homeworkPlan:{type:'string'}}}}}
];
function invalid(message){const e=new Error(message);e.code='INVALID_TOOL_PROPOSAL';throw e;}
function str(v,max,label,required=false){
 if(v===undefined&&!required)return '';
 if(typeof v!=='string'||v.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v))invalid('模型的'+label+'草稿格式无效。');
 const out=v.trim();if(required&&!out)invalid('模型未提供必要的'+label+'草稿。');return out;
}
function isoDate(v){if(!v)return '';if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||Number.isNaN(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)invalid('模型提出了无效截止日期，请重新生成。');return v;}
function proposalFromCalls(calls,allowed){
 if(!Array.isArray(calls)||calls.length!==1||!allowed)invalid(allowed?'暂只允许每次提出一个受控工作台操作建议。':'模型返回了未获请求的操作建议，未执行。');
 const f=calls[0]?.function;
 if(calls[0]?.type&&calls[0].type!=='function'||!f||typeof f.name!=='string'||typeof f.arguments!=='string'||f.arguments.length>8000)invalid('模型操作建议格式无效，未执行。');
 let data;try{data=JSON.parse(f.arguments)}catch{invalid('模型操作建议参数不是有效 JSON，未执行。');}
 if(!data||typeof data!=='object'||Array.isArray(data))invalid('模型操作建议参数无效，未执行。');
 if(f.name==='classlens_draft_todo'){
  if(Object.keys(data).some(k=>!['title','description','dueDate','priority'].includes(k)))invalid('模型待办建议包含不受支持的字段，未执行。');
  const priority=data.priority??'MEDIUM';if(!['HIGH','MEDIUM','LOW'].includes(priority))invalid('模型提出的待办优先级无效。');
  return {kind:'todo',title:str(data.title,160,'待办标题',true),description:str(data.description,2000,'待办说明'),dueDate:isoDate(str(data.dueDate,10,'截止日期')),priority};
 }
 if(f.name==='classlens_draft_teaching_plan'){
  if(Object.keys(data).some(k=>!['unitTitle','objectives','plannedHours','keyPoints','homeworkPlan'].includes(k)))invalid('模型教学计划建议包含不受支持的字段，未执行。');
  const plannedHours=data.plannedHours??2;if(!Number.isInteger(plannedHours)||plannedHours<1||plannedHours>120)invalid('模型提出的计划课时无效。');
  return {kind:'plan',unitTitle:str(data.unitTitle,200,'单元或课题',true),objectives:str(data.objectives,4000,'教学目标'),plannedHours,keyPoints:str(data.keyPoints,3000,'教学重点'),homeworkPlan:str(data.homeworkPlan,3000,'作业安排')};
 }
 invalid('模型提出了未知操作，已拒绝；没有执行任何命令。');
}
function accumulateToolCalls(state,parts,allowed){
 if(Array.isArray(parts)&&parts.length===0)return;
 if(!allowed||!Array.isArray(parts)||parts.length>1)invalid('模型返回了不受支持的操作建议，未执行。');
 for(const part of parts){
  if(!part||typeof part!=='object'||part.index!==0&&part.index!==undefined||part.type&&part.type!=='function'||!part.function&&part.index!==0)invalid('模型返回了多个或无效工具操作，未执行。');
  state.present=true;
  if(part.function?.name!==undefined){if(typeof part.function.name!=='string')invalid('模型工具名称无效。');state.name+=part.function.name;}
  if(part.function?.arguments!==undefined){if(typeof part.function.arguments!=='string')invalid('模型工具参数无效。');state.args+=part.function.arguments;}
  if(state.name.length>120||state.args.length>8000)invalid('模型操作建议过大，未执行。');
 }
}
function historyText(proposal){if(!proposal)return '';return '\n[先前模型提出了本地待确认草稿，未自动执行：'+JSON.stringify(proposal)+']';}
module.exports={definitions,proposalFromCalls,accumulateToolCalls,historyText};
