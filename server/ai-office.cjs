'use strict';
// Bounded, read-only OOXML text extraction. Never writes files, executes macros/formulas,
// follows relationships outside the archive, or sends document bytes to a model.
const {inflateRawSync,crc32}=require('node:zlib');
const MAX_FILE=1024*1024,MAX_ENTRIES=256,MAX_DECLARED=16*1024*1024,MAX_XML=3*1024*1024,MAX_READ=6*1024*1024;
const reject=message=>{throw new Error(message)};
const decoder=new TextDecoder('utf-8',{fatal:true});
function checkedText(buf){
 let text;try{text=decoder.decode(buf)}catch{reject('仅支持标准 UTF-8 内容的 Office 文件。')}
 if(/<!\s*(?:DOCTYPE|ENTITY)/i.test(text))reject('文件包含不支持的 XML 实体声明，已拒绝。');
 if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))reject('Office XML 包含无效字符。');
 return text;
}
function zipReader(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<22||bytes.length>MAX_FILE)reject('Office 压缩文件须小于或等于 1 MB，请拆分后重试。');
 let eocd=-1;
 for(let p=bytes.length-22;p>=Math.max(0,bytes.length-65557);p--){
  if(bytes.readUInt32LE(p)===0x06054b50&&p+22+bytes.readUInt16LE(p+20)===bytes.length){eocd=p;break;}
 }
 if(eocd<0)reject('文件不是有效的 Office ZIP 包或已损坏。');
 if(bytes.readUInt16LE(eocd+4)||bytes.readUInt16LE(eocd+6))reject('不支持分卷 ZIP 或加密文档。');
 const n=bytes.readUInt16LE(eocd+10),size=bytes.readUInt32LE(eocd+12),start=bytes.readUInt32LE(eocd+16);
 if(n===0||n>MAX_ENTRIES||bytes.readUInt16LE(eocd+8)!==n||start+size!==eocd)reject('Office ZIP 目录无效或条目过多。');
 const entries=new Map();let p=start,total=0;
 for(let i=0;i<n;i++){
  if(p+46>eocd||bytes.readUInt32LE(p)!==0x02014b50)reject('Office ZIP 中央目录损坏。');
  const flags=bytes.readUInt16LE(p+8),method=bytes.readUInt16LE(p+10),crc=bytes.readUInt32LE(p+16),compressed=bytes.readUInt32LE(p+20),raw=bytes.readUInt32LE(p+24),nl=bytes.readUInt16LE(p+28),el=bytes.readUInt16LE(p+30),cl=bytes.readUInt16LE(p+32),offset=bytes.readUInt32LE(p+42);
  if(p+46+nl+el+cl>eocd||!nl||flags&0x41||![0,8].includes(method)||bytes.readUInt16LE(p+34)!==0)reject('不支持加密、非标准压缩或损坏的 Office 文件。');
  let name;try{name=decoder.decode(bytes.subarray(p+46,p+46+nl))}catch{reject('Office ZIP 文件名编码无效。');}
  if(name.length>256||name.includes('\\')||name.startsWith('/')||name.includes('\0')||name.split('/').some(x=>x==='..'||x==='.')||entries.has(name))reject('Office ZIP 含有不安全或重复的内部路径。');
  if((total+=raw)>MAX_DECLARED||raw>MAX_DECLARED||compressed>MAX_FILE||offset+30>start)reject('Office ZIP 声明的解压体积过大或格式无效。');
  if(bytes.readUInt32LE(offset)!==0x04034b50||bytes.readUInt16LE(offset+8)!==method)reject('Office ZIP 本地文件头无效。');
  const localFlags=bytes.readUInt16LE(offset+6),localNl=bytes.readUInt16LE(offset+26),localEl=bytes.readUInt16LE(offset+28);
  const at=offset+30+localNl+localEl;
  if(localFlags&0x41||at+compressed>start||!bytes.subarray(offset+30,offset+30+localNl).equals(bytes.subarray(p+46,p+46+nl)))reject('Office ZIP 文件头不一致。');
  entries.set(name,{name,raw,compressed,at,method,crc});p+=46+nl+el+cl;
 }
 if(p!==eocd)reject('Office ZIP 目录尾部无效。');
 if([...entries.keys()].some(n=>/(^|\/)vbaProject\.bin$/i.test(n)))reject('不支持含有 VBA 宏的文档，请另存为无宏 DOCX 或 XLSX。');
 let read=0;const cache=new Map();
 return {has:n=>entries.has(n),read(name,required=true){
   if(cache.has(name))return cache.get(name);
   const e=entries.get(name);if(!e){if(required)reject('Office 文件缺少必要内容：'+name);return '';}
   if(e.raw>MAX_XML||(read+=e.raw)>MAX_READ)reject('Office 可解析 XML 体积过大，请拆分后重试。');
   const data=bytes.subarray(e.at,e.at+e.compressed);let raw;
   try{raw=e.method===0?data:inflateRawSync(data,{maxOutputLength:Math.max(e.raw,1)});}catch{reject('Office 压缩内容无法安全解压。');}
   if(raw.length!==e.raw||crc32(raw)!==e.crc)reject('Office 文件内容校验失败。');
   const text=checkedText(raw);cache.set(name,text);return text;
 }};
}
const entityPattern=/&(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g;
function xmlText(v){
 if(/&(?!amp;|lt;|gt;|quot;|apos;|#\d{1,7};|#x[0-9a-fA-F]{1,6};)/.test(v)||v.includes('<'))reject('Office XML 文本含有不支持的实体或嵌套内容。');
 return v.replace(entityPattern,x=>{
  const simple={'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'"};
  if(simple[x]!==undefined)return simple[x];const cp=x.startsWith('&#x')?Number.parseInt(x.slice(3,-1),16):Number.parseInt(x.slice(2,-1),10);
  if(!Number.isInteger(cp)||cp<0||cp>0x10ffff||(cp>=0xd800&&cp<=0xdfff)||cp<32&&![9,10,13].includes(cp))reject('Office XML 数字字符无效。');
  return String.fromCodePoint(cp);
 });
}
// The input has passed cleanWorkbookXml. Query only direct children, not
// same-named descendants such as extension metadata or phonetic annotations.
function directElements(xml,name){
 const result=[];let depth=0,open=null;
 const tags=/<(\/?)([A-Za-z_][\w:.-]*)(?=[\s/>])((?:[^<>"']|"[^"]*"|'[^']*')*?)>/g;
 for(const m of xml.matchAll(tags)){
  const [,closing,qualified,rawAttrs]=m,local=qualified.split(':').at(-1),selfClosing=m[0].endsWith('/>');
  if(closing){if(--depth===0){if(open?.local===name)result.push({attrs:open.attrs,content:xml.slice(open.start,m.index)});open=null;}continue;}
  if(depth===0){
   const item={local,attrs:selfClosing?rawAttrs.slice(0,-1):rawAttrs,start:m.index+m[0].length};
   if(selfClosing){if(local===name)result.push({attrs:item.attrs,content:''});}
   else open=item;
  }
  if(!selfClosing)depth++;
 }
 return result;
}
function oneChild(xml,name,required=false){
 const found=directElements(xml,name);
 if(found.length>1||required&&!found.length)reject('XLSX XML 缺少或重复必要节点：'+name);
 return found[0]?.content||'';
}
function attrs(value){
 const out={};for(const m of value.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)){
  const key=m[1];if(key==='__proto__'||key==='constructor'||key==='prototype'||Object.hasOwn(out,key))reject('Office XML 属性无效。');
  out[key]=xmlText(m[2]??m[3]??'');
 }return out;
}
function richText(xml){const direct=directElements(xml,'t'),runs=directElements(xml,'r');if(direct.length&&runs.length)reject('XLSX 字符串结构无效。');return direct.length?xmlText(oneChild(xml,'t')):runs.map(r=>xmlText(oneChild(r.content,'t'))).join('');}
function singleValue(xml){return xmlText(oneChild(xml,'v'));}
// Word can nest complete paragraphs (e.g. text boxes) inside a paragraph.
// Walk tags in document order, instead of ending the outer paragraph at the
// first closing </w:p>. This also avoids reading fake tags in XML comments.
function docxLines(xml){
 const lines=[],stack=[];let paragraphDepth=0,line='';
 const flush=()=>{if(line.trim())lines.push(line);line='';};
 const tokens=/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[A-Za-z_][\w:.-]*(?:[^<>"']|"[^"]*"|'[^']*')*?>|[^<]+|</g;
 for(const match of xml.matchAll(tokens)){
  const token=match[0];
  if(token.startsWith('<!--')||token.startsWith('<?'))continue;
  if(token.startsWith('<![CDATA[')){if(paragraphDepth&&stack.at(-1)?.local==='t')line+=token.slice(9,-3);continue;}
  if(token[0]!=='<'){if(paragraphDepth&&stack.at(-1)?.local==='t')line+=xmlText(token);continue;}
  const tag=/^<(\/?)([A-Za-z_][\w:.-]*)(?=[\s/>])/.exec(token);
  if(!tag)reject('DOCX 正文 XML 标签无效。');
  const [,closing,name]=tag,local=name.split(':').at(-1),selfClosing=token.endsWith('/>');
  if(closing){
   const previous=stack.pop();if(!previous||previous.name!==name||selfClosing)reject('DOCX 正文 XML 标签不匹配。');
   if(local==='p'){flush();paragraphDepth--;}
   continue;
  }
  if(local==='p'){flush();if(!selfClosing)paragraphDepth++;}
  if(paragraphDepth){if(local==='tab')line+='\t';else if(local==='br'||local==='cr')line+='\n';}
  if(!selfClosing){if(stack.length>=256)reject('DOCX 正文 XML 嵌套过深。');stack.push({name,local});}
 }
 if(stack.length||paragraphDepth)reject('DOCX 正文 XML 未正确结束。');
 flush();return lines;
}
function docx(zip){
 const types=zip.read('[Content_Types].xml');
 if(!types.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'))reject('该文件不是受支持的无宏 DOCX。');
 const lines=docxLines(zip.read('word/document.xml'));
 return {text:lines.join('\n'),summary:'仅提取 DOCX 正文 XML 中的文本和表格文字，可能含格式隐藏文本；不保留图片、布局、页眉页脚、批注，请先预览核对。'};
}
// XLSX extraction uses lightweight element queries. Lexically sanitize XML
// first so comments/processing instructions never appear as real cells and
// CDATA is ordinary character data, not markup. Validate bounded nesting.
function cleanWorkbookXml(xml){
 const pieces=[],stack=[];let roots=0;
 const tokens=/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[A-Za-z_][\w:.-]*(?:[^<>"']|"[^"]*"|'[^']*')*?>|[^<]+|</g;
 for(const match of xml.matchAll(tokens)){
  const token=match[0];
  if(token.startsWith('<!--')||token.startsWith('<?'))continue;
  if(token.startsWith('<![CDATA[')){
   if(!stack.length)reject('XLSX XML 文本位置无效。');
   pieces.push(token.slice(9,-3).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'})[c]));continue;
  }
  if(token[0]!=='<'){if(!stack.length&&token.trim())reject('XLSX XML 文本位置无效。');pieces.push(token);continue;}
  const tag=/^<(\/?)([A-Za-z_][\w:.-]*)(?=[\s/>])/.exec(token);
  if(!tag||token.slice(1).includes('<'))reject('XLSX XML 标签无效。');
  const [,closing,name]=tag,selfClosing=token.endsWith('/>');
  if(closing){if(selfClosing||stack.pop()!==name)reject('XLSX XML 标签不匹配。');}
  else{
   if(!stack.length&&++roots!==1)reject('XLSX XML 根节点无效。');
   if(!selfClosing){if(stack.length>=256)reject('XLSX XML 嵌套过深。');stack.push(name);}
  }
  pieces.push(token);
 }
 if(stack.length||roots!==1)reject('XLSX XML 未正确结束。');
 return pieces.join('');
}
function workbook(zip,strict=false){
 const read=(name,required=true)=>{const xml=zip.read(name,required);return xml?cleanWorkbookXml(xml):xml;};
 const ct=read('[Content_Types].xml');
 if(!ct.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'))reject('该文件不是受支持的无宏 XLSX。');
 const book=oneChild(read('xl/workbook.xml'),'workbook',true),rels=oneChild(read('xl/_rels/workbook.xml.rels'),'Relationships',true),relation=new Map();
 for(const element of directElements(rels,'Relationship')){
  const a=attrs(element.attrs);
  if(a.Id&&a.Target&&a.TargetMode!=='External'&&typeof a.Type==='string'&&a.Type.endsWith('/worksheet')){
   if(relation.has(a.Id))reject('XLSX 工作表链接重复。');relation.set(a.Id,a.Target);
  }
 }
 const sheets=directElements(oneChild(book,'sheets',true),'sheet').map(e=>attrs(e.attrs)),visible=sheets.filter(s=>!s.state||s.state==='visible');
 if(!visible.length)reject('XLSX 没有可读取的可见工作表。');
 const shared=read('xl/sharedStrings.xml',false),strings=shared?directElements(oneChild(shared,'sst',true),'si').map(x=>richText(x.content)):[];
 let hiddenSheets=sheets.length-visible.length,formulaCount=0,cellCount=0,hiddenRows=0,hiddenCells=0;
 const lines=[],result=[];
 for(const sheet of visible){
  const relationAttr=Object.keys(sheet).find(k=>k.endsWith(':id'));const id=sheet['r:id']??sheet[relationAttr];
  // OPC allows the harmless leading relative dot segment. Strip only
  // leading "./" before applying our existing, worksheet-only allowlist;
  // do not resolve traversal, URLs, encoded separators, or archive entry names.
  const rawTarget=relation.get(id),target=typeof rawTarget==='string'?rawTarget.replace(/^(?:\.\/)+/,''):'';
  if(!target||!(/^(?:\/xl\/)?worksheets\/[A-Za-z0-9_.-]+\.xml$/).test(target))reject('XLSX 工作表路径不受支持或使用了外部链接。');
  const path=target.startsWith('/')?target.slice(1):'xl/'+target;
  const xml=oneChild(read(path),'worksheet',true),sheetName=(sheet.name||'未命名').slice(0,160);
  const colRanges=directElements(oneChild(xml,'cols'),'col').map(e=>attrs(e.attrs)).filter(x=>['1','true'].includes(x.hidden)).map(x=>[Number(x.min),Number(x.max)]);
  const colIndex=ref=>{let n=0;for(const ch of String(ref||'').match(/^[A-Z]{1,3}/)?.[0]||'')n=n*26+ch.charCodeAt(0)-64;return n};
  const rows=[],rowNumbers=[];let previousRow=0;const seen=new Set();
  if(strict&&colRanges.length)reject('成绩 XLSX 含隐藏列，请先取消隐藏并核对后另存为值表。');
  lines.push('【工作表：'+sheetName+'】');
  for(const row of directElements(oneChild(xml,'sheetData',true),'row')){
   const rowAttrs=attrs(row.attrs),rowNo=Number(rowAttrs.r);
   if(strict&&(!/^\d+$/.test(rowAttrs.r||'')||!Number.isInteger(rowNo)||rowNo<=previousRow||rowNo>10000))reject('XLSX 行坐标无效、重复、乱序或超出 10000 行。');
   if(strict)previousRow=rowNo;
   if(['1','true'].includes(rowAttrs.hidden)){hiddenRows++;if(strict)reject('成绩 XLSX 含隐藏行，请先取消隐藏并核对后另存为值表。');continue;}
   const cells=[],values=[];let previousCol=0;
   for(const cell of directElements(row.content,'c')){
     const a=attrs(cell.attrs);if(++cellCount>25000)reject('XLSX 单元格过多，请拆分后重试。');
     const col=colIndex(a.r),ref=/^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(a.r||'');
     if(strict&&(!ref||Number(ref[2])!==rowNo||col<=previousCol||col>256||seen.has(a.r)))reject('XLSX 单元格坐标无效、重复、乱序或超出 256 列。');
     if(strict){seen.add(a.r);previousCol=col;}
     if(colRanges.some(([lo,hi])=>lo<=col&&col<=hi)){hiddenCells++;continue;}
     let value='';const formula=directElements(cell.content,'f').length>0;
     if(strict&&formula)reject('成绩 XLSX 含公式；请先复制并另存为纯数值，避免导入过期缓存成绩。');
     if(strict&&a.t==='e')reject('成绩 XLSX 含错误单元格，请在表格中更正后重试。');
     if(a.t==='inlineStr')value=richText(oneChild(cell.content,'is'));
     else if(a.t==='s'){
       const raw=singleValue(cell.content),idx=Number(raw);
       if(!/^\d+$/.test(raw)||!Number.isSafeInteger(idx)||idx<0||idx>=strings.length)reject('XLSX 共享字符串索引无效。');
       value=strings[idx];
     }else{value=singleValue(cell.content);if(a.t==='b')value=value==='1'?'TRUE':value==='0'?'FALSE':value;if(a.t==='e'&&value)value='[错误]'+value;}
     if(strict&&value.length>20000)reject('XLSX 单个单元格文本过长。');
     if(formula){formulaCount++;value=value?'[公式缓存值] '+value:'[公式未计算]';}
     if(value)cells.push((ref?a.r+'：':'')+value);
     if(strict){while(values.length<col-1)values.push('');values.push(value);}
   }
   if(cells.length)lines.push(cells.join('\t'));
   if(strict&&values.some(v=>v!=='')){rows.push(values);rowNumbers.push(rowNo);}
  }
  result.push({name:sheetName,rows,rowNumbers});
 }
 return {sheets:result,hiddenSheets,hiddenRows,hiddenCells,formulaCount,text:lines.join('\n')};
}
function xlsx(zip){
 const w=workbook(zip,false);
 return {text:w.text,summary:'仅提取 '+w.sheets.length+' 张可见工作表的单元格（'+w.hiddenSheets+' 张隐藏表、'+w.hiddenRows+' 个隐藏行及 '+w.hiddenCells+' 个隐藏列单元格未读取）；公式不计算，仅保留已有缓存或标记未计算（'+w.formulaCount+' 个）。日期等格式可能保留原数值。'};
}
// Strict mode for grade upload: preserve sparse column positions and actual row numbers.
// Never evaluate formulas or infer dates/number-format display, and reject hidden rows/cols/error cells.
function extractWorkbook(bytes){
 const w=workbook(zipReader(bytes),true);
 return {sheets:w.sheets,hiddenSheets:w.hiddenSheets,hiddenRows:w.hiddenRows,hiddenCells:w.hiddenCells,formulaCount:w.formulaCount};
}
function extractOffice(bytes,format,maxChars=12000){
 if(!['docx','xlsx'].includes(format)||!Number.isInteger(maxChars)||maxChars<1||maxChars>12000)reject('Office 文件类型或提取长度无效。');
 const zip=zipReader(bytes),result=format==='docx'?docx(zip):xlsx(zip);
 const plain=result.text.trim();if(!plain||format==='xlsx'&&!plain.split('\n').some(s=>!s.startsWith('【工作表：')))reject('未找到可读取的文本，请确认文件不为空且包含真实文字。');
 const totalChars=plain.length;let text=plain.slice(0,maxChars);
 if(/[\uD800-\uDBFF]$/.test(text))text=text.slice(0,-1);
 return {text,totalChars,truncated:totalChars>text.length,summary:result.summary,format};
}
module.exports={extractOffice,extractWorkbook,MAX_FILE};
