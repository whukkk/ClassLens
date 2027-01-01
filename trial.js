'use strict';
const $=s=>document.querySelector(s);
const names='林小满 沈星禾 方宁 陆川 周天 陈苗 苏晓 夏青 李远 周月 程雨桐 顾安'.split(' ');
const tabs=['总工作台','课表与待办','今日点名','成绩分析'];
const subjects=['数学','语文','英语'];
const types=['未点名','出勤','请假','迟到','缺勤'];
const today=new Date();
const date=today.toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'short'});
const iconPaths=[
'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
'M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M8 14h2 M14 14h2 M8 17h2',
'M9 4H5v17h14V4h-4 M9 2h6v5H9z M8 14l3 3 5-6',
'M3 20h18 M6 16v-6 M12 16V4 M18 16V8',
'M3 18l6-6 4 3 8-10 M15 5h6v6'];
function icon(n){return '<svg viewBox="0 0 24 24" class="ico" aria-hidden="true"><path d="'+iconPaths[n]+'"/></svg>'}
function escapeText(t){return String(t).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')}
let att,marks,tasks,courses,tab,subject,metric,filter,term;
function init(){
 tab=subject=metric=term=0;filter='';att=names.map(()=>0);
 marks=[[86,94,81],[78,79,82],[95,92,91],[70,83,68],[56,70,66],[92,90,84],[88,84,90],[63,68,76],[76,80,86],[97,95,96],[80,89,79],[null,71,62]];
 tasks=[['整理第二单元错题',false],['准备周五班会材料',false],['核对上周考勤记录',true]];
 courses=[['08:10','数学','一元一次方程'],['10:20','语文','阅读与表达'],['14:30','班会','我的学习计划']];
}
function go(n){if(tab===0&&n===3){subject=term=0;filter=''}tab=n;render();window.scrollTo(0,0)}
function render(){
 $('nav').innerHTML=tabs.map((s,i)=>'<button data-do="go" data-n="'+i+'" '+(tab===i?'aria-current="page"':'')+'>'+icon(i)+s+'</button>').join('');
 $('main').innerHTML=[home,plan,roll,grades][tab]();
}
let timer;
function note(text){clearTimeout(timer);$('#notice').textContent=text;timer=setTimeout(()=>$('#notice').textContent='',2400)}
function modal(title,content,save,submit='保存'){
 let dlg=$('dialog');dlg.innerHTML='<form><h2 id="dlgTitle">'+title+'</h2>'+content+'<div class="end"><button type="button" data-do="cancel">取消</button><button class="primary">'+submit+'</button></div></form>';
 dlg.querySelector('form').onsubmit=e=>{e.preventDefault();if(save(new FormData(e.target))===false)return;dlg.close();render()};
 dlg.showModal()
}
function roll(){
 return '<section><div class="line"><h1>今日点名</h1><button class="primary" data-do="all">全部出勤</button></div><p>'+date+' · '+types.map((s,i)=>s+' '+att.filter(a=>a===i).length).join('　')+'</p><div class="roster">'+names.map((name,i)=>'<article><div class="line"><b>'+name+'</b><small class="a'+att[i]+'">'+types[att[i]]+'</small></div><div class="choices">'+types.slice(1).map((s,k)=>'<button data-do="mark" data-n="'+i+'" data-k="'+(k+1)+'" aria-label="'+name+' '+s+'" aria-pressed="'+(att[i]===k+1)+'">'+s+'</button>').join('')+'</div></article>').join('')+'</div><p>再次点击已选状态可撤销该生记录。全部出勤会将全班标记为出勤。</p></section>'
}
function card(id,n,title,value,extra){
 return '<button id="'+id+'" class="stat" data-do="go" data-n="'+n+'"><span>'+icon(n)+' '+title+'</span><strong>'+value+'</strong><em>'+extra+' →</em></button>'
}
function home(){
 const done=tasks.filter(t=>!t[1]).length, present=att.filter(a=>a===1).length;
 const stat=calc(scores(0,0));
 return '<section class="hello"><div><p>'+date+'　·　班级管理员视角</p><h1>你好，林老师</h1><div>今天有 <b>'+courses.length+' 节课</b>，还有 <b>'+done+' 项待办</b>。'+(att.includes(0)?'试试点名。':'已完成点名。')+'</div><div class="actions"><button class="primary" data-do="go" data-n="2">今日点名</button><button data-do="task">＋ 新建待办</button></div></div><img src="campus.svg" alt=""></section>'+
 '<div class="stats">'+card('lesson',1,'今日课程',courses.length+' 节','查看课表')+card('todo',1,'未完成待办',done+' 项','管理待办')+card('att',2,'今日出勤',present+' / 12','未点名 '+att.filter(a=>!a).length+' 人')+card('avg',3,'数学平均分',stat.avg,'查看成绩')+'</div>'+
 '<div class="grid"><section>'+chart()+'</section><section>'+todoList()+'</section></div>'
}
function rows(){
 const values=scores(subject,term),numbers=values.filter(v=>v!==null);
 return values.map((v,i)=>[names[i],v===null?'缺考':v,v===null?'—':1+numbers.filter(x=>x>v).length,v===null?'—':'P'+Number((100*numbers.filter(x=>x<=v).length/numbers.length).toFixed(1)),v===null?'—':v>=85?'A':v>=75?'B':v>=60?'C':'D',i]).filter(r=>r[0].includes(filter.trim())).sort((a,b)=>(a[2]==='—'?99:a[2])-(b[2]==='—'?99:b[2]))
}
function table(){
 const data=rows();
 return '<table><thead><tr><th>姓名</th><th>分数</th><th>排名</th><th>百分位</th><th>等级</th>'+(term?'':'<th>录入</th>')+'</tr></thead><tbody>'+data.map(row=>'<tr>'+row.slice(0,5).map(v=>'<td>'+v+'</td>').join('')+(term?'':'<td><button data-do="score" data-n="'+row[5]+'" aria-label="修改 '+row[0]+'">修改</button></td>')+'</tr>').join('')+'</tbody></table>'+(data.length?'':'<p>未找到学生，请清空筛选条件。</p>')
}
function grades(){
 const stat=calc(scores(subject,term));
 function select(id,label,items,index){return '<select id="'+id+'" aria-label="'+label+'">'+items.map((s,i)=>'<option value="'+i+'" '+(i===index?'selected':'')+'>'+s+'</option>').join('')+'</select>'}
 return '<section><div class="line"><h1>成绩分析</h1><div class="actions">'+select('term','选择考试',rounds,term)+select('subject','选择学科',subjects,subject)+'</div></div><div class="summary"><b>实考 '+stat.n+' 人</b><b>平均分 '+stat.avg+'</b><b>及格率 '+stat.pass+'</b><b>优秀率 '+stat.good+'</b></div><p>'+(term?'历次成绩只读，切换到期中测评可修改分数。':'可修改期中分数，成绩和排名会同步更新。')+'缺考不参与统计。同分同排名，百分位表示不高于该分数的实考人数占比。</p><div class="line"><input type="search" aria-label="筛选学生" id="filter" placeholder="按姓名筛选" value="'+escapeText(filter)+'"><button data-do="csv" class="primary">导出 CSV</button></div><div id="grades">'+table()+'</div><p>统计和排名按全班计算，导出仅包含筛选结果。</p></section>'
}
function changeScore(i){
 const old=marks[i][subject];
 modal(names[i]+' · '+subjects[subject]+'期中测评','<label>分数（0–100）<input name="score" type="number" value="'+(old??'')+'" min="0" max="100" step="0.1" required '+(old===null?'disabled':'')+'></label><label><input type="checkbox" name="missing" '+(old===null?'checked':'')+'>缺考</label>',f=>{marks[i][subject]=f.has('missing')?null:Number(f.get('score'));note('成绩和排名已更新')});
 $('[name=missing]').onchange=e=>{$('[name=score]').disabled=e.target.checked}
}
function download(){
 let data=rows();if(!data.length){note('没有可导出的学生');return}
 const text=['姓名,分数,排名,百分位,等级',...data.map(r=>r.slice(0,5).join(','))].join('\r\n');
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\uFEFF'+text],{type:'text/csv;charset=utf-8'}));a.download='班镜试用-'+rounds[term]+'-'+subjects[subject]+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
document.addEventListener('input',e=>{if(e.target.id==='filter'){filter=e.target.value;$('#grades').innerHTML=table()}});
document.addEventListener('change',e=>{if(e.target.id==='subject'){subject=Number(e.target.value);render()}if(e.target.id==='term'){term=Number(e.target.value);render()}});
function scores(s,t){
 return marks.map((row,i)=>t===0?row[s]:Math.min(100,Math.max(0,[84,79,91,71,62,90,86,66,78,94,81,74][i]+s*2-3*t+(i*11+t*7+s)%13-5)))
}
function calc(nums){
 const arr=nums.filter(v=>v!==null),n=arr.length;
 const mean=arr.reduce((a,b)=>a+b,0)/n;
 const pct=x=>n?(100*arr.filter(v=>v>=x).length/n).toFixed(1)+'%':'—';
 return {n,avg:n?mean.toFixed(1):'—',pass:pct(60),good:pct(85)}
}
const rounds=['期中测评','第三单元','第二单元','第一单元','入学测评'];
function chart(){
 const data=rounds.map((_,i)=>calc(scores(0,i))).reverse().map(o=>[o.avg,o.pass,o.good][metric]);
 const points=data.map((v,i)=>[52+125*i,190-parseFloat(v)*1.56]).filter(p=>Number.isFinite(p[1]));
 const path=points.map(p=>p.join(',')).join(' ');
 return '<div class="line"><h2>近期考试 · 数学</h2><button data-do="go" data-n="3">分析成绩 →</button></div><div class="choices">'+['平均分','及格率','优秀率'].map((s,i)=>'<button data-do="metric" data-n="'+i+'" aria-pressed="'+(i===metric)+'">'+s+'</button>').join('')+'</div>'+
 '<svg class="chart" role="img" aria-label="各次测评结果 '+data.join('、')+'" viewBox="0 0 610 222"><defs><linearGradient id="shade" x2="0" y2="1"><stop stop-color="#348ee6" stop-opacity=".27"/><stop offset="1" stop-color="#348ee6" stop-opacity="0"/></linearGradient></defs>'+
 [0,25,50,75,100].map(v=>'<path d="M42 '+(190-v*1.56)+'h540" stroke="#c7d9ed" stroke-dasharray="4 5"/><text x="15" y="'+(195-v*1.56)+'">'+v+'</text>').join('')+
 '<polygon points="52,190 '+path+' '+points.at(-1)[0]+',190" fill="url(#shade)"/><polyline stroke="#1e62c8" stroke-width="3" fill="none" points="'+path+'"/>'+
 points.map(([x,y],i)=>'<circle cx="'+x+'" cy="'+y+'" r="5" stroke="#1e62c8" stroke-width="3" fill="white"/><text class="num" x="'+x+'" y="'+(y-14)+'">'+data[i]+'</text>').join('')+
 [...rounds].reverse().map((r,i)=>'<text x="'+(52+125*i)+'" y="215">'+r+'</text>').join('')+'</svg><p>满分 100 分，及格线 60 分，优秀线 85 分。缺考不计入统计。</p>'
}
function todoList(){
 return '<div class="line"><h2>今日待办</h2><button data-do="task">＋ 添加</button></div><p>'+tasks.filter(t=>t[1]).length+' / '+tasks.length+' 项已完成</p>'+tasks.map(([name,done],i)=>'<div class="item"><label><input type="checkbox" data-task="'+i+'" '+(done?'checked':'')+'><span>'+escapeText(name)+'</span></label><button data-do="delTask" data-n="'+i+'" aria-label="删除待办 '+(i+1)+'">删除</button></div>').join('')
}
function plan(){
 return '<div class="grid"><section><div class="line"><h1>今日课表</h1><button class="primary" data-do="course">＋ 添加课程</button></div><p>'+date+' · 七年级（1）班</p>'+courses.map(([time,name,title],i)=>'<div class="item"><time>'+time+'</time><div><b>'+escapeText(name)+'</b><p>'+escapeText(title)+'</p></div><button data-do="delCourse" data-n="'+i+'">移除</button></div>').join('')+'</section><section>'+todoList()+'</section></div>'
}
const events={score:changeScore,csv:download,
 go,metric(i){metric=i;render()},
 reset(){modal('恢复初始示例？','<p>这会清除本页的所有试用修改。</p>',()=>{init();note('已恢复初始示例')},'确认重置')},
 cancel(){$('dialog').close()},
 all(){att.fill(1);render();note('已标记全班出勤')},
 mark(i,k){att[i]=att[i]===k?0:k;render()},
 task(){modal('新建待办','<label>待办内容<input name="title" maxlength="40" pattern=".*\\S.*" required placeholder="例如，整理班会记录"></label>',f=>{tasks.unshift([f.get('title').trim(),false]);note('已添加待办')})},
 delTask(i){tasks.splice(i,1);render()},
 course(){modal('添加课程','<label>上课时间<input type="time" name="time" required value="16:00"></label><label>科目<input name="subject" pattern=".*\\S.*" maxlength="12" required></label><label>课题<input name="title" pattern=".*\\S.*" maxlength="40" required></label><p role="alert"></p>',f=>{if(courses.some(r=>r[0]===f.get('time'))){$('dialog p').textContent='该时间已有课程，请换个时间';return false}courses.push(['time','subject','title'].map(k=>f.get(k).trim()));courses.sort((a,b)=>a[0].localeCompare(b[0]));note('已添加课程')})},
 delCourse(i){courses.splice(i,1);render()}
};
document.addEventListener('click',e=>{let b=e.target.closest('[data-do]');if(b)events[b.dataset.do](Number(b.dataset.n),Number(b.dataset.k))});
document.addEventListener('change',e=>{const i=e.target.dataset.task;if(i!==undefined){tasks[i][1]=e.target.checked;render()}});
init();render();
