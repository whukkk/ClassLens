from pathlib import Path
import runpy, tempfile, json, os, urllib.parse
from playwright.sync_api import sync_playwright

wd = Path(__file__).resolve().parents[1]
out = wd / 'tests'
os.environ['PATH'] = str(wd / 'runtime') + os.pathsep + os.environ['PATH']
h = runpy.run_path(str(wd / 'tests/audit005-frontend-regression.py'))
server, request = h['server'], h['request']
server.__wrapped__.__globals__['ROOT'] = wd
cl, cl2 = '初一甲班', '初一乙班'
pwd = h['USER_PASSWORD']

with tempfile.TemporaryDirectory(prefix='班镜 probe23-') as tmp, server(Path(tmp)) as base, sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome', headless=True)
    admin = browser.new_context(viewport={'width': 1440, 'height': 920}, extra_http_headers={'Origin': base})

    def post(p, d):
        return request(admin, base, 'POST', p, d)

    def put(p, d):
        return request(admin, base, 'PUT', p, d)

    def get(p, **q):
        return request(admin, base, 'GET', p + '?' + urllib.parse.urlencode(q))

    def raw(method, p, d=None):
        r = admin.request.fetch(base + p, method=method, data=d)
        try:
            return r.status, r.json()
        except Exception:
            return r.status, r.text()

    post('/api/auth/setup', {
        'username': 'demo_school', 'password': pwd, 'confirmPassword': pwd,
        'displayName': '虚构校方', 'organization': '虚构学校', 'gradeName': h['GRADE'],
        'classNames': [cl, cl2],
    })
    post('/api/auth/login', {'username': 'demo_school', 'password': pwd})

    def plan(title, full, completed=0, cls=cl, sub='数学'):
        return post('/api/teaching/plans', {
            'class_name': cls, 'subject': sub, 'unit_title': title,
            'textbook_version': '虚构教材', 'planned_hours': full,
            'completed_hours': completed, 'objectives': '虚构目标', 'key_points': '虚构重难点',
        })['plan']

    def read_plan(pid, cls=cl):
        return next(x for x in get('/api/teaching/plans', className=cls)['plans'] if x['plan_id'] == pid)

    # S1：2/2 完课后追加课时，状态应由 COMPLETED 回到 IN_PROGRESS，进度仍可继续。
    p1 = plan('完课后追加', 2, 2)
    print('S1 create', p1['planned_hours'], p1['completed_hours'], p1['status'], p1['revision'])
    assert (p1['planned_hours'], p1['completed_hours'], p1['status']) == (2, 2, 'COMPLETED')
    s, ext = raw('PUT', '/api/teaching/plans/' + p1['plan_id'], {'planned_hours': 3, 'expectedRevision': p1['revision']})
    print('S1 extend', s, ext)
    assert s == 200 and ext['plan']['planned_hours'] == 3 and ext['plan']['completed_hours'] == 2 and ext['plan']['status'] == 'IN_PROGRESS'
    p1b = read_plan(p1['plan_id'])
    assert p1b['planned_hours'] == 3 and p1b['status'] == 'IN_PROGRESS' and p1b['revision'] != p1['revision']
    s, adv = raw('PUT', '/api/teaching/plans/' + p1['plan_id'], {'completed_hours': 3, 'expectedRevision': p1b['revision']})
    print('S1 finish again', s, adv)
    assert s == 200 and adv['plan']['completed_hours'] == 3 and adv['plan']['status'] == 'COMPLETED'
    s, over = raw('PUT', '/api/teaching/plans/' + p1['plan_id'], {'completed_hours': 4})
    print('S1 over', s, over)
    assert s == 400

    # S2：计划 3 已完成 1，修改为 2；再改为 1 使完成=计划，应允许并变为 COMPLETED。
    p2 = plan('修改总课时', 3, 1)
    s, down = raw('PUT', '/api/teaching/plans/' + p2['plan_id'], {'planned_hours': 2, 'expectedRevision': p2['revision']})
    print('S2 down', s, down)
    assert s == 200 and down['plan']['planned_hours'] == 2 and down['plan']['completed_hours'] == 1 and down['plan']['status'] == 'IN_PROGRESS'
    s, shrink_to_done = raw('PUT', '/api/teaching/plans/' + p2['plan_id'], {'planned_hours': 1, 'expectedRevision': down['plan']['revision']})
    print('S2 shrink to done', s, shrink_to_done)
    assert s == 200 and shrink_to_done['plan']['planned_hours'] == 1 and shrink_to_done['plan']['status'] == 'COMPLETED'
    p2b = read_plan(p2['plan_id'])
    assert p2b['planned_hours'] == 1 and p2b['completed_hours'] == 1 and p2b['status'] == 'COMPLETED'

    # S2b：计划 3 已完成 2，缩到 1 会完成>计划，必须拒绝并保持原值。
    p2b_plan = plan('缩到低于完成', 3, 2)
    s, below = raw('PUT', '/api/teaching/plans/' + p2b_plan['plan_id'], {'planned_hours': 1, 'expectedRevision': p2b_plan['revision']})
    print('S2b below completed', s, below)
    assert s == 400
    still = read_plan(p2b_plan['plan_id'])
    assert still['planned_hours'] == 3 and still['completed_hours'] == 2 and still['status'] != 'COMPLETED'

    # S3：完成到顶后，直接设 completed 超计划须拒绝；完成/计划均不受 update 层 floor 放过小数。
    p3 = plan('到顶校验', 2, 1)
    s, one = raw('PUT', '/api/teaching/plans/' + p3['plan_id'], {'completed_hours': 2, 'expectedRevision': p3['revision']})
    print('S3 finish', s, one)
    assert s == 200 and one['plan']['status'] == 'COMPLETED'
    s, bad2 = raw('PUT', '/api/teaching/plans/' + p3['plan_id'], {'completed_hours': 3})
    s2, bad3 = raw('PUT', '/api/teaching/plans/' + p3['plan_id'], {'planned_hours': 1})
    print('S3 over', s, bad2, '| shrink below', s2, bad3)
    assert s == 400 and s2 == 400
    p3b = read_plan(p3['plan_id'])
    assert p3b['completed_hours'] == 2 and p3b['planned_hours'] == 2 and p3b['status'] == 'COMPLETED'

    # S4：反思回读、空白裁剪、清空、编辑计划中的反思字段。
    p4 = plan('反思回读', 2, 0)
    s, ref = raw('PUT', '/api/teaching/plans/' + p4['plan_id'], {'reflection': '  虚构反思一：先讲评错题  ', 'expectedRevision': p4['revision']})
    print('S4 reflection', s, ref)
    assert s == 200 and ref['plan']['reflection'] == '虚构反思一：先讲评错题'
    assert read_plan(p4['plan_id'])['reflection'] == '虚构反思一：先讲评错题'
    s, ref2 = raw('PUT', '/api/teaching/plans/' + p4['plan_id'], {'reflection': '虚构反思二：追加练习', 'planned_hours': 4, 'expectedRevision': ref['plan']['revision']})
    print('S4 reflection+edit', s, ref2)
    assert s == 200 and ref2['plan']['reflection'] == '虚构反思二：追加练习' and ref2['plan']['planned_hours'] == 4
    s, ref3 = raw('PUT', '/api/teaching/plans/' + p4['plan_id'], {'reflection': '', 'expectedRevision': ref2['plan']['revision']})
    assert s == 200 and ref3['plan']['reflection'] == ''

    # S5：并发版本冲突：旧 revision 被拒绝，不能覆盖新状态。
    p5 = plan('版本冲突', 2, 0)
    stale = p5['revision']
    s1, ok1 = raw('PUT', '/api/teaching/plans/' + p5['plan_id'], {'completed_hours': 1, 'expectedRevision': stale})
    s2, conflict = raw('PUT', '/api/teaching/plans/' + p5['plan_id'], {'completed_hours': 2, 'expectedRevision': stale})
    print('S5 conflict', s1, ok1['plan']['completed_hours'], s2, conflict)
    assert s1 == 200 and s2 == 409
    assert read_plan(p5['plan_id'])['completed_hours'] == 1

    # 真实页面：新建、+1、到顶禁用、顺延后恢复+1、停用确认、反思表单回读、修改计划回读。
    page = admin.new_page()
    page.set_default_timeout(20000)
    page.goto(base)
    page.locator('body.cl-authenticated.cl-workspace-ready').wait_for()
    page.evaluate("async (c) => { await window.app.setActiveClass(c); await window.app.navigate('teaching'); }", cl)
    page.locator('#pln-unit').wait_for()

    page.locator('#pln-unit').fill('页面计划')
    page.locator('#pln-hrs').fill('2')
    page.locator('#pln-book').fill('虚构教材')
    page.locator('#pln-obj').fill('虚构目标')
    page.locator('#pln-kp').fill('虚构重难点')
    page.get_by_role('button', name='保存教学计划', exact=True).click()
    page.locator('.inset').filter(has_text='页面计划').filter(has_text='已完成 0 / 2 课时').wait_for()
    card = page.locator('.inset').filter(has_text='页面计划').first
    assert '已完成 0 / 2 课时' in card.inner_text()

    card.get_by_role('button', name='完成 +1 课时').click()
    page.locator('.inset').filter(has_text='页面计划').filter(has_text='已完成 1 / 2 课时').wait_for()
    card = page.locator('.inset').filter(has_text='页面计划').first
    card.get_by_role('button', name='完成 +1 课时').click()
    page.locator('.inset').filter(has_text='页面计划').filter(has_text='已完成 2 / 2 课时').wait_for()
    card = page.locator('.inset').filter(has_text='页面计划').first
    print('UI at top', card.inner_text().replace('\n', ' | '))
    assert card.get_by_role('button', name='已完成全部课时').is_disabled()

    card.get_by_role('button', name='顺延 +1 课时').click()
    page.locator('.inset').filter(has_text='页面计划').filter(has_text='已完成 2 / 3 课时').wait_for()
    card = page.locator('.inset').filter(has_text='页面计划').first
    print('UI after extend', card.inner_text().replace('\n', ' | '))
    assert card.get_by_role('button', name='完成 +1 课时').is_enabled()

    card.get_by_role('button', name='完成 +1 课时').click()
    page.locator('.inset').filter(has_text='页面计划').filter(has_text='已完成 3 / 3 课时').wait_for()
    card = page.locator('.inset').filter(has_text='页面计划').first
    assert card.get_by_role('button', name='已完成全部课时').is_disabled()

    card.get_by_role('button', name='写教学反思').click()
    page.locator('dialog').last.wait_for()
    page.locator('dialog').last.locator('textarea').fill('页面反思回读')
    page.locator('dialog').last.get_by_role('button', name='保存').click()
    page.locator('.inset').filter(has_text='页面计划').filter(has_text='反思：页面反思回读').wait_for()
    card = page.locator('.inset').filter(has_text='页面计划').first
    print('UI reflection', card.inner_text().replace('\n', ' | '))
    assert '反思：页面反思回读' in card.inner_text() and card.get_by_role('button', name='修改教学反思').is_visible()

    card.get_by_role('button', name='修改计划').click()
    page.locator('dialog').last.wait_for()
    # 修改计划表单：预计课时输入框定位；改 3 -> 4 并回读。
    page.locator('dialog').last.locator('input[type=number]').fill('4')
    page.locator('dialog').last.get_by_role('button', name='保存').click()
    page.locator('.inset').filter(has_text='页面计划').filter(has_text='已完成 3 / 4 课时').wait_for()
    card = page.locator('.inset').filter(has_text='页面计划').first
    print('UI edit planned', card.inner_text().replace('\n', ' | '))
    assert '已完成 3 / 4 课时' in card.inner_text() and '反思：页面反思回读' in card.inner_text() and card.get_by_role('button', name='完成 +1 课时').is_enabled()

    print('PASS S1 finish+extend; S2 shrink guard; S3 to-top guard; S4 reflection readback; S5 revision conflict; UI create/step/extend/disable/reflection/edit')
    browser.close()
