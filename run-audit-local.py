from pathlib import Path
import argparse, concurrent.futures, subprocess, json, time, os
p=Path(__file__).resolve().parent
parser=argparse.ArgumentParser()
parser.add_argument('label');parser.add_argument('tests',nargs='+');parser.add_argument('--jobs',type=int,default=2);parser.add_argument('--timeout',type=int,default=240)
a=parser.parse_args()
out=p.parent.parent/'output'/'ClassLens-004-audit-evidence'/a.label
out.mkdir(parents=True,exist_ok=True)
def run(test):
 f=p/test
 cmd=['python',str(f)] if f.suffix=='.py' else ['node',str(f)]
 start=time.perf_counter()
 try:
  r=subprocess.run(cmd,cwd=p,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=a.timeout,encoding='utf-8',errors='replace',env={**os.environ,'PYTHONIOENCODING':'utf-8'},creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
  txt=r.stdout;code=r.returncode
 except subprocess.TimeoutExpired as e:
  txt=(e.stdout or b'');txt=txt.decode('utf-8','replace') if isinstance(txt,bytes) else txt;txt+='\nTIMEOUT';code=124
 (out/(f.name+'.log')).write_text(txt,encoding='utf-8')
 result={'test':test,'exit':code,'seconds':round(time.perf_counter()-start,2)}
 print(json.dumps(result,ensure_ascii=False),flush=True)
 return result
with concurrent.futures.ThreadPoolExecutor(max_workers=a.jobs) as pool:
 results=list(pool.map(run,a.tests))
(out/'results.json').write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding='utf-8')
print('SUMMARY',sum(r['exit']==0 for r in results),'/',len(results),flush=True)
raise SystemExit(any(r['exit']!=0 for r in results))
