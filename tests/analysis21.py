from pathlib import Path
import runpy, tempfile, json, os, urllib.parse, time, sys
from playwright.sync_api import sync_playwright, expect

wd = Path(__file__).resolve().parents[1]
out = wd / 'tests'
os.environ['PATH'] = str(wd / 'runtime') + os.pathsep + os.environ['PATH']
h = runpy.run_path(str(wd / 'tests/audit005-frontend-regression.py'))
server, request, newuser = [h[k] for k in ('server', 'request', 'newuser')]
server.__wrapped__.__globals__['ROOT'] = wd
cl, cl2 = '初一甲班', '初一乙班'
pwd = h['USER_PASSWORD']

def run_probe():
    with tempfile.TemporaryDirectory(prefix='班镜 R21 检查-') as tmp, server(Path(tmp)) as base, sync_playwright() as pw:
        b = pw.chromium.launch(channel='chrome', headless=True)
        def ctx():
            return b.new_context(viewport={'width': 1440, 'height': 920}, extra_http_headers={'Origin': base})
        admin = ctx()
        def post(p, d): return request(admin, base, 'POST', p, d)
        def get(p, **q): return request(admin, base, 'GET', p + ('?' + urllib.parse.urlencode(q) if q else ''))
        def put(p, d): return request(admin, base, 'PUT', p, d)

        post('/api/auth/setup', {
            'username': 'demo_school', 'password': pwd, 'confirmPassword': pwd,
            'displayName': '虚构校方', 'organization': '虚构学校',
            'gradeName': h['GRADE'], 'classNames': [cl, cl2]
        })
        post('/api/auth/login', {'username': 'demo_school', 'password': pwd})

        def student(cls, name, no):
            return post('/api/students/roster', {'name': name, 'no': no, 'className': cls})['student']['student_uid']

        u1 = student(cl, '程雨桐', '21001')
        u2 = student(cl, '苏星星', '21002')
        u3 = student(cl, '夏晨', '21003')
        u4 = student(cl2, '孟晴', '21004')
        u5 = student(cl2, '林夕', '21005')

        def save_exam(title, date_str, classes, subjects, scores):
            return post('/api/v45/intake/save', {
                'title': title, 'date': date_str, 'classes': classes,
                'subjects': subjects, 'scores': scores
            })['exam']['exam_id']

        def mk_score(uid, sub, val):
            return {'uid': uid, 'subject': sub, 'status': 'PRESENT' if val is not None else 'ABSENT', 'score': val}

        def multi(ids, cls=cl, subject='ALL'):
            return get('/api/analysis/multi', examIds=json.dumps(ids), className=cls, subject=subject)

        def cls_analysis(eid, cls=cl, subject='ALL', trendFilter='ALL'):
            return get('/api/analysis/class', examId=eid, className=cls, subject=subject, trendFilter=trendFilter)

        e1 = save_exam('语文随堂测', '2026-12-01', [cl], [{'name': '语文', 'full': 120}],
                       [mk_score(u1, '语文', 96), mk_score(u2, '语文', 84), mk_score(u3, '语文', None)])
        e2 = save_exam('数学小测', '2026-12-01', [cl], [{'name': '数学', 'full': 50}],
                       [mk_score(u1, '数学', 30), mk_score(u2, '数学', 45), mk_score(u3, '数学', 40)])
        e3 = save_exam('数学月考', '2026-12-10', [cl], [{'name': '数学', 'full': 150}],
                       [mk_score(u1, '数学', 135), mk_score(u2, '数学', 105), mk_score(u3, '数学', 120)])
        trend=cls_analysis(e3,cl,'数学')['structuredReport']['trends']
        m_e1 = save_exam('上午数学测', '2026-12-03', [cl], [{'name': '数学', 'full': 100}],
                         [mk_score(u1, '数学', 60), mk_score(u2, '数学', None), mk_score(u3, '数学', 50)])
        m_e2 = save_exam('下午数学测', '2026-12-03', [cl], [{'name': '数学', 'full': 50}],
                         [mk_score(u1, '数学', None), mk_score(u2, '数学', 40), mk_score(u3, '数学', None)])
        m_e3 = save_exam('数学阶段考', '2026-12-04', [cl], [{'name': '数学', 'full': 120}],
                         [mk_score(u1, '数学', 108), mk_score(u2, '数学', 72), mk_score(u3, '数学', 96)])
        imp = post('/api/import/commit', {
            'fileName': 'midterm.csv', 'sheetName': 'Sheet1',
            'examTitle': '期中联考', 'examDate': '2026-12-15', 'examType': '期中',
            'subjectsMeta': [{'subject': '语文', 'fullScore': 100}, {'subject': '数学', 'fullScore': 120}],
            'rows': [
                {'include': True, 'studentNo': '21001', 'realName': '程雨桐', 'className': cl, 'gradeName': h['GRADE'],
                 'examTitle': '期中联考', 'examDate': '2026-12-15',
                 'subjectCells': {'语文': {'status': 'PRESENT', 'score': 100, 'fullScore': 100},
                                  '数学': {'status': 'ABSENT', 'score': None, 'fullScore': 120}}},
                {'include': True, 'studentNo': '21002', 'realName': '苏星星', 'className': cl, 'gradeName': h['GRADE'],
                 'examTitle': '期中联考', 'examDate': '2026-12-15',
                 'subjectCells': {'语文': {'status': 'PRESENT', 'score': 70, 'fullScore': 100},
                                  '数学': {'status': 'PRESENT', 'score': 120, 'fullScore': 120}}},
                {'include': True, 'studentNo': '21003', 'realName': '夏晨', 'className': cl, 'gradeName': h['GRADE'],
                 'examTitle': '期中联考', 'examDate': '2026-12-15',
                 'subjectCells': {'语文': {'status': 'PRESENT', 'score': 60, 'fullScore': 100},
                                  '数学': {'status': 'PRESENT', 'score': 60, 'fullScore': 120}}},
                {'include': True, 'studentNo': '21004', 'realName': '孟晴', 'className': cl2, 'gradeName': h['GRADE'],
                 'examTitle': '期中联考', 'examDate': '2026-12-15',
                 'subjectCells': {'语文': {'status': 'PRESENT', 'score': 95, 'fullScore': 100},
                                  '数学': {'status': 'UNRECORDED', 'score': None, 'fullScore': 120}}},
                {'include': True, 'studentNo': '21005', 'realName': '林夕', 'className': cl2, 'gradeName': h['GRADE'],
                 'examTitle': '期中联考', 'examDate': '2026-12-15',
                 'subjectCells': {'语文': {'status': 'PRESENT', 'score': 85, 'fullScore': 100},
                                  '数学': {'status': 'UNRECORDED', 'score': None, 'fullScore': 120}}},
            ]
        })
        x1 = imp['importedExams'][0]['exam_id']
        b1 = save_exam('临界测1', '2026-12-18', [cl], [{'name': '物理', 'full': 250}],
                       [mk_score(u1, '物理', 149.9), mk_score(u2, '物理', 175), mk_score(u3, '物理', 200)])
        b2 = save_exam('临界测2', '2026-12-19', [cl], [{'name': '物理', 'full': 100}],
                       [mk_score(u1, '物理', 60), mk_score(u2, '物理', 65), mk_score(u3, '物理', 80)])
        b3 = save_exam('临界测3', '2026-12-20', [cl], [{'name': '物理', 'full': 250}],
                       [mk_score(u1, '物理', 149.9), mk_score(u2, '物理', 149.9), mk_score(u3, '物理', 200)])

        m4a_12 = multi([b1, b2], cl, '物理')
        m4a_23 = multi([b2, b3], cl, '物理')
        alerts_b3 = get('/api/alerts', examId=b3, className=cl)['alerts']
        drop_u2 = [a for a in alerts_b3 if a['student_uid'] == u2 and a['type'] == 'continuous_drop']
        issues=[]
        def check(title,ok,observed):
            print(title,'PASS' if ok else 'FAIL',observed)
            if not ok:issues.append(title)
        check('subject stability','近 2 次' in trend and '1.7 个百分点' in trend,trend)
        allrows=cls_analysis(m_e3)
        up=cls_analysis(m_e3,cl,'ALL','UP')
        check('filter',len(up['heatmap'])==2 and up['overview']==allrows['overview'] and up['distribution']==allrows['distribution'],(len(up['heatmap']),up['overview']['presentCount']))
        a=cls_analysis(x1,'ALL','数学')
        rows=[(r['real_name'],r['compositeRate'],r['zScore'],r['percentile']) for r in a['heatmap']]
        check('subject ranking',rows==[('苏星星',100,1,100),('夏晨',50,-1,50)],rows)
        full=cls_analysis(x1)['distribution'][-1]['students'][0]
        check('partial attendance',full.get('presentSubjects')==1 and full.get('absentDetails')==[{'subject':'数学','status':'ABSENT'}],full)
        deltas=[next(r['delta'] for r in m['students'] if r['uid']==u1) for m in (m4a_12,m4a_23)]
        check('small steps',deltas==[0.04,-0.04],deltas)
        check('alert',drop_u2 and '59.96%' in drop_u2[0]['evidence'] and '10.04' in drop_u2[0]['evidence'],[r['evidence'] for r in drop_u2])
        page=admin.new_page();page.set_default_timeout(9500);page.goto(base)
        page.locator('body.cl-authenticated.cl-workspace-ready').wait_for()
        page.evaluate("""async ([eid]) => {
            await window.app.setActiveClass('ALL');
            await window.app.setActiveExam(eid);
            await window.app.navigate('class-analysis');
        }""", [x1])
        page.locator('#page-root:not([aria-busy="true"])').wait_for()
        single_btn = page.locator('button[data-mode="single"]')
        if single_btn.get_attribute('aria-pressed') != 'true':
            single_btn.click()
            page.locator('#page-root:not([aria-busy="true"])').wait_for()
        page.locator('select[aria-label="考试"]').select_option(x1)
        page.locator('#page-root:not([aria-busy="true"])').wait_for()
        page.locator('select[aria-label="学科"]').select_option('数学')
        page.locator('#page-root:not([aria-busy="true"])').wait_for()
        s3_has_trend_sel = page.locator('#v43-students select[aria-label="学生名单趋势"]').count()
        s3_heat_rows_math = page.locator('#v43-students tbody tr').count()
        s3_heat_text_math = page.locator('#v43-students tbody').inner_text()
        check('single UI',s3_has_trend_sel==1 and s3_heat_rows_math==2 and '孟晴' not in s3_heat_text_math,s3_heat_text_math)
        if s3_has_trend_sel:
            sel=page.locator('#v43-students select[aria-label="学生名单趋势"]')
            sel.select_option('UP')
            page.locator('#page-root:not([aria-busy="true"])').wait_for()
            check('upfilter',sel.input_value()=='UP' and page.locator('#v43-students tbody tr').count()==1,page.locator('#v43-students tbody').inner_text())
            sel.select_option('DOWN')
            page.locator('#page-root:not([aria-busy="true"])').wait_for()
            down=page.locator('#v43-students tbody').inner_text()
            check('downfilter',sel.input_value()=='DOWN' and '夏晨' in down and '苏星星' not in down,down)
            with page.expect_download() as captured:
                page.locator('[data-heatmap-export]').click()
            csvtext=Path(captured.value.path()).read_text('utf-8-sig')
            print('visible csv',csvtext[:120])
            check('visible subject CSV','数学得分率' in csvtext and '语文' not in csvtext and '夏晨' in csvtext and '苏星星' not in csvtext and len(csvtext.strip().splitlines())==2,csvtext[:110])
            sel.select_option('ALL')
            page.locator('#page-root:not([aria-busy="true"])').wait_for()
        # Also check 甲班 ALL 100% bucket drill-down UI
        page.locator('select[aria-label="班级"]').select_option(cl)
        page.locator('#page-root:not([aria-busy="true"])').wait_for()
        page.locator('select[aria-label="学科"]').select_option('ALL')
        page.locator('#page-root:not([aria-busy="true"])').wait_for()
        page.locator('#ca-hist .hist-col').nth(5).click()
        s3_drill_100 = page.locator('#ca-drill-box').inner_text()
        check('detail','数学缺考' in s3_drill_100 and '实考 1 科' in s3_drill_100,s3_drill_100)
        b.close()
        assert not issues,issues
if __name__=='__main__':run_probe()
