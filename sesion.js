/* Sesión del equipo South Tennis con Supabase Auth.
   La usan index.html (gestión) y productos.html. Las contraseñas viven solo en Supabase.
   Quién es del equipo y qué permiso tiene lo dice la base de datos (tabla "equipo"): los empleados se manejan
   en el sistema → Ajustes → Equipo, y las reglas de cada tabla están en supabase/arreglos_2_despues.sql.
   La sesión queda guardada en este navegador hasta que se pulse "Salir" o pasen INACTIVO_MIN sin uso. */
const ST_SB='https://imjdjitpxuwulpsgezdf.supabase.co';
const ST_KEY='eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImltamRqaXRweHV3dWxwc2dlemRmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExOTA3NjgsImV4cCI6MjA5Njc2Njc2OH0.Qz0uaCqGumORrkq0UNXcXnmG-hjTgiYMDxCM_I-AU2M';
const ST_DOMINIO='southtennis.co';   // usuario "ana" = ana@southtennis.co en Supabase
const ST_LS='st_auth',ST_ACT='st_act';
const INACTIVO_MIN=30;

const Sesion={
  data:null,          // {usuario,permiso,access_token,refresh_token,expires_at}
  alExpirar:null,     // lo define cada página: qué hacer si la sesión ya no se puede renovar
  _renovando:null,

  cargar(){
    try{
      const d=JSON.parse(localStorage.getItem(ST_LS)||'null');
      if(d&&d.refresh_token&&d.usuario)this.data=d;
    }catch(e){}
    if(this.data&&this._vencida())this.salir();
    return this.data;
  },
  _poner(d){this.data=d;try{localStorage.setItem(ST_LS,JSON.stringify(d))}catch(e){}},
  _guardar(u,t){this._poner({usuario:u.usuario,permiso:u.permiso,access_token:t.access_token,refresh_token:t.refresh_token,expires_at:Date.now()+(t.expires_in||3600)*1000});},
  async _token(grant,body){
    const r=await fetch(`${ST_SB}/auth/v1/token?grant_type=${grant}`,{method:'POST',headers:{apikey:ST_KEY,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const j=await r.json().catch(()=>({}));
    if(!r.ok){const e=new Error(j.error_description||j.msg||j.message||('Error '+r.status));e.status=r.status;throw e;}
    return j;
  },
  // Pregunta a la base quién es y qué permiso tiene. null = no es del equipo (o lo desactivaron)
  async _perfil(token){
    const r=await fetch(`${ST_SB}/rest/v1/rpc/mi_perfil`,{method:'POST',headers:{apikey:ST_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:'{}'});
    if(!r.ok){const e=new Error(r.status===404?'Falta correr supabase/arreglos_1_antes.sql en Supabase':'No se pudo revisar tu permiso. Intenta de nuevo.');e.status=r.status;throw e;}
    return r.json();
  },
  async entrar(usuario,clave){
    const u=String(usuario).trim().toLowerCase();
    let t,p;
    try{t=await this._token('password',{email:u.includes('@')?u:`${u}@${ST_DOMINIO}`,password:clave});}
    catch(e){throw new Error(!e.status?'Sin conexión. Intenta de nuevo.':e.status>=500||e.status===429?'El servidor no responde. Intenta en un momento.':'Usuario o contraseña incorrectos');}
    try{p=await this._perfil(t.access_token);}
    catch(e){throw new Error(e.status?e.message:'Sin conexión. Intenta de nuevo.');}
    if(!p)throw new Error('Tu usuario no está activo en el equipo');
    this._guardar(p,t);
    try{localStorage.setItem(ST_ACT,Date.now())}catch(e){}
    return this.data;
  },
  // Al abrir la página: si le cambiaron el permiso o lo desactivaron, se nota de una vez. Sin internet no cambia nada.
  async refrescarPerfil(){
    if(!this.data)return null;
    try{
      await this.headers();
      if(!this.data)return null;
      const p=await this._perfil(this.data.access_token);
      if(!this.data)return null;
      if(p)this._poner({...this.data,...p});else this.salir();
    }catch(e){console.warn('perfil',e);}
    return this.data;
  },
  renovar(){
    if(!this.data)return Promise.resolve(false);
    // varias peticiones a la vez comparten una sola renovación
    if(!this._renovando)this._renovando=(async()=>{
      try{
        const t=await this._token('refresh_token',{refresh_token:this.data.refresh_token});
        if(!this.data)return false;
        this._guardar(this.data,t);
        return true;
      }catch(e){
        // sin internet o servidor caído: la sesión sigue; solo se cierra si Supabase la rechaza
        if(!e.status||e.status>=500||e.status===429)return false;
        this.salir(true);
        if(this.alExpirar)this.alExpirar();
        return false;
      }finally{this._renovando=null}
    })();
    return this._renovando;
  },
  salir(soloLocal){
    const t=this.data&&this.data.access_token;
    this.data=null;
    try{
      localStorage.removeItem(ST_LS);
      // datos guardados para ver sin internet (las ventas pendientes NO se borran: están en otra parte)
      Object.keys(localStorage).filter(k=>k.startsWith('st_c:')).forEach(k=>localStorage.removeItem(k));
    }catch(e){}
    if(t&&!soloLocal)fetch(`${ST_SB}/auth/v1/logout?scope=local`,{method:'POST',headers:{apikey:ST_KEY,Authorization:'Bearer '+t}}).catch(()=>{});
  },
  /* Cierre por inactividad. Sin internet no se cierra: no se podría volver a entrar para seguir vendiendo. */
  _vencida(){const a=+localStorage.getItem(ST_ACT)||0;return navigator.onLine&&a>0&&Date.now()-a>INACTIVO_MIN*60000;},
  vigilar(alCerrar){
    let ult=0;
    const revisar=()=>{if(this.data&&this._vencida()){this.salir();alCerrar();return true;}return false;};
    const tocar=()=>{if(Date.now()-ult<10000||revisar())return;ult=Date.now();try{localStorage.setItem(ST_ACT,ult)}catch(e){}};
    ['pointerdown','keydown','wheel','touchmove'].forEach(ev=>addEventListener(ev,tocar,{passive:true,capture:true}));
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)revisar();});
    setInterval(revisar,30000);
    if(!localStorage.getItem(ST_ACT))tocar();
  },
  async headers(){
    if(this.data&&Date.now()>this.data.expires_at-60000)await this.renovar();
    return{apikey:ST_KEY,Authorization:'Bearer '+(this.data?this.data.access_token:ST_KEY)};
  },
  /* fetch con la sesión; si el token venció, lo renueva y reintenta una vez */
  async fetch(url,opt={}){
    let r=await fetch(url,{...opt,headers:{...(opt.headers||{}),...await this.headers()}});
    if(r.status===401&&this.data&&await this.renovar())r=await fetch(url,{...opt,headers:{...(opt.headers||{}),...await this.headers()}});
    return r;
  },
};
