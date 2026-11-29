/* The visitor's files are passed only to this same-origin worker. */
importScripts("runtime/pyodide.js");

let engine;
let persistent = true;
let queue = Promise.resolve();
function sync(populate) {
  return new Promise((resolve, reject) => engine.FS.syncfs(populate, error => error ? reject(error) : resolve()));
}
async function initialize() {
  engine = await loadPyodide({indexURL:new URL("runtime/", self.location.href).href});
  await engine.loadPackage(["sqlite3", "pillow", "ssl", "hashlib", "lzma"]);
  const response = await fetch("workbench.zip");
  if (!response.ok) throw new Error("应用文件下载失败");
  engine.FS.mkdirTree("/program");
  engine.unpackArchive(await response.arrayBuffer(), "zip", {extractDir:"/program"});
  engine.FS.mkdirTree("/visitor");
  try {
    engine.FS.mount(engine.FS.filesystems.IDBFS, {}, "/visitor");
    await sync(true);
  } catch (error) {
    persistent = false;
    try { engine.FS.unmount("/visitor"); } catch (_) {}
  }
  await engine.runPythonAsync("import sys\nsys.path.insert(0, '/program')\nfrom browser_bridge import visit");
  if (persistent) await sync(false);
}
let boot;
async function serve(message) {
  if (!boot) boot = initialize();
  await boot;
  if (persistent) await sync(true);
  const visit = engine.globals.get("visit");
  let reply;
  try {
    reply = visit(message.path, message.method, message.entries || [], message.files || []);
  } finally {visit.destroy();}
  if (message.method === "POST" && persistent) await sync(false);
  reply.persistent = persistent;
  return reply;
}
self.onmessage = ({data}) => {
  queue = queue.then(async () => {
    try {
      const run = () => serve(data);
      const value = self.navigator.locks ? await navigator.locks.request("museum-dataset-local-write", run) : await run();
      self.postMessage({id:data.id, value});
    } catch (error) {
      console.error(error);
      self.postMessage({id:data.id, error:String(error)});
    }
  });
};
