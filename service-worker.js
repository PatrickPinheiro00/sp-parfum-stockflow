const CACHE = "stockflow-v30";
const SHELL = [".","index.html","styles.css","manifest.webmanifest","firebase-config.js",
"js/app.js","js/csv.js","js/kpi.js","js/fluxo.js","js/gestao.js","js/nomes-site.js","js/perfumes-sp.js",
"icons/icon-192.png","icons/icon-512.png","icons/favicon.png","icons/logo.png","icons/logo-mark.png"];
self.addEventListener("install",(e)=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)));self.skipWaiting();});
self.addEventListener("activate",(e)=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))));self.clients.claim();});
self.addEventListener("fetch",(e)=>{
  if(e.request.method!=="GET")return;
  const url=new URL(e.request.url);
  const cdn=url.hostname==="www.gstatic.com";
  if(url.origin!==self.location.origin&&!cdn)return;
  e.respondWith(fetch(e.request).then(res=>{
    if(res.ok){const cp=res.clone();caches.open(CACHE).then(c=>c.put(e.request,cp));}
    return res;
  }).catch(async()=>{
    const hit=await caches.match(e.request,{ignoreSearch:true});
    if(hit)return hit;
    if(e.request.mode==="navigate")return caches.match("index.html",{ignoreSearch:true});
    throw new Error("offline");
  }));
});
