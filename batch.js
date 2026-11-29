/* Read ordinary .xlsx workbooks without transmitting any visitor data. */
const required=["数据集名称","资源编号","资源名称","来源单位","来源凭据"];
const optional=["资源类型","藏品标识","年代","材质","内容描述","使用范围","权利依据","图像文件","参考SHA256"];
const ignoredSheets=new Set(["填写说明","字段说明","说明","示例说明"]);
const aliases=new Map([["藏品名称","资源名称"],["馆藏号","藏品标识"],["所属机构","来源单位"],["来源链接","来源凭据"],["参考SHA-256","参考SHA256"]]);
const enc=new TextEncoder();
const json=obj=>JSON.stringify(obj,null,2)+"\n";
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)), b=>b.toString(16).padStart(2,"0")).join("");
const names=(node,tag)=>Array.from(node.getElementsByTagNameNS("*",tag));
const cleanPath=name=>name.replace(/[\\/:*?"<>|\u0000-\u001f]/g,"_").replace(/^[. ]+|[. ]+$/g,"").slice(0,70)||"数据集";
function csv(rows,keys){
  const quote=v=>{let s=String(v??"");if(/^[\s]*[=+@\-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
  return "\uFEFF"+[keys,...rows.map(row=>keys.map(k=>row[k]))].map(r=>r.map(quote).join(",")).join("\r\n")+"\r\n";
}
function checkContainer(bytes){
  const view=new DataView(bytes);let end=bytes.byteLength-22;
  for(;end>=Math.max(0,bytes.byteLength-65557);end--)if(view.getUint32(end,true)===0x06054b50)break;
  if(end<0||view.getUint32(end,true)!==0x06054b50)throw Error("无法识别 XLSX 压缩结构");
  const count=view.getUint16(end+10,true);let cursor=view.getUint32(end+16,true), total=0;
  if(count>3000)throw Error("工作簿内部文件过多，请另存为仅含数据的 .xlsx");
  for(let i=0;i<count;i++){
    if(cursor+46>bytes.byteLength||view.getUint32(cursor,true)!==0x02014b50)throw Error("工作簿目录损坏");
    total+=view.getUint32(cursor+24,true);
    if(total>64*1024*1024)throw Error("单个工作簿展开后超过 64 MiB，请拆分");
    cursor+=46+view.getUint16(cursor+28,true)+view.getUint16(cursor+30,true)+view.getUint16(cursor+32,true);
  }
}
async function xml(zip,path){
  const file=zip.file(path);
  if(!file)throw Error("工作簿缺少 "+path);
  const text=await file.async("string");
  if(/<!DOCTYPE/i.test(text))throw Error("工作簿含有不支持的 XML 文档声明");
  const doc=new DOMParser().parseFromString(text,"application/xml");
  if(doc.getElementsByTagName("parsererror").length)throw Error("工作表 XML 损坏");
  return doc;
}
function readCell(cell,strings,formats,excel1904){
  if(names(cell,"f").length)throw Error("含公式，请复制并粘贴为值");
  const type=cell.getAttribute("t"), value=names(cell,"v")[0]?.textContent??"";
  if(type==="inlineStr")return names(cell,"t").map(t=>t.textContent).join("");
  if(type==="s"){if(strings[Number(value)]==null)throw Error("字符串索引无效");return strings[Number(value)];}
  if(type==="e")throw Error("含 Excel 错误值");
  if(type==="b")return value==="1"?"TRUE":"FALSE";
  const fmt=formats[Number(cell.getAttribute("s")||0)]||"";
  if(value!==""&&(!type||type==="n")){
    if(/^0+$/.test(fmt)&&/^\d+$/.test(value))return value.padStart(fmt.length,"0");
    if(fmt==="__date__"||(/[ymd]/i.test(fmt.replace(/"[^"]*"|\\./g,""))&&!fmt.includes("[Red]"))){
      const v=Number(value);
      if(Number.isFinite(v)&&v>=0&&v<2958466){
        const days=excel1904?v:v-(v>=60?1:0);
        const date=new Date((excel1904?Date.UTC(1904,0,1):Date.UTC(1899,11,31))+Math.round(days*86400000));
        return date.toISOString().slice(0,Number.isInteger(v)?10:19).replace("T"," ");
      }
    }
  }
  return value;
}
async function readBook(file,result){
  const bytes=await file.arrayBuffer();
  checkContainer(bytes);
  const bookHash=await digest(bytes), zip=await JSZip.loadAsync(bytes);
  const book=await xml(zip,"xl/workbook.xml"),rels=await xml(zip,"xl/_rels/workbook.xml.rels");
  const targets=new Map(names(rels,"Relationship").filter(r=>r.getAttribute("TargetMode")!=="External").map(r=>[r.getAttribute("Id"),r.getAttribute("Target")]));
  const strings=zip.file("xl/sharedStrings.xml")?names(await xml(zip,"xl/sharedStrings.xml"),"si").map(si=>names(si,"t").map(t=>t.textContent).join("")):[];
  const excel1904=["true","1"].includes(names(book,"workbookPr")[0]?.getAttribute("date1904"));
  const formats=[];
  if(zip.file("xl/styles.xml")){
    const styles=await xml(zip,"xl/styles.xml");
    const custom=new Map(names(styles,"numFmt").map(f=>[f.getAttribute("numFmtId"),f.getAttribute("formatCode")]));
    const fmtRoot=names(styles,"cellXfs")[0];
    if(fmtRoot)for(const xf of names(fmtRoot,"xf")){
      const id=xf.getAttribute("numFmtId");formats.push(custom.get(id)||([14,15,16,17,22].includes(Number(id))?"__date__":""));
    }
  }
  let added=0;
  for(const sh of names(book,"sheet")){
    const sheet=sh.getAttribute("name");
    if(ignoredSheets.has(sheet)||["hidden","veryHidden"].includes(sh.getAttribute("state")))continue;
    const target=targets.get(sh.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id")||sh.getAttribute("r:id"));
    if(!target)throw Error(sheet+"：工作表关系缺失");
    const member=new URL(target,"https://workbook.invalid/xl/").pathname.slice(1);
    const doc=await xml(zip,member), rows=names(doc,"row");
    let headers=null, rowCount=0;
    for(const row of rows){
      const rowNo=row.getAttribute("r")||String(rowCount+1);
      const pos=file.name+" / "+sheet+" / 第 "+rowNo+" 行";
      const vals=[];
      for(const cell of Array.from(row.children).filter(c=>c.localName==="c")){
        const letters=(cell.getAttribute("r")||"").match(/^[A-Z]+/)?.[0];
        const col=letters?Array.from(letters).reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1:vals.length;
        let val;
        try{val=readCell(cell,strings,formats,excel1904).trim();}catch(e){throw Error(pos+"，"+(letters||"")+" 列："+e.message);}
        if(!val)continue;
        if(val.length>12000||col>=100)throw Error(pos+"：超过 100 列或单元格超过 12000 字");
        vals[col]=val;
      }
      if(!vals.some(Boolean))continue;
      if(!headers){
        if(rowNo!=="1")throw Error(pos+"：请把表头放在第一行");
        headers=vals.map(v=>aliases.get(v)||v);
        const missing=required.filter(v=>!headers.includes(v));
        if(missing.length)throw Error(pos+"：表头缺少 "+missing.join("、"));
        if(new Set(headers.filter(Boolean)).size!==headers.filter(Boolean).length)throw Error(pos+"：表头含重复名称");
        continue;
      }
      const data=Object.create(null);
      vals.forEach((v,i)=>{if(!headers[i])throw Error(pos+"：有数据的列缺少表头");});
      headers.forEach((h,i)=>{if(h)data[h]=vals[i]||"";});
      const missing=required.filter(h=>!data[h]);
      if(missing.length)throw Error(pos+"：请填写 "+missing.join("、"));
      if(data["参考SHA256"]&&!/^[a-f\d]{64}$/i.test(data["参考SHA256"]))throw Error(pos+"：参考 SHA-256 应为 64 位十六进制字符");
      const group=data["数据集名称"], code=data["资源编号"];
      if(!result.groups.has(group))result.groups.set(group,{rows:[],ids:new Map()});
      const pack=result.groups.get(group);
      if(pack.ids.has(code))throw Error(pos+"：编号 "+code+" 在本组重复，首次见 "+pack.ids.get(code));
      pack.ids.set(code,pos);
      pack.rows.push({data,source:{工作簿:file.name,工作表:sheet,行号:Number(rowNo),工作簿SHA256:bookHash},pos});
      added++;rowCount++;
      if(++result.count>10000)throw Error("本批超过 10000 条，请分批上传");
    }
  }
  if(!added)throw Error("没有数据行。空白模板请先从第二行填写");
}
async function processed(file){
  if(!/\.(jpe?g|png|webp)$/i.test(file.name))throw Error("图像仅支持 JPG、PNG、WebP");
  const source=await file.arrayBuffer(), inputHash=await digest(source);
  const blob=new Blob([source],{type:file.type});
  let img;
  if(typeof createImageBitmap==="function") img=await createImageBitmap(blob);
  else{
    const url=URL.createObjectURL(blob);try{img=new Image();img.src=url;await img.decode();}finally{URL.revokeObjectURL(url);}
  }
  try{
    if(img.width*img.height>40000000)throw Error("图像超过 4000 万像素");
    async function jpg(size){
      const scale=Math.min(1,size/Math.max(img.width,img.height));
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));
      const ctx=canvas.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
      const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",0.86));
      if(!jpeg)throw Error("浏览器无法编码该图像");
      return new Uint8Array(await jpeg.arrayBuffer());
    }
    return {inputHash,img:await jpg(1280),thumb:await jpg(320)};
  }finally{if(img.close)img.close();}
}
async function convert(workbooks,pictures,onStatus){
  if(!workbooks.length)throw Error("请先选择 .xlsx 文件");
  if(workbooks.length>30)throw Error("每批最多 30 个工作簿");
  if([...workbooks,...pictures].reduce((n,f)=>n+f.size,0)>120*1024**2)throw Error("本批文件合计超过 120 MiB");
  const result={groups:new Map(),count:0}, images=new Map(), matched=new Set();
  for(const pic of pictures){
    if(pic.size>24*1024**2)throw Error(pic.name+" 超过单图上限 24 MiB");
    if(images.has(pic.name))throw Error("有同名图像："+pic.name);
    images.set(pic.name,pic);
  }
  for(const f of workbooks){
    if(!/\.xlsx$/i.test(f.name)||f.size>16*1024**2)throw Error(f.name+"：请使用 16 MiB 以内的 .xlsx 文件");
    onStatus("正在读取 "+f.name);
    try{await readBook(f,result);}catch(e){throw Error(f.name+"："+e.message);}
  }
  for(const group of result.groups.values())for(const r of group.rows){
    const f=r.data["图像文件"];if(f&&images.has(f))matched.add(f);
  }
  for(const file of images.keys())if(!matched.has(file))throw Error("附件 "+file+" 在目录中没有同名的“图像文件”");
  const output=new JSZip(), summary=[], cache=new Map();
  let groupIndex=0;
  for(const [title,group] of result.groups){
    const folder=String(++groupIndex).padStart(3,"0")+"_"+cleanPath(title);
    onStatus("正在生成 "+title);
    const manifest=Object.create(null), records=[], trace=[], missing=[], thumbs=[], units=new Set();
    let bytes=0,withImg=0,withRights=0;
    async function put(path,raw){const content=typeof raw==="string"?enc.encode(raw):raw;output.file(folder+"/"+path,content);manifest[path]=await digest(content);}
    for(const [i,r] of group.rows.entries()){
      const row={...r.data}, file=row["图像文件"], ref=row["参考SHA256"], prov={...r.source,资源编号:row["资源编号"]};
      units.add(row["来源单位"]);row["加工图路径"]="";row["缩略图路径"]="";
      if(row["权利依据"])withRights++;
      if(file&&images.has(file)){
        if(!cache.has(file))try{cache.set(file,await processed(images.get(file)));}catch(e){throw Error(r.pos+"："+file+" 解码失败，"+e.message);}
        const p=cache.get(file);if(ref&&ref.toLowerCase()!==p.inputHash)throw Error(r.pos+"：附件与参考 SHA-256 不符");
        const id=String(i+1).padStart(5,"0");
        row["加工图路径"]="images/"+id+".jpg";row["缩略图路径"]="thumbnails/"+id+".jpg";
        await put(row["加工图路径"],p.img);await put(row["缩略图路径"],p.thumb);
        thumbs.push(row["缩略图路径"]);prov["输入图像SHA256"]=p.inputHash;bytes+=p.img.length;withImg++;
      }else if(file||ref)missing.push({资源编号:row["资源编号"],图像文件:file,位置:r.pos});
      records.push(row);trace.push(prov);
    }
    const keys=Array.from(new Set(records.flatMap(Object.keys)));
    await put("resources.csv",csv(records,keys));
    await put("resources.jsonl",records.map(x=>JSON.stringify(x)).join("\n")+"\n");
    await put("provenance.json",json(trace));
    await put("dataset-card.json",json({格式版本:"museum-excel/1",数据名称:title,来源单位:[...units],记录数:records.length,实际附图数:withImg,类型:withImg?"目录及加工图像":"目录数据集",整理方式:"按上传者填报的分组和字段自动整理",复核状态:"待人工复核"}));
    await put("quality.json",json({数据名称:title,记录数:records.length,已附图数:withImg,声明图像未附:missing,有权利依据的行数:withRights,生成时间:new Date().toISOString(),登记状态:"未提交"}));
    await put("registration-draft.json",json({登记状态:"未提交",数据名称:title,来源单位:[...units],来源依据索引:"见 resources.csv 各行来源凭据和权利依据",产品和服务信息:"由登记主体补充",申报主体:"由拟登记机构确认",加工图像字节:bytes,缩略图:thumbs,复核状态:"待人工复核"}));
    await put("字段说明.txt","一行一条资源。resources.csv 供表格查看，resources.jsonl 供程序读取。provenance.json 保留工作簿、工作表、原行号和指纹。quality.json 列明缺图。登记草稿供经办人核对。\n");
    if(withImg===0)await put("图像说明.txt","本组交付目录与来源记录，未附图像。\n");
    output.file(folder+"/manifest.json",json({algorithm:"SHA-256",files:manifest}));
    summary.push({数据集名称:title,目录:folder,资源条数:records.length,已附图数:withImg,待补图数:missing.length,复核状态:"待人工复核"});
  }
  output.file("批次索引.csv",csv(summary,Object.keys(summary[0])));
  output.file("批次说明.txt","每个子目录为一组数据集。批次索引列出全部分组、行数与缺图数量。表内填写的来源与权利依据仍须责任机构核验。\n");
  const blob=await output.generateAsync({type:"blob",compression:"DEFLATE",compressionOptions:{level:4}});
  return {blob,summary,rows:result.count};
}

