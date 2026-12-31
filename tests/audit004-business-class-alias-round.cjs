'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{createBusiness}=require('../server/business.cjs');
const dataPath=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'classlens-functional-alias-')),'fixture.sqlite3');let db=new DatabaseSync(dataPath),b=createBusiness(db);
const user={user_id:'fixture',display_name:'课堂业务合成测试',role_code:'school_admin',allowed_classes:['*'],allowed_subjects:['*']};
b.initOrganization({name:'虚构测试学校',classNames:['甲班','乙班']});b.upsertUser(user);
function q(s){return encodeURIComponent(s)}
async function req(method,p,body={},status=200){const r=await b.route(method,p,body,user);assert.equal(r.status,status,JSON.stringify(r.body));return r.body}
(async()=>{
 const a=(await req('POST','/api/students/roster',{name:'甲班合成学生',no:'001',className:'甲班'})).student.student_uid;
 const z=(await req('POST','/api/students/roster',{name:'乙班合成学生',no:'002',className:'乙班'})).student.student_uid;
 const duty=(await req('POST','/api/duties',{className:'乙班',group_name:'乙班值日',studentUids:[z]})).duty;
 console.log('DUTY',duty.class_name,duty.member_names);
 assert.equal(duty.class_name,'乙班','班级别名不得在校验后默默回退至甲班');
 const exam=(await req('POST','/api/v45/intake/save',{title:'合成测验',date:'2026-12-01',classes:['甲班','乙班'],subjects:[{name:'数学',full:100}],scores:[{uid:a,subject:'数学',status:'PRESENT',score:60},{uid:z,subject:'数学',status:'PRESENT',score:80}]})).exam;
 const iv=(await req('POST','/api/interventions',{className:'乙班',subject:'数学',studentUids:[z],measures:'合成练习纠错',baseline_exam_id:exam.exam_id})).intervention;
 assert.equal(iv.class_name,'乙班');
 const activity=(await req('POST','/api/activities',{className:'乙班',title:'合成班会'})).activity;
 assert.equal(activity.class_name,'乙班');
 const todo=(await req('POST','/api/todos',{className:'乙班',title:'合成待办',subject:'数学',studentUid:z})).todo;
 assert.equal(todo.class_name,'乙班');assert.equal(todo.student_uid,z);
 await req('POST','/api/duties',{className:'甲班',class_name:'乙班',group_name:'冲突班级',student_uids:[a]},400);
 const imported=await req('POST','/api/import/commit',{fileName:'合成.csv',examDate:'2026-12-02',examTitle:'第二次合成测验',subjectsMeta:[{subject:'数学',fullScore:100}],rows:[{className:'乙班',studentNo:'002',realName:'乙班合成学生',subjectCells:{数学:{status:'PRESENT',score:90,fullScore:100}}}]});
 const second=imported.importedExams[0].exam_id;
 const analysis=await req('GET','/api/analysis/class?examId='+second+'&className='+q('乙班')+'&subject='+q('数学'));
 assert.equal(analysis.overview.avg,90);assert.equal(analysis.overview.presentCount,1);
 await req('PUT','/api/scores',{examId:second,studentUid:z,subject:'数学',score:85,status:'PRESENT',reason:'合成分数核对'});
 const changed=await req('GET','/api/analysis/class?examId='+second+'&className='+q('乙班')+'&subject='+q('数学'));
 assert.equal(changed.overview.avg,85);assert.equal(changed.overview.avgRate,85);
 // Duplicate school roster record resolves to the existing UID; inconsistent identity is rejected.
 assert.equal((await req('POST','/api/students/roster',{name:'乙班合成学生',no:'002',className:'乙班'})).student.student_uid,z);
 await req('POST','/api/students/roster',{name:'错误姓名',no:'002',className:'乙班'},400);
 await req('POST','/api/attendance',{className:'乙班',date:'2026-12-03',marks:[{student_uid:z,status:'PRESENT'}]});
 const att=await req('GET','/api/attendance?className='+q('乙班')+'&date=2026-12-03');
 assert.equal(att.summary.present,1);
 await req('POST','/api/leaves',{studentUid:z,className:'乙班',start_date:'2026-12-04',end_date:'2026-12-05',leave_type:'事假'});
 for(const day of ['2026-12-04','2026-12-05']){
  const report=await req('GET','/api/attendance?className='+q('乙班')+'&date='+day);assert.equal(report.summary.leave,1);
 }
 const backup=JSON.parse((await req('GET','/api/data/backup')).toString('utf8'));
 assert.equal(backup.analytics.dutySchedules[0].class_name,'乙班');
 assert.equal((await req('POST','/api/data/restore',backup)).sourceVerified,true);
 db.close();db=new DatabaseSync(dataPath);b=createBusiness(db);
 const after=await req('GET','/api/duties?className='+q('乙班'));
 assert.equal(after.duties[0].duty_id,duty.duty_id);
 const reopened=await req('GET','/api/analysis/class?examId='+second+'&className='+q('乙班')+'&subject='+q('数学'));assert.equal(reopened.overview.avg,85);
 assert.equal((await req('GET','/api/attendance?className='+q('乙班')+'&date=2026-12-05')).summary.leave,1);
 console.log('PASS: aliases, class membership, scores, attendance, signed backup roundtrip');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.close());

