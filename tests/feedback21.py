from pathlib import Path
import runpy, tempfile, json, os, urllib.parse
from playwright.sync_api import sync_playwright

wd = Path(__file__).resolve().parents[1]
h = runpy.run_path(str(wd / 'tests/audit005-frontend-regression.py'))
server, request = h['server'], h['request']
cl, cl2 = '初一甲班', '初一乙班'
pwd = h['USER_PASSWORD']
with tempfile.TemporaryDirectory(prefix='班镜 R21 测试-') as tmp, server(Path(tmp)) as base, sync_playwright() as pw:
    b = pw.chromium.launch(channel='chrome', headless=True)
    admin = b.new_context(viewport={'width': 1440, 'height': 920}, extra_http_headers={'Origin': base})
    def post(p, d): return request(admin, base, 'POST', p, d)
    def put(p, d): return request(admin, base, 'PUT', p, d)
    def get(p, **q): return request(admin, base, 'GET', p + '?' + urllib.parse.urlencode(q))
    def raw(method, p, d=None):
        r = admin.request.fetch(base + p, method=method, data=d)
        try: j = r.json()
        except Exception: j = r.text()
        return r.status, j
    post('/api/auth/setup', {'username': 'demo_school', 'password': pwd, 'confirmPassword': pwd, 'displayName': '虚构校方', 'organization': '虚构学校', 'gradeName': h['GRADE'], 'classNames': [cl, cl2]})
    post('/api/auth/login', {'username': 'demo_school', 'password': pwd})
    def student(cls, name, no):
        return post('/api/students/roster', {'name': name, 'no': no, 'className': cls})['student']['student_uid']
    uid = student(cl, '程雨桐', '00123')
    uid2 = student(cl2, '孟晴', '00124')
    sa = student(cl, '王小明', '00301')
    sb = student(cl, '王小明', '00302')
    print('uids', uid, uid2, sa, sb, 'same-name distinct', sa != sb)
    def exam(t, day, subs, rows):
        return post('/api/v45/intake/save', {'title': t, 'date': '2026-12-%02d' % day, 'classes': [cl], 'subjects': [{'name': n, 'full': f} for n, f in subs],
            'scores': [{'uid': u, 'subject': s, 'status': 'PRESENT' if v is not None else 'ABSENT', 'score': v} for u, s, v in rows]})['exam']['exam_id']
    checks=[]
    for day,scores in enumerate([{'数学':0},{'数学':None,'英语':88},{'数学':70,'英语':70},{'数学':40,'英语':90},{'数学':85,'英语':85,'语文':70}],1):
        e=exam('报告反馈'+str(day),day,[(s,100) for s in scores],[(uid,s,v) for s,v in scores.items()])
        p=get('/api/students/'+uid,examId=e)
        a={s['subject'] for s in p['strongSubjects']}
        z={s['subject'] for s in p['weakSubjects']}
        report=get('/api/reports/preview',type='study_plan',examId=e,className=cl,studentUid=uid,hideExactScore='false')
        text=' '.join(next(s['paragraphs'] for s in report['sections'] if s.get('heading','').startswith('四、')))
        print(day,a,z,text[:200])
        checks.append(not (a&z) and bool(p['concerns']) and '基础作答规范度保持平稳' not in text)
        if day<=3:checks.append(not a and not z and '优势学科' not in text and '针对「' not in text)
        if day==4:checks.append(a=={'英语'} and z=={'数学'})
        if day==5:checks.append(a=={'数学','英语'} and z=={'语文'})
    assert all(checks),checks
    b.close()
    print('PASS 5 feedback cases: single, zero, missing, ties, multi')
