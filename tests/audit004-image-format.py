"""Format compatibility checks for real generated wallpaper containers, not a browser decoder."""
import base64, io, json, subprocess
from pathlib import Path
from PIL import Image
root=Path(__file__).resolve().parent.parent
fixtures=[]
for fmt,kind in [('PNG','png'),('JPEG','jpeg'),('GIF','gif'),('WEBP','webp')]:
    im=Image.new('RGB',(32,24),(70,100,140))
    buf=io.BytesIO(); im.save(buf,format=fmt)
    fixtures.append([kind,'data:image/'+kind+';base64,'+base64.b64encode(buf.getvalue()).decode()])
for fmt,kind in [('GIF','gif'),('WEBP','webp')]:
    im=Image.new('RGB',(32,24),(70,100,140)); second=Image.new('RGB',(32,24),(140,70,100))
    buf=io.BytesIO(); im.save(buf,format=fmt,save_all=True,append_images=[second],duration=80,loop=0)
    fixtures.append([kind+' animated','data:image/'+kind+';base64,'+base64.b64encode(buf.getvalue()).decode()])
script=r'''const assert=require('node:assert/strict'); const fs=require('node:fs'); const {validatePreference}=require('./server/preferences.cjs');
for(const [name,wall] of JSON.parse(fs.readFileSync(0,'utf8'))){const value=validatePreference('appearance',{theme:'dark',wallKind:'custom',wall});assert.equal(value.wall,wall);console.log('PASS valid '+name)}'''
r=subprocess.run(['node','-e',script],cwd=root,input=json.dumps(fixtures),encoding='utf-8',capture_output=True)
print(r.stdout,end=''); print(r.stderr,end='')
assert r.returncode==0, f'wallpaper format tests failed: {r.returncode}'
