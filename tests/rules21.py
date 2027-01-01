from pathlib import Path
import runpy, tempfile, json, os, urllib.parse
from playwright.sync_api import sync_playwright

wd = Path(__file__).resolve().parents[1]
os.environ['PATH'] = str(wd / 'runtime') + os.pathsep + os.environ['PATH']
h = runpy.run_path(str(wd / 'tests/audit005-frontend-regression.py'))
server, request = h['server'], h['request']
server.__wrapped__.__globals__['ROOT'] = wd
cl, cl2 = '初一甲班', '初一乙班'
pwd = h['USER_PASSWORD']

with tempfile.TemporaryDirectory(prefix='班镜 probe21-') as tmp, server(Path(tmp)) as base, sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome', headless=True)
    admin = browser.new_context(viewport={'width': 1440, 'height': 920}, extra_http_headers={'Origin': base})

    def post(p, d):
        return request(admin, base, 'POST', p, d)

    def put(p, d):
        return request(admin, base, 'PUT', p, d)

    def get(p, **q):
        return request(admin, base, 'GET', p + '?' + urllib.parse.urlencode(q))

    post('/api/auth/setup', {
        'username': 'demo_school', 'password': pwd, 'confirmPassword': pwd,
        'displayName': '虚构校方', 'organization': '虚构学校', 'gradeName': h['GRADE'],
        'classNames': [cl, cl2],
    })
    post('/api/auth/login', {'username': 'demo_school', 'password': pwd})

    def student(cls, name, no):
        return post('/api/students/roster', {'name': name, 'no': no, 'className': cls})['student']['student_uid']

    # 两个班、全部为本地虚构姓名和学号。
    a = [student(cl, '测试甲' + str(i), 'A%03d' % i) for i in range(1, 7)]
    b = [student(cl2, '测试乙' + str(i), 'B%03d' % i) for i in range(1, 3)]

    # 自定义及格/优秀/低分线，数学权重 3，英语权重 1。
    put('/api/settings', {'subjectRules': {
        '数学': {'fullScore': 100, 'passScore': 50, 'excellentScore': 80, 'lowScore': 30, 'weight': 3},
        '英语': {'fullScore': 100, 'passScore': 60, 'excellentScore': 90, 'lowScore': 40, 'weight': 1},
    }})
    boot = get('/api/bootstrap')
    mr = boot['settings']['subjectRules']['数学']
    er = boot['settings']['subjectRules']['英语']
    assert (mr['passScore'], mr['excellentScore'], mr['lowScore'], mr['weight']) == (50, 80, 30, 3)
    assert (er['passScore'], er['excellentScore'], er['lowScore'], er['weight']) == (60, 90, 40, 1)

    def make_exam(title, date, math_full, eng_full, rows):
        scores = []
        for uid, m, e in rows:
            for sub, val in [('数学', m), ('英语', e)]:
                scores.append({'uid': uid, 'subject': sub, 'status': 'PRESENT' if val is not None else 'ABSENT', 'score': val})
        return post('/api/v45/intake/save', {
            'title': title, 'date': date, 'classes': [cl, cl2],
            'subjects': [{'name': '数学', 'full': math_full}, {'name': '英语', 'full': eng_full}],
            'scores': scores,
        })['exam']['exam_id']

    # 场景一：含零分/缺考的单次考试；英语满分 100，数学满分 50，验证自定义线的满分折算。
    e1 = make_exam('21检查第一次', '2026-12-01', 100, 100, [
        (a[0], 100, 100), (a[1], 0, 0), (a[2], 100, None),
        (a[3], None, 0), (a[4], 50, 60), (a[5], 80, 90),
        (b[0], 50, 60), (b[1], 0, None),
    ])
    e2 = make_exam('21检查第二次', '2026-12-02', 50, 100, [
        (a[0], 25, None), (a[1], None, 100), (a[2], 0, 0),
        (a[3], 50, 60), (a[4], 25, 60), (a[5], 40, 90),
        (b[0], 25, 60), (b[1], 0, None),
    ])

    def group(e, cls, sub='ALL'):
        return get('/api/analysis/class', examId=e, className=cls, subject=sub)

    def multi(eids, cls, sub='ALL'):
        return get('/api/analysis/multi', examIds=json.dumps(eids), className=cls, subject=sub)

    a1_all, a1_math, a1_eng = group(e1, cl), group(e1, cl, '数学'), group(e1, cl, '英语')
    b1_all, b1_math, b1_eng = group(e1, cl2), group(e1, cl2, '数学'), group(e1, cl2, '英语')
    print('S1 A ALL', {k: a1_all['overview'][k] for k in ('presentCount', 'absentCount', 'avg', 'avgRate', 'passRate', 'excellentRate', 'lowRate')})
    print('S1 A 数学', a1_math['overview']['avgRate'], a1_math['overview']['passRate'], a1_math['overview']['excellentRate'], a1_math['overview']['lowRate'], a1_math['subjectStats'][0]['rule'])
    print('S1 A 英语', a1_eng['overview']['avgRate'], a1_eng['overview']['passRate'], a1_eng['overview']['excellentRate'], a1_eng['overview']['lowRate'])
    print('S1 B ALL', {k: b1_all['overview'][k] for k in ('presentCount', 'absentCount', 'avgRate', 'passRate', 'excellentRate', 'lowRate')})
    print('S1 B 数学/英语', b1_math['overview']['avgRate'], b1_math['overview']['passRate'], b1_eng['overview']['avgRate'], b1_eng['overview']['passRate'])

    assert (a1_all['overview']['presentCount'], a1_all['overview']['absentCount']) == (6, 2)
    assert (a1_all['overview']['avgRate'], a1_all['overview']['passRate'], a1_all['overview']['excellentRate'], a1_all['overview']['lowRate']) == (55.8, 50, 33.3, 33.3)
    assert (a1_math['overview']['presentCount'], a1_math['overview']['absentCount']) == (5, 1)
    assert (a1_math['overview']['avgRate'], a1_math['overview']['passRate'], a1_math['overview']['excellentRate'], a1_math['overview']['lowRate']) == (66, 80, 60, 20)
    assert a1_math['subjectStats'][0]['rule'] == {'fullScore': 100, 'passScore': 50, 'excellentScore': 80, 'lowScore': 30, 'weight': 3}
    assert (a1_eng['overview']['presentCount'], a1_eng['overview']['avgRate'], a1_eng['overview']['passRate'], a1_eng['overview']['excellentRate'], a1_eng['overview']['lowRate']) == (5, 50, 60, 40, 40)
    assert (b1_all['overview']['avgRate'], b1_all['overview']['passRate'], b1_all['overview']['excellentRate'], b1_all['overview']['lowRate']) == (26.3, 0, 0, 50)
    assert (b1_math['overview']['avgRate'], b1_math['overview']['passRate'], b1_math['overview']['excellentRate'], b1_math['overview']['lowRate']) == (25, 50, 0, 50)
    assert (b1_eng['overview']['avgRate'], b1_eng['overview']['passRate'], b1_eng['overview']['excellentRate'], b1_eng['overview']['lowRate']) == (60, 100, 0, 0)

    # 场景二：跨班对比与多考个人均值，缺考不记 0、零分按 0 计。
    cmp_all = get('/api/analysis/compare-classes', examId=e1, subject='ALL')
    cmp_math = get('/api/analysis/compare-classes', examId=e1, subject='数学')
    ca = {x['className']: x for x in cmp_all['classes']}
    cm = {x['className']: x for x in cmp_math['classes']}
    print('S2 compare ALL', [(x['className'], x['presentCount'], x['absentCount'], x['avgRate'], x['passRate'], x['excellentRate']) for x in cmp_all['classes']])
    print('S2 compare 数学', [(x['className'], x['presentCount'], x['absentCount'], x['avgRate'], x['passRate'], x['excellentRate']) for x in cmp_math['classes']])
    assert (ca[cl]['avgRate'], ca[cl]['passRate'], ca[cl]['excellentRate']) == (55.8, 50, 33.3)
    assert (ca[cl2]['avgRate'], ca[cl2]['passRate'], ca[cl2]['excellentRate']) == (26.3, 0, 0)
    assert (cm[cl]['avgRate'], cm[cl]['passRate'], cm[cl]['excellentRate']) == (66, 80, 60)
    assert (cm[cl2]['avgRate'], cm[cl2]['passRate'], cm[cl2]['excellentRate']) == (25, 50, 0)
    assert ca[cl]['participated'] and ca[cl2]['participated']

    mall = multi([e1, e2], cl, 'ALL')
    mmath = multi([e1, e2], cl, '数学')
    means = {x['uid']: (x['meanRate'], x['valid']) for x in mall['students']}
    mmeans = {x['uid']: (x['meanRate'], x['valid']) for x in mmath['students']}
    print('S2 multi ALL', {k: mall['overall'][k] for k in ('valid', 'uniqueValid', 'expected', 'partial', 'meanRate', 'passRate', 'excellentRate', 'lowRate')})
    print('S2 rows', [(x['title'], x['meanRate'], x['valid'], x['expected'], x['partial']) for x in mall['examRows']])
    print('S2 personal ALL', [(i + 1, means[u]) for i, u in enumerate(a)])
    print('S2 multi 数学', {k: mmath['overall'][k] for k in ('valid', 'uniqueValid', 'meanRate', 'passRate', 'excellentRate', 'lowRate')}, [(x['title'], x['meanRate'], x['fullScores']) for x in mmath['examRows']])
    print('S2 personal 数学', [(i + 1, mmeans[u]) for i, u in enumerate(a)])
    assert (mall['overall']['valid'], mall['overall']['uniqueValid'], mall['overall']['expected'], mall['overall']['partial']) == (12, 6, 12, 4)
    assert (mall['overall']['meanRate'], mall['overall']['passRate'], mall['overall']['excellentRate'], mall['overall']['lowRate']) == (59.2, 50, 33.3, 25)
    assert [(x['meanRate'], x['valid'], x['expected'], x['partial']) for x in mall['examRows']] == [(55.8, 6, 6, 2), (62.5, 6, 6, 2)]
    assert [means[u][0] for u in a] == [75, 50, 50, 45, 52.5, 82.5]
    assert [mmeans[u] for u in a] == [(75, 2), (0, 1), (50, 2), (100, 1), (50, 2), (80, 2)]
    assert (mmath['overall']['valid'], mmath['overall']['meanRate'], mmath['overall']['passRate'], mmath['overall']['excellentRate'], mmath['overall']['lowRate']) == (10, 61, 80, 50, 20)
    assert [(x['meanRate'], x['fullScores'][0]) for x in mmath['examRows']] == [(66, '数学 100分'), (56, '数学 50分')]

    # 教学界面核对：设置页自定义值，单次分析页 KPI/跨班表，多考页 KPI/逐次/学生个人均值。
    p = admin.new_page()
    p.set_default_timeout(20000)
    p.goto(base)
    p.locator('body.cl-authenticated.cl-workspace-ready').wait_for()
    p.evaluate("() => window.app.navigate('settings')")
    p.locator('input[data-sub="数学"][data-k="weight"]').wait_for()
    vals = {k: p.locator('input[data-sub="数学"][data-k="%s"]' % k).input_value() for k in ('fullScore', 'passScore', 'excellentScore', 'lowScore', 'weight')}
    evals = {k: p.locator('input[data-sub="英语"][data-k="%s"]' % k).input_value() for k in ('passScore', 'excellentScore', 'lowScore', 'weight')}
    print('UI settings', vals, evals)
    assert vals == {'fullScore': '100', 'passScore': '50', 'excellentScore': '80', 'lowScore': '30', 'weight': '3'}
    assert evals == {'passScore': '60', 'excellentScore': '90', 'lowScore': '40', 'weight': '1'}

    p.evaluate("""async ([cls, eid]) => {
        await window.app.setActiveClass(cls);
        await window.app.setActiveExam(eid);
        await window.app.navigate('class-analysis');
    }""", [cl, e1])
    p.locator('#v43-overview').wait_for()
    p.locator('select[aria-label="学科"]').select_option('数学')
    p.locator('#v43-overview').filter(has_text='66%').wait_for()
    kpi_math = p.locator('#v43-overview').inner_text()
    cmp_ui_math = p.locator('.card').filter(has_text='跨班级学科表现对比').inner_text()
    print('UI single 数学', kpi_math.replace('\n', ' | '))
    assert '66' in kpi_math and '80% / 60%' in kpi_math and '低分率 20%' in kpi_math
    assert all(x in cmp_ui_math for x in ['初一甲班', '66%', '80%', '初一乙班', '25%', '50%', '0%'])

    p.locator('select[aria-label="学科"]').select_option('ALL')
    p.locator('#v43-overview').filter(has_text='55.8%').wait_for()
    kpi_all = p.locator('#v43-overview').inner_text()
    cmp_ui_all = p.locator('.card').filter(has_text='跨班级学科表现对比').inner_text()
    print('UI single ALL', kpi_all.replace('\n', ' | '))
    assert '55.8' in kpi_all and '50% / 33.3%' in kpi_all and '低分率 33.3%' in kpi_all
    assert all(x in cmp_ui_all for x in ['初一甲班', '55.8%', '初一乙班', '26.3%'])

    p.locator('.v43-overview-charts button').filter(has_text='及格 ').first.hover()
    p.locator('.v41-tooltip').first.filter(has_text='60%').wait_for(timeout=4500)
    hint = p.locator('.v41-tooltip').first.inner_text()
    print('pass tooltip',hint)
    assert '60%' in hint and '当前学科' not in hint
    p.locator('button[data-mode="multi"]').click()
    p.locator('#v44-overview').wait_for()
    kpi_multi = p.locator('#v44-overview').inner_text()
    cmp_multi = p.locator('#v44-comparison').inner_text()
    stu_multi = p.locator('#v44-students').inner_text()
    print('UI multi KPI', kpi_multi.replace('\n', ' | '))
    print('UI multi rows', cmp_multi.replace('\n', ' | ')[:500])
    assert '59.2%' in kpi_multi and '12 人次' in kpi_multi and '6 名' in kpi_multi and '50.0% / 33.3%' in kpi_multi
    assert '55.8%' in cmp_multi and '62.5%' in cmp_multi
    for name, mean in [('测试甲1', '75.0%'), ('测试甲2', '50.0%'), ('测试甲3', '50.0%'), ('测试甲4', '45.0%'), ('测试甲5', '52.5%'), ('测试甲6', '82.5%')]:
        assert name in stu_multi and mean in stu_multi, (name, mean)

    assert '60%' in kpi_multi and '85%' in kpi_multi and '依据各科及格规则' not in kpi_multi,kpi_multi
    print('PASS S1 weights/custom cutoffs/zero+absence/class compare; S2 multi-exam personal mean and UI/HTTP match')
    browser.close()
