
from pathlib import Path
import subprocess,tempfile,re,hashlib,json,sys
root=Path.cwd()
source_files=[p for d in ['public','server','desktop'] for p in (root/d).rglob('*') if p.is_file() and p.suffix.lower() in {'.js','.cjs','.mjs','.css','.svg','.html','.sql','.cs','.ps1','.png','.ico','.jpg','.jpeg','.webp','.gif','.woff','.woff2','.ttf'}]
for p in source_files:
 if p.suffix.lower() in {'.js','.cjs','.mjs'}:
  proc=subprocess.run(['node','--check',str(p)],capture_output=True)
  if proc.returncode:raise RuntimeError(str(p)+proc.stderr.decode('utf-8','replace'))
s=(root/'public/index.html').read_text(encoding='utf-8-sig')
with tempfile.TemporaryDirectory() as td:
 for i,block in enumerate(re.findall(r'<script(?:[^>]*)>(.*?)</script>',s,re.S|re.I)):
  if not block.strip():continue
  p=Path(td)/('inline-%d.js'%i);p.write_text(block,encoding='utf-8')
  proc=subprocess.run(['node','--check',str(p)],capture_output=True)
  if proc.returncode:raise RuntimeError('inline script %d '%i+proc.stderr.decode('utf-8','replace'))
version=json.loads((root/'package.json').read_text(encoding='utf-8-sig'))["version"]
assert ("version:'"+version+"'") in (root/'server/server.cjs').read_text(encoding='utf-8-sig')
digest={str(p.relative_to(root)).replace('\\','/'):hashlib.sha256(p.read_bytes()).hexdigest() for p in source_files}
if len(sys.argv)>1:
 snapshot=Path(sys.argv[1])
 if snapshot.exists():
  before=json.loads(snapshot.read_text(encoding='utf-8'))
  assert before==digest,'Runtime source changed after freeze'
 else:
  snapshot.parent.mkdir(parents=True,exist_ok=True);snapshot.write_text(json.dumps(digest,indent=2),encoding='utf-8')
print('Checked JavaScript syntax and runtime files',len(digest))


