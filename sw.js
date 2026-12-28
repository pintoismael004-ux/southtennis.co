/* Deja abrir el sistema de gestión sin internet (lo registra index.html).
   Solo guarda la pantalla, no los datos: las ventas pendientes y las consultas guardadas las maneja index.html.
   Con internet siempre se usa la versión publicada. La tienda y el catálogo no pasan por aquí. */
const CACHE='st-gestion-1';
const PROPIOS=['/','/sesion.js','/manifest.webmanifest','/img/icono-192.png'];
const ICONOS='https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@2.44.0/';
const EXTERNOS=[ICONOS+'tabler-icons.min.css',ICONOS+'fonts/tabler-icons.woff2?v2.44.0'];

self.addEventListener('install',e=>e.waitUntil((async()=>{
  const c=await caches.open(CACHE);
  await c.addAll(PROPIOS.map(u=>new Request(u,{cache:'reload'})));
  await Promise.allSettled(EXTERNOS.map(u=>c.add(u)));   // sin íconos también se puede vender
  await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  for(const k of await caches.keys())if(k.startsWith('st-gestion-')&&k!==CACHE)await caches.delete(k);
  await self.clients.claim();
})()));

// Primero internet; si no responde en 4 segundos, lo guardado
async function redPrimero(req,clave){
  const c=await caches.open(CACHE);
  const red=fetch(req).then(r=>{if(r.ok&&!r.redirected)c.put(clave,r.clone());return r;});
  red.catch(()=>{});
  try{return await Promise.race([red,new Promise((_,ko)=>setTimeout(ko,4000,new Error('lento')))]);}
  catch(e){return await c.match(clave)||red;}
}
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET')return;
  if(EXTERNOS.includes(u.href)){e.respondWith(caches.match(u.href).then(r=>r||fetch(e.request)));return;}
  if(u.origin!==location.origin)return;
  if(e.request.mode==='navigate'){if(['/','/index','/index.html'].includes(u.pathname))e.respondWith(redPrimero(e.request,'/'));return;}
  if(PROPIOS.includes(u.pathname))e.respondWith(redPrimero(e.request,u.pathname));
});
