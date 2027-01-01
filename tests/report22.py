from pathlib import Path
import runpy, tempfile, json, os, urllib.parse
from playwright.sync_api import sync_playwright

wd = Path(__file__).resolve().parents[1]
h = runpy.run_path(str(wd / 'tests/audit005-frontend-regression.py'))
server, request = h['server'], h['request']
cl, cl2 = '初一甲班', '初一乙班'
pwd = h['USER_PASSWORD']
with tempfile.TemporaryDirectory(prefix='班镜 R22 测试-') as tmp, server(Path(tmp)) as base, sync_playwright() as pw:
    b = pw.chromium.launch(channel='chrome', headless=True)
    admin = b.new_context(viewport={'width': 1440, 'height': 920}, extra_http_headers={'Origin': base})
    def post(p, d): return request(admin, base, 'POST', p, d)
    def get(p, **q): return request(admin, base, 'GET', p + '?' + urllib.parse.urlencode(q))
    post('/api/auth/setup', {'username': 'demo_school', 'password': pwd, 'confirmPassword': pwd, 'displayName': '虚构校方', 'organization': '虚构学校', 'gradeName': h['GRADE'], 'classNames': [cl, cl2]})
    post('/api/auth/login', {'username': 'demo_school', 'password': pwd})
    def student(cls, name, no):
        return post('/api/students/roster', {'name': name, 'no': no, 'className': cls})['student']['student_uid']
    s1 = student(cl, '程雨桐', '00123')
    s2 = student(cl, '苏星星', '00125')
    def exam(t, day, subs, rows):
        return post('/api/v45/intake/save', {'title': t, 'date': '2026-12-%02d' % day, 'classes': [cl],
            'subjects': [{'name': n, 'full': f} for n, f in subs],
            'scores': [{'uid': u, 'subject': s, 'status': 'PRESENT' if v is not None else 'ABSENT', 'score': v} for u, s, v in rows]})['exam']['exam_id']
    # A: 某科全部缺考 + 某科未录入
    ea = exam('全缺考与未录入', 1, [('数学', 100), ('英语', 100)], [(s1, '数学', None), (s2, '数学', None)])
    # B: 数学全员满分且小题零失分
    eb = exam('全员满分零失分', 2, [('数学', 100)], [(s1, '数学', 100), (s2, '数学', 100)])
    post('/api/v45/intake/questions', {'examId': eb, 'items': [
        dict(uid=s1, subject='数学', questionNo='1', questionType='选择题', knowledgePoint='有理数', score=50, fullScore=50),
        dict(uid=s1, subject='数学', questionNo='2', questionType='选择题', knowledgePoint='整式', score=50, fullScore=50),
        dict(uid=s2, subject='数学', questionNo='1', questionType='选择题', knowledgePoint='有理数', score=50, fullScore=50),
        dict(uid=s2, subject='数学', questionNo='2', questionType='选择题', knowledgePoint='整式', score=50, fullScore=50)]})
    # C: 数学实考零分 + 英语全部缺考
    ec = exam('数学零分英语全缺', 3, [('数学', 100), ('英语', 100)], [(s1, '数学', 0), (s2, '数学', 0), (s1, '英语', None), (s2, '英语', None)])
    import io,zipfile
    failures=[]
    for e in (ea,eb,ec):
        for typ in ('parent_meeting','teaching_plan'):
            q=dict(type=typ,examId=e,className=cl)
            data=get('/api/reports/preview',**q)
            contents={'preview':json.dumps(data['sections'],ensure_ascii=False)}
            for fmt in ('csv','html','xlsx','docx'):
                res=admin.request.get(base+'/api/reports/export?'+urllib.parse.urlencode(dict(q,format=fmt)))
                assert res.ok
                if fmt in ('xlsx','docx'):
                    with zipfile.ZipFile(io.BytesIO(res.body())) as z:
                        contents[fmt]=''.join(z.read(n).decode('utf8') for n in z.namelist() if n.endswith('.xml'))
                else:contents[fmt]=res.body().decode('utf-8-sig')
            for fmt,t in contents.items():
                if e==ea:ok='优先强化学科' not in t and '共性错题' not in t and ('暂无' in t or '没有有效' in t)
                elif e==eb:ok='优先强化学科' not in t and '实际共性错题' not in t and '结合卷面共性错题' not in t and '核对重点学科失分' not in t and ('满分' in t or '100%' in t or '无失分' in t or '没有失分' in t)
                else:ok='数学' in t and '0%' in t and '优先强化学科：英语' not in t
                if not ok:failures.append((e==ea,e==eb,typ,fmt))
            print(typ, data['sections'][0]['paragraphs'][:3])
    b.close()
    assert not failures,failures
    print('PASS 30 report variants, missing, full and zero')
