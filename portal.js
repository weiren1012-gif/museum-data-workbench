const $=id=>document.getElementById(id);
const books=$("books"), photos=$("photos"), drop=$("drop"), feedback=$("feedback"), output=$("output");
let busy=false, objectUrl="";
if(location.hash.startsWith("#work/"))location.replace("workbench.html"+location.hash);
function status(text,error=false){feedback.hidden=false;feedback.textContent=text;feedback.classList.toggle("error",error);}
function showImages(){ $("imgstate").textContent=photos.files.length?"已选 "+photos.files.length+" 张图片":""; }
photos.addEventListener("change",showImages);
async function generate(input,images){
  if(busy)return;
  busy=true;books.disabled=true;photos.disabled=true;$("try").disabled=true;output.hidden=true;
  if(objectUrl){URL.revokeObjectURL(objectUrl);objectUrl="";}
  try{
    const {blob,summary,rows}=await convert(input,images,status);
    objectUrl=URL.createObjectURL(blob);
    const link=$("again");link.href=objectUrl;
    link.download="文博数据集_"+summary.length+"组_"+rows+"条.zip";
    $("groups").replaceChildren(...summary.map(x=>{const li=document.createElement("li");li.textContent=x.数据集名称+" · "+x.资源条数+" 条记录，"+x.已附图数+" 张图片"+(x.待补图数?"，"+x.待补图数+" 条待补图":"");return li;}));
    output.hidden=false;
    status("已生成 "+summary.length+" 组、"+rows+" 条资源。浏览器将自动下载压缩包，也可以点下方按钮下载。");
    link.click();
  }catch(e){status("请检查所选文件。"+e.message,true);}
  finally{busy=false;books.disabled=false;photos.disabled=false;$("try").disabled=false;books.value="";}
}
books.addEventListener("change",()=>{if(books.files.length)generate([...books.files],[...photos.files]);});
for(const type of ["dragenter","dragover","dragleave","drop"])drop.addEventListener(type,e=>{e.preventDefault();drop.classList.toggle("over",["dragenter","dragover"].includes(type));});
drop.addEventListener("drop",e=>{
  const all=[...e.dataTransfer.files],files=all.filter(f=>/\.xlsx$/i.test(f.name));
  const imgs=all.filter(f=>/\.(png|jpe?g|webp)$/i.test(f.name));
  if(files.length+imgs.length!==all.length){status("请拖入 .xlsx 工作簿以及 JPG、PNG 或 WebP 图像。",true);return;}
  generate(files,[...photos.files,...imgs]);
});
$("try").addEventListener("click",async()=>{
  try{const response=await fetch("sample/two-groups.xlsx");if(!response.ok)throw Error();
    feedback.scrollIntoView({block:"center"});await generate([new File([await response.blob()],"信息中心公开目录_两组示例.xlsx")],[]);
    feedback.scrollIntoView({block:"center"});
  }catch{status("示例表暂时打不开，请刷新后再试。",true);}
});

