const frame = document.getElementById("work-area");
const landing = document.getElementById("public-view");
const message = document.getElementById("message");
let worker;
let nextId = 0;
let generation = 0;
let activeUrls = [];
const pending = new Map();

function engine(path, method="GET", entries=[], files=[]) {
  if (!worker) {
    worker = new Worker("worker.js");
    worker.onmessage = ({data}) => {
      const call = pending.get(data.id);
      if (!call) return;
      pending.delete(data.id);
      if (data.error) call.reject(new Error(data.error)); else call.resolve(data.value);
    };
    worker.onerror = () => {
      for (const call of pending.values()) call.reject(new Error("工作区组件加载失败"));
      pending.clear();
      worker.terminate();
      worker = undefined;
    };
  }
  return new Promise((resolve,reject) => {
    const id = ++nextId;
    pending.set(id,{resolve,reject});
    worker.postMessage({id,path,method,entries,files}, files.map(file=>file.bytes.buffer));
  });
}
function clearImages() {for(const u of activeUrls) URL.revokeObjectURL(u); activeUrls=[];}
function showStatus(text) {message.textContent=text; message.hidden=!text;}
function activePath() {return location.hash.startsWith("#work/") ? location.hash.slice(5) : null;}
function workspaceUrl(path) {return "#work"+path;}
function download(value) {
  const url=URL.createObjectURL(new Blob([value.body],{type:value.mime}));
  const link=document.createElement("a");
  link.href=url;link.download=value.name || "museum-dataset.zip";link.click();
  setTimeout(()=>URL.revokeObjectURL(url),10000);
}
async function show(path,method="GET",entries=[],files=[]) {
  const serial=++generation;
  landing.hidden=true;frame.hidden=false;frame.inert=true;
  showStatus(worker ? "正在读取工作区…" : "正在打开工作区。首次访问需加载图像处理组件…");
  try {
    const value=await engine(path,method,entries,files);
    if (serial!==generation) return;
    if (value.mime!=="text/html") {download(value);showStatus("已生成下载文件。");return;}
    const doc=new DOMParser().parseFromString(value.body,"text/html");
    const main=doc.querySelector("main");
    if (!main) throw new Error("未取得页面");
    clearImages();
    for(const image of main.querySelectorAll("img[src]")){
      const relative=image.getAttribute("src");
      image.removeAttribute("src");
      const picture=await engine(relative);
      if (serial!==generation) return;
      if(picture.mime!=="image/jpeg") continue;
      const url=URL.createObjectURL(new Blob([picture.body],{type:picture.mime}));
      activeUrls.push(url);image.src=url;
    }
    for(const a of main.querySelectorAll("a[href^='/']")){
      const target=a.getAttribute("href");
      if(target.endsWith(".zip")||target.endsWith(".csv")) {a.dataset.file=target;a.href="#download";}
      else a.setAttribute("href",workspaceUrl(target));
    }
    const previous=activePath();
    if(previous!==value.path) {
      history[method==="POST"?"pushState":"replaceState"](null,"",workspaceUrl(value.path));
    }
    frame.replaceChildren(...Array.from(main.childNodes));
    document.title=doc.title;
    showStatus(value.persistent ? "" : "当前浏览器使用临时工作区，请在关闭前下载数据包。");
    window.scrollTo(0,0);
  } catch(error) {
    if(serial!==generation) return;
    console.error(error);
    showStatus("此工作区未能完成操作。请刷新后重试，或返回公开示例查看和下载已有成果。");
  } finally {if (serial===generation) frame.inert=false;}
}
frame.addEventListener("click",async event=>{
  const a=event.target.closest("a[data-file]");
  if(!a) return;
  event.preventDefault();
  try {
    const value=await engine(a.dataset.file);
    if(value.mime==="text/html") throw new Error("校验失败");
    download(value);showStatus("文件已就绪。");
  } catch {showStatus("下载前校验失败，请返回版本页核对。");}
});
frame.addEventListener("submit",async event=>{
  event.preventDefault();
  const form=event.target;
  if(frame.inert) return;
  frame.inert=true;
  try {
    const data=new FormData(form);
    if(event.submitter?.name) data.append(event.submitter.name,event.submitter.value);
    const entries=[],files=[];
    let total=0;
    for(const [name,value] of data) {
      if(typeof value==="string") entries.push([name,value]);
      else if(value.name) {
        total+=value.size;
        if(total>120*1024*1024 || value.size>(name==="sheet"?8:24)*1024*1024)
          throw new Error("文件超过本批或单文件大小限制。");
        files.push({field:name,name:value.name,bytes:new Uint8Array(await value.arrayBuffer())});
      }
    }
    await show(form.getAttribute("action") || activePath(), "POST", entries, files);
  } catch(error){frame.inert=false;showStatus(error.message);}
});
function route() {
  const path=activePath();
  if(path) {show(path);return;}
  generation++;clearImages();landing.hidden=false;frame.hidden=true;frame.inert=false;
  showStatus("");document.title="文物数据工作台";
  if(location.hash==="#report") document.getElementById("report").scrollIntoView();
  else if(location.hash==="#inputs") document.getElementById("inputs").scrollIntoView();
  else window.scrollTo(0,0);
}
window.addEventListener("hashchange",route);
route();
