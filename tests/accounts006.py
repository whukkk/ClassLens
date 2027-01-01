"""Run with python tests/accounts006.py. Uses disposable local databases only."""
import json, os, subprocess, tempfile, time, urllib.request, urllib.error
from pathlib import Path
from contextlib import contextmanager
ROOT=Path(__file__).resolve().parents[1]
PW='School-Demo!8265'
@contextmanager
def service(folder,env=None):
    ready=folder/'port.json'
    ready.unlink(missing_ok=True)
    p=subprocess.Popen(['node',str(ROOT/'server/server.cjs'),'--data-dir',str(folder/'data'),'--ready-file',str(ready),'--port','0'],env={**os.environ, 'CLASSLENS_CODE_URL':'','CLASSLENS_CODE_TOKEN':'',**(env or {})},stdin=subprocess.PIPE,stdout=subprocess.DEVNULL)
    try:
        for _ in range(250):
            if ready.exists():break
            assert p.poll() is None
            time.sleep(.1)
        yield json.loads(ready.read_text())['url'].rstrip('/')
    finally:
        if p.poll() is None:
            p.stdin.write(b'shutdown\n');p.stdin.flush();p.wait(timeout=12)
class Client:
    def __init__(self,url):self.url=url;self.cookie=''
    def call(self,op,data=None,expected=200,method=None):
        path=op if op.startswith('/') else '/api/auth/'+op
        req=urllib.request.Request(self.url+path,None if data is None else json.dumps(data).encode(),headers={'Origin':self.url,'Content-Type':'application/json','Cookie':self.cookie},method=method)
        try:r=urllib.request.urlopen(req,timeout=30)
        except urllib.error.HTTPError as e:r=e
        with r:
            result=json.load(r)
            assert r.status==expected,(op,expected,r.status,result.get('code'))
            if r.headers.get('Set-Cookie'):self.cookie=r.headers['Set-Cookie'].split(';')[0]
            return result
    def login(self,name,pw=PW,status=200):return self.call('login',dict(username=name,password=pw),status)
def account(name,role,**kwargs):return dict(username=name,password=PW,confirmPassword=PW,role_code=role,displayName='测试教师',**kwargs)
def setup(c):return c.call('setup',account('school06','school_admin',organization='虚构学校',gradeName='初一',classNames=['甲班','乙班']))
def school(url):
    root=Client(url);guest=Client(url);setup(root)
    teacher=account('math06','subject_teacher',allowed_classes=['甲班'],allowed_subjects=['数学'],contact='13900000001')
    manager=account('room06','homeroom_teacher',allowed_classes=['甲班'],contact='room@example.org')
    for body in (teacher,manager):guest.call('register',body,400)
    g=account('lead06','grade_lead',allowed_grades=['初一'],contact='Lead@example.org')
    pending=guest.call('register',g)
    guest.login('lead@example.org',status=403)
    root.call('users/'+pending['user_id'],{'status':'enabled'},method='PUT')
    guest.login('LEAD@example.org')
    for body in (teacher,manager):
        created=root.call('users',body)['user']
        other=Client(url);other.login(body['contact'])
        root.call('users/'+created['user_id'],{'status':'disabled'},method='PUT')
        assert not other.call('status')['authenticated']
        other.login(body['username'],status=403)
        root.call('users/'+created['user_id'],{'status':'enabled'},method='PUT')
        other.login(body['username'])
    root.call('users',dict(teacher,username='extra06'),409)
    root.call('users',dict(teacher,username='13900000001',contact='guest@example.org'),409)
    guest.call('password',dict(currentPassword=PW,newPassword='NewGrade!357',confirmPassword='NewGrade!357'))
    guest.login('lead06','NewGrade!357')
    print('PASS public roles, login aliases, approval, staff lifecycle, conflicts and password change',flush=True)
def offline_check(home):
    with service(home) as url:
        local=Client(url)
        local.call('offline',{})
        s=local.call('status')
        assert s['offline'] and s['authenticated']
        ident=s['user']['user_id']
        assert local.call('/api/bootstrap')
        local.call('users',None,403)
        local.call('/api/ai/profiles',None,403)
        local.call('preferences',dict(key='density',value='compact',expectedUserId=ident),method='PUT')
        local.call('logout',{})
        assert local.call('status')['needsSetup']
        setup(local)
        local.call('logout',{})
    with service(home) as url:
        local=Client(url);school=Client(url);school.login('school06')
        local.call('offline',{})
        assert local.call('status')['user']['user_id']==ident
        assert 'compact' in str(local.call('preferences'))
        assert '虚构学校' not in str(local.call('/api/bootstrap'))
        assert '虚构学校' in str(school.call('/api/bootstrap'))
        assert 'compact' not in str(school.call('preferences'))
        local.call('logout',{})
        assert not local.call('status')['authenticated']
        print('PASS offline before setup, independent storage, simultaneous school, restart and exit')
def recovery_check(home):
    addr='lead@example.org'
    with service(home) as url:
        c=Client(url)
        assert c.call('code',dict(contact=addr),409)['code']=='DELIVERY_UNAVAILABLE'
    # Only in the isolated test process, replace transport at its public boundary.
    hook=home/'test-delivery.cjs'
    hook.write_text("""global.fetch=async (url,opts)=>{
        if(String(url)!=='https://test.invalid/code'||opts.redirect!=='error')throw Error('unexpected destination');
        require('fs').writeFileSync(process.env.OUTBOX,opts.body);
        return {ok:true};
    }""")
    box=home/'out.json'
    with service(home,dict(CLASSLENS_CODE_URL='https://test.invalid/code',CLASSLENS_CODE_TOKEN='local-only',OUTBOX=str(box),NODE_OPTIONS='--require="'+hook.as_posix()+'"')) as url:
        c=Client(url);g=Client(url)
        c.login('lead06','NewGrade!357')
        assert not c.call('contact')['verified']
        g.call('code',dict(contact=addr));assert not box.exists()
        c.call('code',dict(purpose='bind',contact=addr,currentPassword='NewGrade!357'))
        item=json.loads(box.read_text())
        assert item['channel']=='email' and item['to']==addr
        c.call('contact',dict(contact=addr,code=item['code'],currentPassword='NewGrade!357'))
        assert c.call('contact')['verified']
        g.call('code',dict(contact=addr))
        code=json.loads(box.read_text())['code']
        reset=dict(contact=addr,code=code,newPassword='SecureClass!708',confirmPassword='SecureClass!708')
        g.call('reset',dict(reset,code='wrong'),400)
        g.call('reset',reset)
        assert not c.call('status')['authenticated']
        g.call('reset',reset,400)
        g.login('lead06','NewGrade!357',401)
        g.login(addr,'SecureClass!708')
        phone='13900000001'
        c.login(phone)
        c.call('code',dict(purpose='bind',contact=phone,currentPassword=PW))
        item=json.loads(box.read_text());assert item['channel']=='sms'
        c.call('contact',dict(contact=phone,code=item['code'],currentPassword=PW))
        c.call('logout',{})
        c.call('code',dict(contact=phone))
        c.call('reset',dict(reset,contact=phone,code=json.loads(box.read_text())['code']))
        c.login(phone,'SecureClass!708')
        print('PASS unconfigured service, verified contacts, email/SMS test delivery, reset, session invalidation and single use')
def main():
    with tempfile.TemporaryDirectory() as f:offline_check(Path(f))
    with tempfile.TemporaryDirectory() as f:
        home=Path(f)
        with service(home) as url:school(url)
        with service(home) as url:Client(url).login('13900000001')
        print('PASS restart')
        recovery_check(home)
if __name__=='__main__':main()
