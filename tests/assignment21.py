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
    path='/api/teaching/assignments'
    obj=dict(class_name=cl,subject='数学',title='基础测验练习',tier_type='基础巩固',completion_note='已收齐')
    rec=post(path,obj)['assignment']
    route=path+'/'+rec['assignment_id']
    updated=put(route,dict(tier_type='重点提升'))['assignment']
    print('changed tier',rec['tier_type'],'=>',updated['tier_type'])
    assert updated['tier_type']=='重点提升' and updated['completion_note']=='已收齐'
    for invalid in ('未定义类型', '',None):
        assert raw('PUT',route,{'tier_type':invalid})[0]==400
        assert raw('POST',path,dict(obj,tier_type=invalid))[0]==400
    assert raw('PUT',route,{'class_name':cl2})[0]==400
    put(route,dict(completion_note='已批改'))
    row=next(a for a in get(path)['assignments'] if a['assignment_id']==rec['assignment_id'])
    assert row['tier_type']=='重点提升' and row['completion_note']=='已批改' and row['class_name']==cl
    b.close()
    print('PASS tier edit, six invalid values, class, completion and readback')
