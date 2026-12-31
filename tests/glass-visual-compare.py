"""Create evidence comparison views from actual app screenshots, no UI image fabrication."""
from pathlib import Path
import argparse,html
from PIL import Image,ImageDraw,ImageFont
a=argparse.ArgumentParser();a.add_argument('--output',type=Path,required=True);a.add_argument('--latest-label',choices=['after','revision'],default='after');args=a.parse_args();root=args.output;dest=root/('comparison-latest' if args.latest_label=='revision' else 'comparison');dest.mkdir(exist_ok=True)
items=[
 ('登录','1440x900-light-auth-login.png'),('注册','1440x900-light-auth-register.png'),
 ('工作台','1440x900-light-school-dashboard.png'),('成绩管理','1440x900-light-school-scores.png'),
 ('深色成绩','1440x900-dark-school-scores.png'),('班级分析','1440x900-light-school-class-analysis.png'),
 ('成绩审批','1440x900-light-school-score-approvals.png'),('班级管理员审批','1440x900-light-manager-score-approvals.png'),
 ('成绩弹窗','1440x900-light-manager-score-dialog.png'),('学生档案','1440x900-light-school-students.png'),
 ('账号权限','1440x900-light-school-rbac.png'),('AI 助手','1440x900-light-school-ai-chat.png'),
 ('系统设置','1440x900-light-school-settings.png'),('手机注册','390x844-light-auth-register.png'),
 ('手机成绩','390x844-light-school-scores.png'),('实际成绩表','1440x900-light-school-scores-table.png'),('深色实际成绩表','1440x900-dark-school-scores-table.png'),('手机实际成绩表','390x844-light-school-scores-table.png')]
font_path=Path('C:/Windows/Fonts/msyh.ttc')
font=lambda n:ImageFont.truetype(str(font_path),n) if font_path.exists() else ImageFont.load_default()
links=[]
for n,(title,filename) in enumerate(items,1):
    old=root/'before'/filename;new=root/args.latest_label/filename
    if not old.exists():old=root/'before-table'/filename
    if not old.exists() or not new.exists():continue
    imgs=[Image.open(x).convert('RGB') for x in [old,new]]
    maxw=800 if imgs[0].width>600 else imgs[0].width
    for i,im in enumerate(imgs):
        if im.width>maxw:imgs[i]=im.resize((maxw,round(im.height*maxw/im.width)),Image.Resampling.LANCZOS)
    width=sum(i.width for i in imgs)+54;height=max(i.height for i in imgs)+106
    canvas=Image.new('RGB',(width,height),'#f2f5fa');d=ImageDraw.Draw(canvas)
    d.text((18,10),f'{title} · {filename.split("-")[0]}',fill='#17304b',font=font(24))
    d.text((18,49),'5.1 改造前 · 实际截图',fill='#49647f',font=font(17))
    d.text((imgs[0].width+36,49),'5.2 改造后 · 实际截图',fill='#1b755d',font=font(17))
    canvas.paste(imgs[0],(18,78));canvas.paste(imgs[1],(imgs[0].width+36,78))
    pair=dest/f'{n:02d}-{title}.png';canvas.save(pair,optimize=True)
    links.append((title,filename,pair.name,old.parent.name,new.parent.name))
parts=['<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>班镜 5.2 视觉证据对比</title><style>body{font-family:Microsoft YaHei,system-ui,sans-serif;background:#edf3f9;color:#20374d;margin:clamp(12px,3vw,30px)}main{max-width:1600px;margin:auto}section{margin:0 0 24px;padding:18px;background:#fff;border-radius:16px}figure{margin:0;display:grid;grid-template-columns:1fr 1fr;gap:14px}figure img{width:100%;border:1px solid #cad7e0;border-radius:10px}figcaption{font-size:14px;padding:8px 0 0}a{color:#195fa1}@media(max-width:800px){figure{grid-template-columns:1fr}}</style><main><h1>班镜 ClassLens 5.2 · 视觉前后对比</h1><p>下列图均来自实际运行的旧/新版本，在独立的真实服务和虚构测试数据库中生成；每次使用相同的120个虚构学生、两次考试、720条成绩与审批状态。截图时刻略有差异。没有使用真实学生信息、第三方模型回复或静态假界面。</p><p>点击单图查看完整原始分辨率。主题、字号、布局和操作状态均以实际截图为准。</p>']
for title,filename,pair,old_dir,new_dir in links:
    esc=html.escape(filename,quote=True)
    parts.append(f'<section><h2>{html.escape(title)} · {html.escape(filename.split("-")[0])}</h2><p><a href="{dest.name}/{html.escape(pair,quote=True)}">并排 PNG</a></p><figure><div><a href="{old_dir}/{esc}"><img loading="lazy" src="{old_dir}/{esc}" alt="5.1 改造前"></a><figcaption>5.1 改造前</figcaption></div><div><a href="{new_dir}/{esc}"><img loading="lazy" src="{new_dir}/{esc}" alt="5.2 改造后"></a><figcaption>5.2 改造后</figcaption></div></figure></section>')
parts.append(f'<p><a href="before/visual-report.json">基线测量 JSON</a> · <a href="after/visual-report.json">5.2 全量功能和视觉回归 JSON（卡片调整前）</a> · <a href="{args.latest_label}/visual-report.json">本次卡片版本复测 JSON</a></p></main></html>')
index=root/('视觉前后对比-最终卡片.html' if args.latest_label=='revision' else '视觉前后对比.html')
index.write_text(''.join(parts),encoding='utf8')
print('comparison pairs',len(links),'index',index)
