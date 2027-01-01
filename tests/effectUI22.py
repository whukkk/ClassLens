from pathlib import Path
import runpy, tempfile, json, os, urllib.parse
from playwright.sync_api import sync_playwright

wd = Path(__file__).resolve().parents[1]
os.environ['PATH'] = str(wd / 'runtime') + os.pathsep + os.environ['PATH']
h = runpy.run_path(str(wd / 'tests/audit005-frontend-regression.py'))
server, request = h['server'], h['request']
server.__wrapped__.__globals__['ROOT'] = wd
c1, c2, c3 = '初一甲班', '初一乙班', '初一丙班'
pwd = h['USER_PASSWORD']

with tempfile.TemporaryDirectory(prefix='班镜 probe22-') as tmp, server(Path(tmp)) as base, sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome', headless=True)
    admin = browser.new_context(viewport={'width': 1440, 'height': 920}, extra_http_headers={'Origin': base})

    def post(p, d):
        return request(admin, base, 'POST', p, d)

    def get(p, **q):
        return request(admin, base, 'GET', p + '?' + urllib.parse.urlencode(q))

    post('/api/auth/setup', {
        'username': 'demo_school', 'password': pwd, 'confirmPassword': pwd,
        'displayName': '虚构校方', 'organization': '虚构学校', 'gradeName': h['GRADE'],
        'classNames': [c1, c2, c3],
    })
    post('/api/auth/login', {'username': 'demo_school', 'password': pwd})

    def student(cls, name, no):
        return post('/api/students/roster', {'name': name, 'no': no, 'className': cls})['student']['student_uid']

    s = [student(c1, '干预甲' + str(i), 'I%03d' % i) for i in range(1, 4)]
    m = [student(c2, '多科乙' + str(i), 'M%03d' % i) for i in range(1, 4)]
    t = [student(c3, '微变丙' + str(i), 'T%03d' % i) for i in range(1, 4)]

    def make_exam(cls, title, date, subjects, rows):
        scores = []
        for uid, vals in rows:
            for name, full in subjects:
                val = vals.get(name)
                scores.append({'uid': uid, 'subject': name, 'status': 'PRESENT' if val is not None else 'ABSENT', 'score': val})
        return post('/api/v45/intake/save', {
            'title': title, 'date': date, 'classes': [cls],
            'subjects': [{'name': name, 'full': full} for name, full in subjects],
            'scores': scores,
        })['exam']['exam_id']

    def add_intervention(cls, subject, baseline, uids, day, kind):
        return post('/api/interventions', {
            'class_name': cls, 'subject': subject, 'baseline_exam_id': baseline,
            'student_uids': uids, 'intervention_date': day,
            'intervention_type': kind, 'measures': '虚构专项复习与面批', 'expected_goal': '虚构目标',
        })['intervention']

    def interventions(cls):
        return {x['intervention_id']: x for x in get('/api/interventions', className=cls)['interventions']}

    # 场景一：干预前测验、同日测验均应排除；后测改满分 100→150。
    e1 = make_exam(c1, '区间基线', '2026-12-01', [('数学', 100)], [(s[0], {'数学': 70}), (s[1], {'数学': 60}), (s[2], {'数学': 80})])
    int1 = add_intervention(c1, '数学', e1, s, '2026-12-03', '区间与改满分')
    make_exam(c1, '干预前测验', '2026-12-02', [('数学', 100)], [(u, {'数学': 99}) for u in s])
    make_exam(c1, '同日测验', '2026-12-03', [('数学', 100)], [(u, {'数学': 90}) for u in s])
    early = interventions(c1)[int1['intervention_id']]['effectSummary']
    print('S1 before post', early)
    assert early['hasFollowUpExam'] is False and early['avgDeltaRate'] is None
    make_exam(c1, '区间后测', '2026-12-05', [('数学', 150)], [(s[0], {'数学': 120}), (s[1], {'数学': 75}), (s[2], {'数学': 90})])
    it1 = interventions(c1)[int1['intervention_id']]
    print('S1 after', it1['baselineExamTitle'], it1['afterExamTitle'], it1['effectSummary'])
    print('S1 effects', [(x['real_name'], x['beforeRate'], x['afterRate'], x['deltaRate'], x['comparedSubjects']) for x in it1['studentEffects']])
    assert it1['afterExamTitle'] == '区间后测'
    assert it1['effectSummary']['avgDeltaRate'] == -6.7 and it1['effectSummary']['improvedCount'] == 1 and it1['effectSummary']['totalEvaluated'] == 3
    assert [(x['beforeRate'], x['afterRate'], x['deltaRate'], x['comparedSubjects']) for x in it1['studentEffects']] == [
        (70, 80, 10, ['数学']), (60, 50, -10, ['数学']), (80, 60, -20, ['数学'])]

    # 场景二：多科共同实考，按每生实际共同学科计算，不把缺考当 0。
    e2 = make_exam(c2, '多科基线', '2026-12-10', [('数学', 100), ('物理', 100), ('英语', 100)], [
        (m[0], {'数学': 70, '物理': 60, '英语': 100}),
        (m[1], {'数学': 70, '物理': 80, '英语': 50}),
        (m[2], {'数学': 60, '物理': 60, '英语': 60}),
    ])
    int2 = add_intervention(c2, 'ALL', e2, m, '2026-12-11', '多科共同实考')
    make_exam(c2, '多科后测', '2026-12-12', [('数学', 100), ('物理', 100), ('英语', 100)], [
        (m[0], {'数学': 80, '物理': 60, '英语': None}),
        (m[1], {'数学': 70, '物理': None, '英语': 60}),
        (m[2], {'数学': 60, '物理': None, '英语': None}),
    ])
    it2 = interventions(c2)[int2['intervention_id']]
    print('S2', it2['afterExamTitle'], it2['effectSummary'])
    print('S2 effects', [(x['real_name'], x['beforeRate'], x['afterRate'], x['deltaRate'], x['comparedSubjects']) for x in it2['studentEffects']])
    assert it2['afterExamTitle'] == '多科后测'
    assert [(x['beforeRate'], x['afterRate'], x['deltaRate'], x['comparedSubjects']) for x in it2['studentEffects']] == [
        (65, 70, 5, ['数学', '物理']), (60, 65, 5, ['数学', '英语']), (60, 60, 0, ['数学'])]
    assert it2['effectSummary']['avgDeltaRate'] == 3.3 and it2['effectSummary']['improvedCount'] == 2 and it2['effectSummary']['totalEvaluated'] == 3

    # 场景三：微小升降；+0.04 四舍五入为 0.0，+0.06→+0.1，-0.06→-0.1。
    e3 = make_exam(c3, '微变基线', '2026-12-20', [('数学', 100), ('物理', 100), ('英语', 100)], [
        (t[0], {'数学': 70, '物理': 60, '英语': 50}),
        (t[1], {'数学': 70, '物理': 60, '英语': 50}),
        (t[2], {'数学': 70, '物理': 60, '英语': 50}),
    ])
    int3 = add_intervention(c3, 'ALL', e3, t, '2026-12-21', '微小升降')
    make_exam(c3, '微变后测', '2026-12-22', [('数学', 100), ('物理', 100), ('英语', 100)], [
        (t[0], {'数学': 70.04, '物理': None, '英语': None}),
        (t[1], {'数学': 70.06, '物理': None, '英语': None}),
        (t[2], {'数学': 69.94, '物理': None, '英语': None}),
    ])
    it3 = interventions(c3)[int3['intervention_id']]
    print('S3', it3['afterExamTitle'], it3['effectSummary'])
    print('S3 effects', [(x['real_name'], x['beforeRate'], x['afterRate'], x['deltaRate'], x['comparedSubjects']) for x in it3['studentEffects']])
    assert it3['afterExamTitle'] == '微变后测'
    assert [(x['beforeRate'], x['afterRate'], x['deltaRate'], x['comparedSubjects']) for x in it3['studentEffects']] == [
        (70, 70.04, 0.04, ['数学']), (70, 70.06, 0.06, ['数学']), (70, 69.94, -0.06, ['数学'])]
    assert 0.01<=it3['effectSummary']['avgDeltaRate']<0.02 and it3['effectSummary']['improvedCount'] == 2 and it3['effectSummary']['totalEvaluated'] == 3

    # 教学干预页显示核对。
    p = admin.new_page()
    p.set_default_timeout(20000)
    p.goto(base)
    p.locator('body.cl-authenticated.cl-workspace-ready').wait_for()

    def open_class(cls):
        p.evaluate("async (c) => { await window.app.setActiveClass(c); await window.app.navigate('interventions'); }", cls)
        p.locator('#page-root').get_by_text('教学干预记录与前后成绩效果追踪', exact=False).wait_for()

    open_class(c1)
    card1 = p.locator('.inset').filter(has_text='区间与改满分').inner_text()
    print('UI S1', card1.replace('\n', ' | '))
    assert '区间后测' in card1 and '-6.7 个百分点（1/3人提升）' in card1 and '70% → 80% (+10 个百分点)' in card1

    open_class(c2)
    card2 = p.locator('.inset').filter(has_text='多科共同实考').inner_text()
    print('UI S2', card2.replace('\n', ' | '))
    assert '+3.3 个百分点（2/3人提升）' in card2 and '数学、物理' in card2 and '数学、英语' in card2

    open_class(c3)
    card3 = p.locator('.inset').filter(has_text='微小升降').inner_text()
    print('UI S3', card3.replace('\n', ' | '))
    assert '+0 个百分点' not in card3 and '2/3人提升' in card3 and '70% → 70.04% (+0.04 个百分点)' in card3 and '70% → 70.06% (+0.06 个百分点)' in card3 and '70% → 69.94% (-0.06 个百分点)' in card3
    print('PASS intervention UI and summary for tiny changes')
    browser.close()
