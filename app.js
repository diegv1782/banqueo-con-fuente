(function(){
const $=id=>document.getElementById(id);
function h(tag,attrs,...kids){const e=document.createElement(tag);for(const k in attrs||{}){const v=attrs[k];if(v==null||v===false)continue;if(k.startsWith('on'))e[k]=v;else if(k==='class')e.className=v;else if(k in e&&k!=='list')e[k]=v;else e.setAttribute(k,v)}for(const c of kids.flat()){if(c==null||c===false)continue;e.append(c instanceof Node?c:String(c))}return e}
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
const bytes=o=>new TextEncoder().encode(JSON.stringify(o)).length;
const shuffle=a=>{a=a.slice();for(let i=a.length-1;i>0;i--){const j=Math.random()*(i+1)|0;[a[i],a[j]]=[a[j],a[i]]}return a};
const copy=o=>JSON.parse(JSON.stringify(o));

/* ---------- preferencias locales (nunca claves en código) ---------- */
const PREF_FB='banqueo:firebaseConfig';
const PREF_GEMINI_LOCAL='banqueo:geminiKey';
const PREF_GEMINI_SESS='banqueo:geminiKeySession';
const PREF_MODEL='banqueo:geminiModel';
const PREF_THEME='banqueo:theme';
const GEMINI_MODELS=[
  ['gemini-3.5-flash-lite','Gemini 3.5 Flash-Lite (menor consumo de tokens)'],
  ['gemini-4-hydrogen','Gemini 4 Hydrogen (equilibrado)'],
  ['gemini-4-neon','Gemini 4 Neon (alta capacidad)'],
  ['gemini-4-carbon','Gemini 4 Carbon (máximo razonamiento)']
];

function getGeminiKey(){
  try{return sessionStorage.getItem(PREF_GEMINI_SESS)||localStorage.getItem(PREF_GEMINI_LOCAL)||''}catch{return ''}
}
function isGeminiRemembered(){
  try{return !!localStorage.getItem(PREF_GEMINI_LOCAL)}catch{return false}
}
function saveGeminiKey(key,remember){
  try{
    if(!key){sessionStorage.removeItem(PREF_GEMINI_SESS);localStorage.removeItem(PREF_GEMINI_LOCAL);return}
    if(remember){localStorage.setItem(PREF_GEMINI_LOCAL,key);sessionStorage.removeItem(PREF_GEMINI_SESS)}
    else{sessionStorage.setItem(PREF_GEMINI_SESS,key);localStorage.removeItem(PREF_GEMINI_LOCAL)}
  }catch{}
}
function getGeminiModel(){
  try{const m=localStorage.getItem(PREF_MODEL);return GEMINI_MODELS.some(x=>x[0]===m)?m:GEMINI_MODELS[0][0]}catch{return GEMINI_MODELS[0][0]}
}
function saveGeminiModel(m){try{localStorage.setItem(PREF_MODEL,m)}catch{}}
function getStoredFirebaseConfig(){
  try{const raw=localStorage.getItem(PREF_FB);return raw?JSON.parse(raw):null}catch{return null}
}
function storeFirebaseConfig(cfg){
  try{if(cfg)localStorage.setItem(PREF_FB,JSON.stringify(cfg));else localStorage.removeItem(PREF_FB)}catch{}
}
function parseFirebaseConfig(raw){
  const m=String(raw||'').match(/\{[\s\S]*\}/);
  if(!m)throw new Error('Pega el objeto de configuración completo entre llaves { ... }.');
  let obj;
  try{obj=JSON.parse(m[0])}catch{
    const cleaned=m[0]
      .replace(/^\s*\/\/.*$/gm,'')
      .replace(/,\s*([}\]])/g,'$1')
      .replace(/([{,]\s*)([a-zA-Z_$][\w$-]*)\s*:/g,'$1"$2":')
      .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g,(_,s)=>JSON.stringify(s.replace(/\\'/g,"'")));
    obj=JSON.parse(cleaned);
  }
  const req=['apiKey','authDomain','projectId','appId'];
  const missing=req.filter(k=>!obj||typeof obj[k]!=='string'||!obj[k].trim());
  if(missing.length)throw new Error('Faltan campos en la configuración: '+missing.join(', '));
  return obj;
}

/* ---------- tema claro / oscuro ---------- */
function applyTheme(t){
  const root=document.documentElement;
  if(t==='light'||t==='dark')root.dataset.theme=t;
  else delete root.dataset.theme;
  const btn=$('theme-btn');
  if(btn)btn.textContent=t==='dark'?'Tema: Oscuro':t==='light'?'Tema: Claro':'Tema: Auto';
}
function initTheme(){
  let t='auto';
  try{t=localStorage.getItem(PREF_THEME)||'auto'}catch{}
  applyTheme(t);
  $('theme-btn').addEventListener('click',()=>{
    const cur=document.documentElement.dataset.theme||'auto';
    const next=cur==='auto'?'light':cur==='light'?'dark':'auto';
    try{if(next==='auto')localStorage.removeItem(PREF_THEME);else localStorage.setItem(PREF_THEME,next)}catch{}
    applyTheme(next);
  });
}

/* ---------- almacenamiento (Google Firebase Firestore + servidor local + IndexedDB) ---------- */
const S={sources:new Map(),banks:new Map(),stats:new Map(),passages:new Map()};
let db=null,localDb=null,serverDb=null,fb=null,fbUser=null,base=null,storageMode='none',serverGeminiReady=false,serverDbReady=false;
const queue=new Map();

function chain(key,fn){const p=(queue.get(key)||Promise.resolve()).catch(()=>{}).then(fn);queue.set(key,p);return p}
function warn(msg,bad){const s=$('status');s.textContent=msg;s.className='note'+(bad?' bad':'');s.hidden=!msg}
function saveErr(e){warn(e&&(e.code==='quota_exceeded'||e.name==='QuotaExceededError'||e.code==='resource-exhausted')?'Se llenó el espacio de guardado. Borra fuentes o bancos que no uses.':'No se pudo guardar el último cambio en la base de datos.',true)}
function put(col,id,data){if(!db)return Promise.resolve();return chain(col+id,()=>db.collection(base+'/'+col).doc(id).set(data)).catch(saveErr)}
function del(col,id){if(!db)return Promise.resolve();return chain(col+id,()=>db.collection(base+'/'+col).doc(id).delete()).catch(saveErr)}

function updateCloudStatus(){
  const pill=$('cloud-pill'),lbl=$('cloud-label');
  if(!pill||!lbl)return;
  const remoteCloud=storageMode==='local'&&serverDbReady&&!/^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  pill.className='pill'+(storageMode==='google'||remoteCloud?' cloud':storageMode==='none'?' warn':'');
  if(storageMode==='google'&&fbUser){
    lbl.textContent='Google · '+(fbUser.email||fbUser.displayName||'Conectado');
  }else if(remoteCloud){
    lbl.textContent='Nube · Cloudflare';
  }else if(storageMode==='local'){
    lbl.textContent=fb?'Local (sin sesión Google)':'Almacenamiento local';
  }else{
    lbl.textContent='Sin almacenamiento';
  }
}

function createLocalDb(){
  if(!window.indexedDB)return Promise.resolve(null);
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('banqueo-con-fuente',1);
    req.onupgradeneeded=()=>{
      const idb=req.result;
      if(!idb.objectStoreNames.contains('docs')){
        const st=idb.createObjectStore('docs',{keyPath:'key'});
        st.createIndex('col','col',{unique:false});
      }
    };
    req.onsuccess=()=>{
      const idb=req.result;
      const run=(mode,fn)=>new Promise((res,rej)=>{
        const tx=idb.transaction('docs',mode),st=tx.objectStore('docs');
        let out;
        try{out=fn(st)}catch(err){rej(err);return}
        tx.oncomplete=()=>res(out&&'result'in out?out.result:out);
        tx.onerror=()=>rej(tx.error);
        tx.onabort=()=>rej(tx.error||new Error('abort'));
      });
      resolve({
        collection:col=>({
          doc:id=>({
            set:data=>run('readwrite',st=>st.put({key:col+'/'+id,col,id,value:copy(data)})),
            get:async()=>{const row=await run('readonly',st=>st.get(col+'/'+id));return{exists:!!row,data:()=>row?row.value:undefined}},
            delete:()=>run('readwrite',st=>st.delete(col+'/'+id))
          }),
          limit:n=>({
            get:async()=>{
              const rows=await run('readonly',st=>st.index('col').getAll(col,n));
              return{docs:rows.map(r=>({id:r.id,data:()=>r.value}))};
            }
          })
        })
      });
    };
    req.onerror=()=>reject(req.error);
  });
}

function createServerDb(){
  const enc=encodeURIComponent;
  return{
    collection:col=>({
      doc:id=>({
        set:async data=>{
          const r=await fetch('/api/db/doc?col='+enc(col)+'&id='+enc(id),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
          if(!r.ok)throw new Error('HTTP '+r.status);
        },
        get:async()=>{
          const r=await fetch('/api/db/doc?col='+enc(col)+'&id='+enc(id));
          if(!r.ok)throw new Error('HTTP '+r.status);
          const j=await r.json();
          return{exists:!!j.exists,data:()=>j.data};
        },
        delete:async()=>{
          const r=await fetch('/api/db/doc?col='+enc(col)+'&id='+enc(id),{method:'DELETE'});
          if(!r.ok)throw new Error('HTTP '+r.status);
        }
      }),
      limit:n=>({
        get:async()=>{
          const r=await fetch('/api/db/list?col='+enc(col)+'&limit='+enc(n));
          if(!r.ok)throw new Error('HTTP '+r.status);
          const j=await r.json();
          return{docs:(j.docs||[]).map(d=>({id:d.id,data:()=>d.data}))};
        }
      })
    })
  };
}

async function createFirebaseBackend(cfg){
  const [{initializeApp,getApps,deleteApp},authMod,fsMod]=await Promise.all([
    import('https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js'),
    import('https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js')
  ]);
  for(const existing of getApps())await deleteApp(existing).catch(()=>{});
  const app=initializeApp(cfg);
  const auth=authMod.getAuth(app);
  const fs=fsMod.getFirestore(app);
  const dbAdapter={
    collection:colPath=>({
      doc:id=>({
        set:data=>fsMod.setDoc(fsMod.doc(fs,colPath,id),copy(data)),
        get:async()=>{const snap=await fsMod.getDoc(fsMod.doc(fs,colPath,id));return{exists:snap.exists(),data:()=>snap.data()}},
        delete:()=>fsMod.deleteDoc(fsMod.doc(fs,colPath,id))
      }),
      limit:n=>({
        get:async()=>{
          const q=fsMod.query(fsMod.collection(fs,colPath),fsMod.limit(n));
          const snap=await fsMod.getDocs(q);
          return{docs:snap.docs.map(d=>({id:d.id,data:()=>d.data()}))};
        }
      })
    })
  };
  return{app,auth,authMod,fs,dbAdapter};
}

async function loadFromDb(targetDb,targetBase){
  let timer;
  const load=Promise.all(['sources','banks','stats'].map(c=>targetDb.collection(targetBase+'/'+c).limit(1000).get()));
  const snaps=await Promise.race([load,new Promise((_,r)=>timer=setTimeout(()=>r(new Error('timeout')),10000))]);
  clearTimeout(timer);
  S.sources.clear();S.banks.clear();S.stats.clear();S.passages.clear();picked.clear();
  [S.sources,S.banks,S.stats].forEach((m,i)=>snaps[i].docs.forEach(x=>m.set(x.id,copy(x.data()))));
}

async function migrateIndexedDbToServer(idb,srv){
  try{
    if(localStorage.getItem('banqueo:migratedToServer'))return;
    const cols=['sources','banks','stats','chunks'];
    const snaps=await Promise.all(cols.map(c=>idb.collection('local/app/'+c).limit(1000).get()));
    for(let i=0;i<cols.length;i++){
      for(const d of snaps[i].docs){
        const cur=await srv.collection('local/app/'+cols[i]).doc(d.id).get();
        if(!cur.exists)await srv.collection('local/app/'+cols[i]).doc(d.id).set(d.data());
      }
    }
    localStorage.setItem('banqueo:migratedToServer','1');
  }catch{}
}

async function activateLocalStorage(){
  if(!localDb)localDb=await createLocalDb().catch(()=>null);
  if(serverDbReady){
    if(!serverDb)serverDb=createServerDb();
    if(localDb)await migrateIndexedDbToServer(localDb,serverDb);
    base='local/app';db=serverDb;storageMode='local';
    await loadFromDb(db,base);
    warn('');
  }else if(localDb){
    base='local/app';db=localDb;storageMode='local';
    await loadFromDb(db,base);
    warn('');
  }else{
    db=null;base=null;storageMode='none';
    warn('Modo sin guardado: este navegador no permite almacenamiento local.');
  }
  updateCloudStatus();
}

async function activateGoogleUser(user){
  fbUser=user;
  if(user&&fb){
    try{
      base='data/users/'+user.uid+'/app';
      db=fb.dbAdapter;
      storageMode='google';
      await loadFromDb(db,base);
      warn('');
      updateCloudStatus();
      if(S.banks.size&&tab==='fuentes')tab='bancos';
      render();
      if($('settings-dialog').open)renderSettings();
      return;
    }catch(e){
      warn('No se pudo leer Firestore ('+(e.message||'error de red o reglas')+' ). Usando almacenamiento local.',true);
    }
  }
  await activateLocalStorage();
  if(S.banks.size&&tab==='fuentes')tab='bancos';
  render();
  if($('settings-dialog').open)renderSettings();
}

async function syncLocalToGoogle(){
  const srcDb=serverDb||localDb;
  if(!fb||!fbUser||!srcDb)throw new Error('Inicia sesión con Google primero.');
  const cloudBase='data/users/'+fbUser.uid+'/app';
  const localSnaps=await Promise.all(['sources','banks','stats','chunks'].map(c=>srcDb.collection('local/app/'+c).limit(1000).get()));
  let count=0;
  const cols=['sources','banks','stats','chunks'];
  for(let i=0;i<cols.length;i++){
    for(const d of localSnaps[i].docs){
      await fb.dbAdapter.collection(cloudBase+'/'+cols[i]).doc(d.id).set(d.data());
      count++;
    }
  }
  await loadFromDb(fb.dbAdapter,cloudBase);
  return count;
}

async function addSource(name,passages){
  const id=uid();const chunks=[];let cur=[],size=0;
  for(const p of passages){const n=bytes(p)+1;if(size+n>180000&&cur.length){chunks.push(cur);cur=[];size=0}cur.push(p);size+=n}
  if(cur.length)chunks.push(cur);
  const meta={name,created:Date.now(),chunks:chunks.length,count:passages.length};
  S.passages.set(id,passages);S.sources.set(id,meta);
  for(let i=0;i<chunks.length;i++)await put('chunks',id+'-'+i,{passages:chunks[i]});
  await put('sources',id,meta);return id;
}
async function getPassages(id){
  if(S.passages.has(id))return S.passages.get(id);
  const m=S.sources.get(id);if(!m||!db)return null;
  let all=[];for(let i=0;i<m.chunks;i++){const d=await db.collection(base+'/chunks').doc(id+'-'+i).get();if(!d.exists)return null;all=all.concat(d.data().passages)}
  S.passages.set(id,all);return all;
}
async function removeSource(id){const m=S.sources.get(id);S.sources.delete(id);S.passages.delete(id);await del('sources',id);if(m)for(let i=0;i<m.chunks;i++)await del('chunks',id+'-'+i)}
const saveBank=id=>put('banks',id,S.banks.get(id));

/* ---------- lectura de archivos ---------- */
function toPassages(units){
  const out=[];
  for(const u of units){
    let t=u.text.replace(/\r/g,'').replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
    while(t.length){let cut=t.length;if(cut>900){const w=t.slice(0,900);cut=Math.max(w.lastIndexOf('\n'),w.lastIndexOf('. ')+1);if(cut<400)cut=w.lastIndexOf(' ');if(cut<1)cut=900}
      const piece=t.slice(0,cut).trim();if(piece)out.push({loc:u.loc,page:u.page||0,text:piece});t=t.slice(cut).trim()}
  }
  return out;
}
function textUnits(t){const blocks=t.split(/\n\s*\n/);const units=[];let buf='',n=1,start=1;blocks.forEach((b,i)=>{if(!buf)start=i+1;buf+=(buf?'\n\n':'')+b;if(buf.length>600||i===blocks.length-1){units.push({loc:start===i+1?'párrafo '+start:'párrafos '+start+'–'+(i+1),page:n++,text:buf});buf=''}});return units}
async function readFile(file,progress){
  const ext=file.name.split('.').pop().toLowerCase();
  if(ext==='pdf'){
    if(!window.pdfjsLib)throw new Error('No cargó el lector de PDF. Recarga la página.');
    const pdf=await pdfjsLib.getDocument({data:await file.arrayBuffer()}).promise;const units=[];
    for(let i=1;i<=pdf.numPages;i++){progress('Leyendo página '+i+' de '+pdf.numPages);const c=await (await pdf.getPage(i)).getTextContent();units.push({loc:'pág. '+i,page:i,text:c.items.map(x=>x.str+(x.hasEOL?'\n':'')).join('')})}
    return units;
  }
  if(ext==='docx'){if(!window.mammoth)throw new Error('No cargó el lector de Word. Recarga la página.');const r=await mammoth.extractRawText({arrayBuffer:await file.arrayBuffer()});return textUnits(r.value)}
  if(ext==='pptx'){
    if(!window.JSZip)throw new Error('No cargó el lector de PowerPoint. Recarga la página.');
    const z=await JSZip.loadAsync(await file.arrayBuffer());const num=n=>+n.match(/(\d+)\.xml$/)[1];
    const names=Object.keys(z.files).filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a,b)=>num(a)-num(b));const units=[];
    for(let i=0;i<names.length;i++){const x=new DOMParser().parseFromString(await z.file(names[i]).async('string'),'application/xml');const paras=[...x.getElementsByTagName('a:p')].map(p=>[...p.getElementsByTagName('a:t')].map(t=>t.textContent).join('')).filter(Boolean);units.push({loc:'diapositiva '+(i+1),page:i+1,text:paras.join('\n')})}
    return units;
  }
  if(ext==='txt'||ext==='md')return textUnits(await file.text());
  throw new Error('Formato no admitido. Usa PDF, DOCX, PPTX, TXT o MD.');
}

/* ---------- citas ---------- */
function norm(s){let out='';const map=[];for(let i=0;i<s.length;i++){const c=s[i].normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();for(const ch of c)if(/[\p{L}\p{N}]/u.test(ch)){out+=ch;map.push(i)}}return{out,map}}
function findQuote(text,q){const a=norm(text),b=norm(q).out;if(b.length<15)return null;const i=a.out.indexOf(b);return i<0?null:[a.map[i],a.map[i+b.length-1]+1]}
function locate(passages,claimed,quote,allowed){
  const order=[claimed,claimed-1,claimed+1,...allowed];
  for(const i of order){if(!passages[i])continue;if(findQuote(passages[i].text,quote))return{idx:i,span:1,ok:true}}
  for(const i of order){if(!passages[i]||!passages[i+1])continue;if(findQuote(passages[i].text+'\n'+passages[i+1].text,quote))return{idx:i,span:2,ok:true}}
  return{idx:passages[claimed]?claimed:allowed[0],span:1,ok:false};
}
function sourceBlock(q){
  const e=q.ev;const loc=e.span===2&&e.loc2&&e.loc2!==e.loc?e.loc+' y '+e.loc2:e.loc;
  const box=h('div',{class:'src'});const r=e.ok?findQuote(e.text,q.cita):null;
  if(e.before)box.append(h('span',{class:'ctx'},'…'+e.before+'\n'));
  if(r)box.append(e.text.slice(0,r[0]),h('mark',{},e.text.slice(r[0],r[1])),e.text.slice(r[1]));else box.append(e.text);
  if(e.after)box.append(h('span',{class:'ctx'},'\n'+e.after+'…'));
  return h('div',{class:'source-block'},
    h('div',{class:'row'},h('h3',{},'En tu fuente: '+e.source+', '+loc),h('span',{class:'tag '+(e.ok?'ok':'bad')},e.ok?'Cita encontrada textualmente':'Cita no encontrada: verifica')),
    !e.ok&&h('p',{class:'muted'},'Cita indicada: «'+q.cita+'». No aparece literal; abajo está el fragmento señalado.'),box);
}
function evidence(src,passages,f){const i=f.idx,p=passages[i],nx=passages[i+1];return{source:src,ok:f.ok,span:f.span,loc:p.loc,loc2:f.span===2?nx.loc:'',text:f.span===2?p.text+'\n'+nx.text:p.text,before:passages[i-1]?passages[i-1].text.slice(-220):'',after:passages[i+f.span]?passages[i+f.span].text.slice(0,220):''}}

/* ---------- generación con Google Gemini API ---------- */
const QUESTION_SCHEMA={
  type:'object',
  properties:{
    preguntas:{
      type:'array',
      items:{
        type:'object',
        properties:{
          enunciado:{type:'string'},
          opciones:{type:'array',items:{type:'string'}},
          correcta:{type:'integer'},
          fundamento:{type:'string'},
          porque_opciones:{type:'array',items:{type:'string'}},
          fragmento:{type:'integer'},
          cita:{type:'string'},
          subtema:{type:'string'}
        },
        required:['enunciado','opciones','correcta','fundamento','porque_opciones','fragmento','cita','subtema']
      }
    }
  },
  required:['preguntas']
};

function buildPrompt(seg,passages,n,o,prev){
  return 'Eres docente de medicina y redactas preguntas de banqueo en español. Usa SOLO la información de los FRAGMENTOS. No agregues datos externos.\n'+
  'Genera exactamente '+n+' preguntas. Estilo: '+o.style+'. Dificultad: '+o.level+'.'+(o.focus?' Enfócate en: '+o.focus+'.':'')+'\n'+
  'Cada pregunta tiene 5 opciones y una sola correcta. No menciones letras de opciones en las explicaciones, porque se barajan. En casos clínicos, los datos del paciente pueden ser inventados, pero la respuesta debe sustentarse en los fragmentos. Reparte las preguntas entre fragmentos y temas distintos.\n'+
  (prev.length?'No repitas estas preguntas ya hechas:\n- '+prev.slice(-12).join('\n- ')+'\n':'')+
  'Responde solo JSON válido con el esquema solicitado. En "cita" escribe una copia LITERAL, carácter por carácter, de 1 o 2 oraciones del fragmento que sustentan la respuesta.\n\nFRAGMENTOS:\n'+
  seg.map(i=>'[Fragmento '+i+(passages[i].sourceName?' · '+passages[i].sourceName:'')+']\n'+passages[i].text).join('\n\n');
}

function sleepSignal(ms,signal){
  return new Promise((resolve,reject)=>{
    if(signal&&signal.aborted)return reject(Object.assign(new Error('Aborted'),{name:'AbortError'}));
    const t=setTimeout(()=>{if(signal)signal.removeEventListener('abort',onAbort);resolve()},ms);
    const onAbort=()=>{clearTimeout(t);reject(Object.assign(new Error('Aborted'),{name:'AbortError'}))};
    if(signal)signal.addEventListener('abort',onAbort,{once:true});
  });
}

async function sendGeminiRequest(model,prompt,signal){
  const payload={
    model,
    input:prompt,
    generation_config:{
      thinking_level:'low',
      max_output_tokens:8192
    },
    response_format:{
      type:'text',
      mime_type:'application/json',
      schema:QUESTION_SCHEMA
    }
  };
  let res;
  if(serverGeminiReady){
    res=await fetch('/api/gemini/generate',{
      method:'POST',
      signal,
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify(payload)
    });
  }else{
    const key=getGeminiKey();
    if(!key)throw{code:'no_key'};
    res=await fetch('https://generativelanguage.googleapis.com/v1/interactions',{
      method:'POST',
      signal,
      headers:{
        'Content-Type':'application/json',
        'x-goog-api-key':key,
        'Api-Revision':'2026-05-20'
      },
      body:JSON.stringify(Object.assign({store:false},payload))
    });
  }
  let body=null;
  try{body=await res.json()}catch{}
  if(!res.ok){
    const detail=body&&body.error&&body.error.message?body.error.message:'Error HTTP '+res.status;
    const retryAfter=Number(res.headers.get('retry-after'))||0;
    if(res.status===401||res.status===403)throw{code:'bad_key',message:detail,status:res.status};
    if(res.status===429)throw{code:'rate_limited',message:detail,status:429,retryAfter};
    if(res.status===503)throw{code:'api_error',message:detail,status:503,retryAfter};
    if(res.status===400)throw{code:'bad_request',message:detail,status:400};
    throw{code:'api_error',message:detail,status:res.status};
  }
  const outputs=(body&&Array.isArray(body.steps))?body.steps.filter(s=>s.type==='model_output').flatMap(s=>s.content||[]):
    (body&&Array.isArray(body.outputs))?body.outputs:[];
  const txt=outputs.filter(c=>c&&c.type==='text'&&c.text).map(c=>c.text).join('');
  if(!txt)throw{code:'invalid_json'};
  try{return JSON.parse(txt)}catch{
    const m=txt.match(/\{[\s\S]*\}/);
    if(!m)throw{code:'invalid_json'};
    try{return JSON.parse(m[0])}catch{throw{code:'invalid_json'}}
  }
}

function isQuotaOrOverload(e){
  if(!e)return false;
  if(e.status===429||e.status===503||e.status===500||e.status===504)return true;
  if(e.status===400&&/quota|token|limit|exhausted|exceeded|capacity/i.test(e.message||''))return true;
  return false;
}

async function callGeminiJson(prompt,signal,onWait,preferredModel){
  const start=preferredModel||getGeminiModel();
  const order=[start,...GEMINI_MODELS.map(m=>m[0]).filter(m=>m!==start)];
  let lastErr=null;
  for(let round=0;round<2;round++){
    if(round>0){
      if(onWait)onWait('Todos los modelos alcanzaron límite temporal; reintentando en 4s…');
      await sleepSignal(4000,signal);
    }
    for(let i=0;i<order.length;i++){
      const model=order[i];
      try{
        const data=await sendGeminiRequest(model,prompt,signal);
        return{data,model};
      }catch(e){
        if(e&&(e.name==='AbortError'||e.code==='cancelled'))throw e;
        if(!isQuotaOrOverload(e))throw e;
        lastErr=e;
        const next=order[i+1];
        if(next&&onWait)onWait('Límite alcanzado en '+model+'; migrando inmediatamente a '+next+'…');
      }
    }
  }
  throw lastErr;
}

const MAX_BATCH_CHARS=14000;
function plan(idxs,passages,batches){
  const per=Math.ceil(idxs.length/batches);const out=[];
  for(let b=0;b<batches;b++){
    let g=idxs.slice(b*per,(b+1)*per);
    if(!g.length)g=idxs.slice(-per);
    const total=g.reduce((s,i)=>s+passages[i].text.length,0);
    if(total>MAX_BATCH_CHARS){
      const picked=[],step=Math.max(1,total/MAX_BATCH_CHARS);
      let len=0;
      for(let pos=0;pos<g.length&&len<MAX_BATCH_CHARS;pos+=step){
        const idx=g[Math.floor(pos)];
        if(picked[picked.length-1]===idx)continue;
        picked.push(idx);
        len+=passages[idx].text.length;
      }
      g=picked;
    }
    out.push(g);
  }
  return out;
}

const errText={
  no_key:'Configura tu clave de Gemini API en Configuración antes de generar.',
  bad_key:'Tu clave de Gemini API fue rechazada. Revísala en Configuración.',
  rate_limited:'Llegaste al límite de solicitudes de Gemini por ahora. Intenta más tarde.',
  invalid_json:'La respuesta de Gemini llegó incompleta. Intenta otra vez.',
  bad_request:'La solicitud fue rechazada por Gemini. Prueba reduciendo el rango o revisando el modelo.'
};

function interleaveGroups(groups){
  const out=[];let max=0;
  for(const g of groups)if(g.length>max)max=g.length;
  for(let i=0;i<max;i++)for(const g of groups)if(i<g.length)out.push(g[i]);
  return out;
}

let job=null;
async function generate(o){
  const ctl=new AbortController();job={ctl,msg:'Preparando…',done:0,total:o.n,error:''};render();
  let bankId=o.target;const seen=new Set();
  try{
    const sourceIds=Array.isArray(o.sourceIds)&&o.sourceIds.length?o.sourceIds:[o.sourceId];
    const passages=[];const groups=[];
    for(const sid of sourceIds){
      const ps=await getPassages(sid);
      if(!ps)throw{message:'No se pudo leer una de las fuentes.'};
      const sname=S.sources.get(sid).name;
      const start=passages.length;
      for(const p of ps)passages.push(Object.assign({},p,{sourceName:sname}));
      const gIdxs=[];
      for(let i=start;i<passages.length;i++){
        if(sourceIds.length===1&&((o.from&&passages[i].page<o.from)||(o.to&&passages[i].page>o.to)))continue;
        gIdxs.push(i);
      }
      if(gIdxs.length)groups.push(gIdxs);
    }
    if(!groups.length)throw{message:'Ese rango no tiene texto.'};
    const idxs=groups.length>1?interleaveGroups(groups):groups[0];
    const batches=Math.ceil(o.n/6),segs=plan(idxs,passages,batches);
    let activeModel=getGeminiModel();
    const prev=bankId?S.banks.get(bankId).questions.map(q=>q.stem.slice(0,70)):[];
    for(let b=0;b<batches;b++){
      if(b>0)await sleepSignal(1200,ctl.signal);
      const n=Math.min(6,o.n-b*6);job.msg='Redactando tanda '+(b+1)+' de '+batches+' con '+activeModel+'…';render();
      const res=await callGeminiJson(buildPrompt(segs[b],passages,n,o,prev),ctl.signal,m=>{job.msg=m;render()},activeModel);
      activeModel=res.model;
      const r=res.data;
      const qs=[];
      for(const x of (r&&r.preguntas)||[]){
        if(!x||!x.enunciado||!Array.isArray(x.opciones)||x.opciones.length<2||!(Number.isInteger(x.correcta)&&x.correcta>=0&&x.correcta<x.opciones.length))continue;
        const cita=String(x.cita||'');const f=locate(passages,Number(x.fragmento),cita,segs[b]);
        const srcName=(passages[f.idx]&&passages[f.idx].sourceName)||S.sources.get(sourceIds[0]).name;
        qs.push({id:uid(),stem:String(x.enunciado),opts:x.opciones.map(String),ans:x.correcta,why:String(x.fundamento||''),each:(Array.isArray(x.porque_opciones)?x.porque_opciones:[]).map(String),cita,sub:String(x.subtema||''),ev:evidence(srcName,passages,f)});
        prev.push(String(x.enunciado).slice(0,70));
      }
      for(const q of qs){
        if(!bankId){bankId=uid();S.banks.set(bankId,{name:o.name,topic:o.topic,created:Date.now(),questions:[]})}
        let bk=S.banks.get(bankId);
        if(bytes(bk)+bytes(q)>230000){await saveBank(bankId);bankId=uid();bk={name:bk.name+' (continuación)',topic:bk.topic,created:Date.now(),questions:[]};S.banks.set(bankId,bk)}
        bk.questions.push(q);seen.add(q.id);job.done++;
      }
      if(bankId)await saveBank(bankId);
    }
    if(!seen.size)throw{message:'No salieron preguntas válidas. Prueba otro rango.'};
    job=null;tab='bancos';flash='Se agregaron '+seen.size+' preguntas.';render();
  }catch(e){
    const cancelled=e&&(e.name==='AbortError'||e.code==='cancelled');
    const msg=cancelled?'Generación detenida.':errText[e.code]||(e.message||'Falló la conexión con Gemini. Intenta otra vez.');
    job=null;flash=msg+(seen.size?' Quedaron guardadas '+seen.size+' preguntas.':'');if(seen.size)tab='bancos';render();
  }
}

/* ---------- configuración de Google (Firebase + Gemini) ---------- */
function renderSettings(){
  const body=$('settings-body');
  if(!body)return;
  const msg=h('p',{class:'muted',role:'status'});

  /* Bloque 1: Almacenamiento en Google Firebase */
  const storedCfg=getStoredFirebaseConfig();
  const cfgArea=h('textarea',{
    id:'fb-cfg',
    placeholder:'{\n  "apiKey": "...",\n  "authDomain": "...",\n  "projectId": "...",\n  "appId": "..."\n}',
    value:storedCfg?JSON.stringify(storedCfg,null,2):''
  });
  let authRow;
  if(fb){
    if(fbUser){
      authRow=h('div',{class:'stack-sm'},
        h('p',{},'Sesión activa: ',h('strong',{},fbUser.email||fbUser.displayName||fbUser.uid)),
        h('div',{class:'row'},
          h('button',{type:'button',class:'btn sec sm',onclick:async()=>{
            msg.textContent='Subiendo datos locales a Firestore…';
            try{const n=await syncLocalToGoogle();msg.textContent='Sincronización lista ('+n+' registros subidos).';render()}
            catch(err){msg.textContent='No se pudo sincronizar: '+(err.message||'error desconocido')}
          }},'Subir respaldo local a Google'),
          h('button',{type:'button',class:'btn quiet sm',onclick:async()=>{
            await fb.authMod.signOut(fb.auth);
            msg.textContent='Sesión cerrada. Usando almacenamiento local.';
          }},'Cerrar sesión')
        )
      );
    }else{
      authRow=h('div',{class:'row'},
        h('button',{type:'button',class:'btn sm',onclick:async()=>{
          try{
            const provider=new fb.authMod.GoogleAuthProvider();
            await fb.authMod.signInWithPopup(fb.auth,provider);
          }catch(err){
            msg.textContent='No se pudo iniciar sesión con Google: '+(err.code||err.message||'error');
          }
        }},'Iniciar sesión con Google')
      );
    }
  }else{
    authRow=h('p',{class:'muted'},'Sin configuración de Firebase: los datos se guardan localmente en este navegador con IndexedDB.');
  }

  /* Bloque 2: Clave API de Google Gemini */
  const curKey=getGeminiKey();
  let showKey=false;
  const keyInput=h('input',{
    id:'gem-key',
    type:'password',
    autocomplete:'off',
    spellcheck:false,
    placeholder:'AIza…',
    value:curKey
  });
  const toggleBtn=h('button',{
    type:'button',
    class:'btn quiet sm',
    'aria-pressed':'false',
    onclick:()=>{
      showKey=!showKey;
      keyInput.type=showKey?'text':'password';
      toggleBtn.setAttribute('aria-pressed',String(showKey));
      toggleBtn.textContent=showKey?'Ocultar':'Mostrar';
    }
  },'Mostrar');
  const remCheck=h('input',{type:'checkbox',id:'gem-rem',checked:isGeminiRemembered()});
  const modelSel=h('select',{id:'gem-model',onchange:e=>{saveGeminiModel(e.target.value);if(!session&&tab==='crear')render()}},
    GEMINI_MODELS.map(([v,t])=>h('option',{value:v},t)));
  modelSel.value=getGeminiModel();

  /* Bloque 3: Respaldo JSON */
  const impInput=h('input',{
    type:'file',
    accept:'.json',
    hidden:true,
    onchange:async e=>{
      const f=e.target.files[0];if(!f)return;
      try{
        const data=JSON.parse(await f.text());
        if(!data||!Array.isArray(data.banks))throw new Error('Archivo de respaldo no válido.');
        for(const s of data.sources||[]){
          if(s&&s.name&&Array.isArray(s.passages))await addSource(s.name,s.passages);
        }
        for(const b of data.banks){
          if(!b||!b.name||!Array.isArray(b.questions))continue;
          const id=uid();
          S.banks.set(id,{name:String(b.name),topic:String(b.topic||'Sin tema'),created:b.created||Date.now(),questions:b.questions});
          await saveBank(id);
        }
        msg.textContent='Respaldo importado correctamente.';
        render();
      }catch(err){msg.textContent='Error al importar: '+(err.message||'formato inválido')}
      e.target.value='';
    }
  });

  body.replaceChildren(
    msg,
    h('fieldset',{class:'box'},
      h('legend',{},'Almacenamiento en Google (Firebase)'),
      authRow,
      h('details',{open:!fb},
        h('summary',{},fb?'Editar configuración de Firebase':'Conectar un proyecto de Firebase'),
        h('div',{class:'stack-sm detail-grid'},
          h('p',{class:'muted'},'Pega el objeto firebaseConfig de tu proyecto (Firestore + Auth con Google). Se guarda únicamente en este navegador.'),
          cfgArea,
          h('div',{class:'row'},
            h('button',{type:'button',class:'btn sec sm',onclick:async()=>{
              try{
                const cfg=parseFirebaseConfig(cfgArea.value);
                msg.textContent='Conectando con Firebase…';
                const nextFb=await createFirebaseBackend(cfg);
                storeFirebaseConfig(cfg);
                fb=nextFb;
                fb.authMod.onAuthStateChanged(fb.auth,u=>activateGoogleUser(u));
                msg.textContent='Firebase conectado. Inicia sesión con Google para sincronizar.';
                renderSettings();
              }catch(err){msg.textContent=err.message||'No se pudo conectar Firebase.'}
            }},'Guardar y conectar'),
            storedCfg&&h('button',{type:'button',class:'btn quiet sm',onclick:async()=>{
              storeFirebaseConfig(null);fb=null;fbUser=null;
              await activateLocalStorage();
              msg.textContent='Firebase desvinculado. Usando almacenamiento local.';
              render();renderSettings();
            }},'Desvincular Firebase')
          )
        )
      )
    ),
    h('fieldset',{class:'box'},
      h('legend',{},'Generación con Google Gemini'),
      h('label',{class:'f'},'Modelo',modelSel),
      serverGeminiReady
        ? h('p',{class:'muted'},'Credencial administrada en el servidor local (oculta en la interfaz).')
        : [
            h('label',{class:'f'},'Clave de Gemini API',
              h('div',{class:'input-group'},keyInput,toggleBtn)
            ),
            h('label',{class:'check-row'},remCheck,h('span',{},'Recordar clave en este navegador (si no, solo dura esta pestaña)')),
            h('div',{class:'row'},
              h('button',{type:'button',class:'btn sec sm',onclick:()=>{
                const val=keyInput.value.trim();
                saveGeminiKey(val,remCheck.checked);
                msg.textContent=val?'Clave de Gemini guardada en el navegador.':'Clave de Gemini eliminada.';
                if(!session&&tab==='crear')render();
              }},'Guardar clave'),
              curKey&&h('button',{type:'button',class:'btn quiet sm',onclick:()=>{
                saveGeminiKey('',false);keyInput.value='';
                msg.textContent='Clave eliminada del navegador.';
                if(!session&&tab==='crear')render();
                renderSettings();
              }},'Borrar clave')
            )
          ]
    ),
    h('fieldset',{class:'box'},
      h('legend',{},'Respaldo portátil (JSON)'),
      h('p',{class:'muted'},'Exporta o importa tus fuentes y bancos en un archivo local.'),
      impInput,
      h('div',{class:'row'},
        h('button',{type:'button',class:'btn sec sm',onclick:async()=>{
          const sources=[];
          for(const [id,m] of S.sources){
            const ps=await getPassages(id);
            if(ps)sources.push({name:m.name,passages:ps});
          }
          const banks=[...S.banks.values()];
          const blob=new Blob([JSON.stringify({exportedAt:new Date().toISOString(),sources,banks},null,2)],{type:'application/json'});
          const a=h('a',{href:URL.createObjectURL(blob),download:'banqueo-respaldo.json'});
          a.click();
          setTimeout(()=>URL.revokeObjectURL(a.href),1000);
        }},'Exportar respaldo'),
        h('button',{type:'button',class:'btn quiet sm',onclick:()=>impInput.click()},'Importar respaldo')
      )
    )
  );
}

function openSettings(){
  renderSettings();
  const dlg=$('settings-dialog');
  if(dlg&&!dlg.open)dlg.showModal();
}

/* ---------- vistas ---------- */
let tab='fuentes',flash='',session=null,confirmKey='';
const picked=new Set(),pickedSources=new Set();
const form={sourceId:'',target:'',name:'',topic:'',n:12,style:'mezcla de casos clínicos y preguntas directas',level:'nivel internado o residentado',from:'',to:'',focus:''};
function confirmBtn(key,label,fn){return h('button',{type:'button',class:'btn quiet sm',onclick:()=>{if(confirmKey===key){confirmKey='';fn()}else{confirmKey=key;render()}}},confirmKey===key?'Confirmar borrado':label)}
function field(label,key,attrs){return h('label',{class:'f'},label,h('input',Object.assign({id:'f-'+key,value:form[key],oninput:e=>form[key]=e.target.value},attrs)))}
function select(label,key,opts,rerender){const s=h('select',{id:'f-'+key,onchange:e=>{form[key]=e.target.value;if(rerender)render()}},opts.map(([v,t])=>h('option',{value:v},t)));s.value=form[key];return h('label',{class:'f'},label,s)}

function viewSources(){
  const msg=h('p',{class:'muted',role:'status'});
  const file=h('input',{type:'file',id:'file',accept:'.pdf,.docx,.pptx,.txt,.md',multiple:true,onchange:async e=>{
    const files=[...e.target.files];file.disabled=true;const fails=[];
    for(const f of files){try{const ps=toPassages(await readFile(f,t=>msg.textContent=f.name+': '+t));
      if(ps.reduce((s,p)=>s+p.text.length,0)<200)throw new Error('casi no tiene texto seleccionable. Si es escaneado, pásale OCR primero.');
      msg.textContent='Guardando '+f.name+'…';form.sourceId=await addSource(f.name,ps);pickedSources.add(form.sourceId)}catch(err){fails.push(f.name+': '+(err.message||'no se pudo leer'))}}
    flash=fails.join(' · ');render()}});
  const countEl=h('span',{class:'muted'},'0 / 200 caracteres mínimos');
  const pname=h('input',{id:'pname',placeholder:'Nombre, p. ej. Apunte de apendicitis'});
  const ptext=h('textarea',{id:'ptext',placeholder:'Pega aquí tus apuntes o el texto de la clase…',oninput:()=>{
    const n=ptext.value.trim().length;
    countEl.textContent=n>=200?n+' caracteres listos':n+' / 200 caracteres mínimos';
  }});
  const list=[...S.sources].sort((a,b)=>b[1].created-a[1].created);
  return [
    h('section',{class:'panel'},
      h('h2',{},'1. Agrega tu material de estudio'),
      h('label',{class:'f'},'Subir archivo (PDF, Word, PowerPoint, TXT o MD)',file),
      msg,
      h('div',{class:'sep-note'},'o pegar texto'),
      h('label',{class:'f'},'Nombre de la fuente',pname),
      h('label',{class:'f'},'Texto directo',ptext),
      h('div',{class:'row'},
        h('button',{type:'button',class:'btn sec',onclick:async()=>{
          const t=ptext.value.trim();
          if(t.length<200){msg.textContent='Pega al menos unas líneas (200 caracteres).';return}
          form.sourceId=await addSource(pname.value.trim()||'Texto pegado',toPassages(textUnits(t)));
          pickedSources.add(form.sourceId);
          flash='Fuente guardada. Ya puedes generar preguntas en «Crear».';
          render();
        }},'Guardar texto'),
        countEl
      )
    ),
    h('section',{class:'panel'},
      h('div',{class:'panel-head'},h('h2',{},'Mis fuentes'),h('span',{class:'muted'},list.length+' guardada'+(list.length===1?'':'s'))),
      !list.length&&h('p',{class:'muted'},'Aún no hay fuentes. Sube un archivo o carga el ejemplo para probar la app.'),
      !list.length&&h('div',{class:'row'},h('button',{type:'button',class:'btn sec',onclick:loadExample},'Cargar ejemplo rápido')),
      list.map(([id,m])=>h('div',{class:'item bank-row'},
        h('div',{class:'grow'},h('strong',{},m.name),h('p',{class:'muted'},m.count+' fragmentos')),
        h('div',{class:'bank-actions'},
          h('button',{type:'button',class:'btn sec sm',onclick:()=>{form.sourceId=id;pickedSources.clear();pickedSources.add(id);if(!form.name.trim())form.name=m.name.replace(/\.[^.]+$/,'');tab='crear';render()}},'Crear preguntas →'),
          confirmBtn('s'+id,'Borrar',async()=>{await removeSource(id);render()})
        )
      ))
    )
  ];
}
function viewCreate(){
  if(!S.sources.size)return [h('section',{class:'panel'},h('h2',{},'2. Genera preguntas'),h('p',{},'Primero sube o pega una fuente de estudio en el paso 1.'),h('div',{class:'row'},h('button',{type:'button',class:'btn',onclick:()=>{tab='fuentes';render()}},'← Ir a Fuentes')))];
  for(const id of pickedSources)if(!S.sources.has(id))pickedSources.delete(id);
  if(!pickedSources.size){
    const fallback=S.sources.has(form.sourceId)?form.sourceId:[...S.sources.keys()][0];
    pickedSources.add(fallback);
  }
  if(form.target&&!S.banks.has(form.target))form.target='';
  const srcList=[...S.sources].sort((a,b)=>b[1].created-a[1].created);
  const firstSel=[...pickedSources][0];
  const srcName=pickedSources.size>1?'Repaso combinado ('+pickedSources.size+' temas)':S.sources.get(firstSel).name.replace(/\.[^.]+$/,'');
  const allMarked=srcList.every(([id])=>pickedSources.has(id));
  const topics=[...new Set([...S.banks.values()].map(b=>b.topic))];
  const err=h('p',{class:'muted',role:'alert'});
  const hasKey=serverGeminiReady||!!getGeminiKey();
  const multi=pickedSources.size>1;
  return [h('section',{class:'panel'},
    h('div',{class:'panel-head'},h('h2',{},'2. Genera preguntas desde tus fuentes'),h('span',{class:'tag'},getGeminiModel())),
    h('fieldset',{class:'box'},
      h('legend',{},'Fuentes o temas a incluir ('+pickedSources.size+' de '+srcList.length+')'),
      srcList.length>1&&h('div',{class:'row'},
        h('span',{class:'muted grow'},'Marca una o varias fuentes para combinarlas en un mismo banco.'),
        h('button',{type:'button',class:'btn quiet sm',onclick:()=>{
          srcList.forEach(([id])=>allMarked?pickedSources.delete(id):pickedSources.add(id));
          render();
        }},allMarked?'Quitar todas':'Marcar todas')
      ),
      h('div',{class:'source-list'},
        srcList.map(([id,m])=>h('label',{class:'source-opt'},
          h('input',{type:'checkbox',checked:pickedSources.has(id),onchange:e=>{
            if(e.target.checked)pickedSources.add(id);else pickedSources.delete(id);
            render();
          }}),
          h('span',{class:'grow'},m.name),
          h('span',{class:'muted'},m.count+' frag.')
        ))
      )
    ),
    select('Guardar en','target',[['','Un banco nuevo'],...[...S.banks].map(([i,b])=>[i,b.topic+' · '+b.name])],true),
    !form.target&&h('div',{class:'grid'},field('Nombre del banco','name',{placeholder:srcName||'Apendicitis aguda'}),field('Tema (para agrupar)','topic',{placeholder:'Cirugía',list:'topics'}),h('datalist',{id:'topics'},topics.map(t=>h('option',{value:t})))),
    h('div',{class:'grid'},field('Cantidad (1–60)','n',{type:'number',min:1,max:60}),
      select('Estilo','style',[['mezcla de casos clínicos y preguntas directas','Mixto'],['casos clínicos','Casos clínicos'],['preguntas directas de conocimiento','Directas']]),
      select('Dificultad','level',[['nivel básico','Básica'],['nivel internado o residentado','Internado / residentado'],['difícil, con distractores muy cercanos','Difícil']])),
    h('details',{},
      h('summary',{class:'muted'},'Opciones avanzadas (rango de páginas y enfoque)'),
      multi&&h('p',{class:'muted detail-grid'},'El rango de páginas aplica cuando hay una sola fuente marcada.'),
      h('div',{class:'grid detail-grid'},
        field('Desde pág./diapo','from',{type:'number',min:1,placeholder:'1',disabled:multi}),
        field('Hasta','to',{type:'number',min:1,placeholder:'final',disabled:multi}),
        field('Enfoque específico','focus',{placeholder:'manejo y diferenciales'})
      )
    ),
    !hasKey&&h('div',{class:'note'},
      h('div',{class:'row'},
        h('span',{class:'grow'},'Falta configurar el acceso de Google Gemini para generar preguntas nuevas.'),
        h('button',{type:'button',class:'btn sec sm',onclick:openSettings},'Configuración')
      )
    ),
    err,
    h('div',{class:'row'},job?[h('button',{type:'button',class:'btn quiet',onclick:()=>job.ctl.abort()},'Detener')]:h('button',{type:'button',class:'btn',disabled:!hasKey||!pickedSources.size,onclick:()=>{
      if(!pickedSources.size){err.textContent='Marca al menos una fuente o tema.';return}
      const n=Math.max(1,Math.min(60,parseInt(form.n)||0));
      if(!form.target&&!form.name.trim()){err.textContent='Ponle nombre al banco.';return}
      generate(Object.assign({},form,{sourceIds:[...pickedSources],n,name:form.name.trim(),topic:form.topic.trim()||'Sin tema',from:+form.from||0,to:+form.to||0}))}},'Generar preguntas')),
    job&&h('div',{role:'status',class:'stack-sm'},h('p',{},job.msg),h('div',{class:'bar'},h('i',{style:'width:'+(100*job.done/job.total)+'%'})),h('p',{class:'muted'},job.done+' de '+job.total+' preguntas listas')))];
}
const mode={exam:false,only:'todas',limit:''};
function failedLast(bid,q){const s=(S.stats.get(bid)||{r:{}}).r[q.id];return s&&!s.last}
async function deleteBank(id){
  S.banks.delete(id);S.stats.delete(id);picked.delete(id);
  await del('banks',id);await del('stats',id);
}
function viewBanks(){
  for(const id of picked)if(!S.banks.has(id))picked.delete(id);
  if(!S.banks.size)return [h('section',{class:'panel'},h('h2',{},'3. Practicar'),h('p',{class:'muted'},'Aquí aparecerán tus bancos agrupados por tema.'),h('div',{class:'row'},h('button',{type:'button',class:'btn',onclick:()=>{tab='crear';render()}},'Crear primer banco'),h('button',{type:'button',class:'btn sec',onclick:loadExample},'Cargar ejemplo rápido')))];
  const groups={};for(const [id,b] of S.banks)(groups[b.topic]=groups[b.topic]||[]).push([id,b]);
  const err=h('p',{class:'muted',role:'alert'});
  const sel=h('select',{id:'m-only',onchange:e=>mode.only=e.target.value},[['todas','Todas'],['falladas','Solo falladas'],['nuevas','Solo sin responder']].map(([v,t])=>h('option',{value:v},t)));sel.value=mode.only;
  const sm=h('select',{id:'m-exam',onchange:e=>mode.exam=e.target.value==='1'},h('option',{value:'0'},'Estudio: feedback al instante'),h('option',{value:'1'},'Examen: feedback al final'));sm.value=mode.exam?'1':'0';
  const merge=h('input',{id:'m-name',placeholder:'Nombre del banco unido'});
  return [
    h('section',{class:'panel'},
      h('h2',{},'Opciones de práctica'),
      h('p',{class:'muted'},'Pulsa «Practicar» en cualquier banco para empezar al instante, o marca varios para combinarlos o borrarlos.'),
      h('div',{class:'grid'},h('label',{class:'f'},'Modo',sm),h('label',{class:'f'},'Preguntas',sel),h('label',{class:'f'},'Máximo (vacío = todas)',h('input',{id:'m-lim',type:'number',min:1,value:mode.limit,oninput:e=>mode.limit=e.target.value}))),
      err,
      picked.size>0&&h('div',{class:'row'},
        h('button',{type:'button',class:'btn',onclick:()=>{if(!start())err.textContent='No hay preguntas que cumplan ese filtro.'}},'Practicar seleccionados ('+picked.size+')'),
        confirmBtn('b-sel','Borrar seleccionados ('+picked.size+')',async()=>{for(const id of [...picked])await deleteBank(id);render()}),
        h('button',{type:'button',class:'btn quiet sm',onclick:()=>{picked.clear();render()}},'Limpiar selección')
      ),
      picked.size>1&&h('div',{class:'row'},h('div',{class:'grow'},merge),h('button',{type:'button',class:'btn sec',onclick:async()=>{
        const bs=[...picked].map(i=>S.banks.get(i));const q=bs.flatMap(b=>b.questions).map(x=>Object.assign(copy(x),{id:uid()}));
        const nb={name:merge.value.trim()||bs.map(b=>b.name).join(' + ').slice(0,120),topic:bs[0].topic,created:Date.now(),questions:q};
        if(bytes(nb)>230000){err.textContent='Quedaría demasiado grande para un solo banco. Practícalos juntos sin unirlos.';return}
        const id=uid();S.banks.set(id,nb);picked.clear();picked.add(id);await saveBank(id);render()}},'Unir en un banco'))),
    ...Object.keys(groups).sort().map(t=>{const ids=groups[t].map(x=>x[0]),all=ids.every(i=>picked.has(i));
      return h('section',{class:'panel'},h('div',{class:'row'},h('h2',{class:'grow'},t),h('button',{type:'button',class:'btn quiet sm',onclick:()=>{ids.forEach(i=>all?picked.delete(i):picked.add(i));render()}},all?'Quitar tema':'Marcar tema')),
        groups[t].map(([id,b])=>{const r=(S.stats.get(id)||{r:{}}).r;const done=b.questions.filter(q=>r[q.id]),ok=done.filter(q=>r[q.id].last).length;const pct=b.questions.length?Math.round(100*done.length/b.questions.length):0;
          return h('div',{class:'item'},h('input',{type:'checkbox',id:'c'+id,checked:picked.has(id),'aria-label':'Marcar '+b.name,onchange:e=>{e.target.checked?picked.add(id):picked.delete(id);render()}}),
            h('div',{class:'grow'},
              h('div',{class:'row bank-row'},
                h('div',{class:'grow'},
                  h('label',{for:'c'+id},h('strong',{},b.name)),
                  h('p',{class:'muted'},b.questions.length+' preguntas · '+done.length+' respondidas'+(done.length?' · '+Math.round(100*ok/done.length)+'% de acierto':'')),
                  h('div',{class:'progress-mini'},h('i',{style:'width:'+pct+'%'}))
                ),
                h('div',{class:'bank-actions'},
                  h('button',{type:'button',class:'btn sec sm',onclick:()=>{if(!start([id]))err.textContent='Ese banco no tiene preguntas que cumplan ese filtro.'}},'Practicar'),
                  confirmBtn('b'+id,'Borrar',async()=>{await deleteBank(id);render()})
                )
              ),
              h('details',{},h('summary',{class:'muted'},'Editar'),h('div',{class:'grid detail-grid'},
                h('label',{class:'f'},'Nombre',h('input',{id:'n'+id,value:b.name,onchange:e=>{b.name=e.target.value.trim()||b.name;saveBank(id);render()}})),
                h('label',{class:'f'},'Tema',h('input',{id:'t'+id,value:b.topic,onchange:e=>{b.topic=e.target.value.trim()||b.topic;saveBank(id);render()}}))))))}))})
  ];
}
function start(customIds){
  const targetIds=Array.isArray(customIds)?customIds:[...picked];
  let items=[];for(const id of targetIds)for(const q of S.banks.get(id).questions){const s=(S.stats.get(id)||{r:{}}).r[q.id];if(mode.only==='falladas'&&!failedLast(id,q))continue;if(mode.only==='nuevas'&&s)continue;items.push({bid:id,q})}
  if(!items.length)return false;
  items=shuffle(items);const l=parseInt(mode.limit);if(l>0)items=items.slice(0,l);
  begin(items,mode.exam);return true;
}
function begin(items,exam){session={exam,i:0,done:false,items:items.map(x=>({bid:x.bid,q:x.q,order:shuffle(x.q.opts.map((_,i)=>i)),pick:null}))};render();scrollTo(0,0)}
function record(it){const s=S.stats.get(it.bid)||{r:{}};const ok=it.pick===it.q.ans;const p=s.r[it.q.id]||{n:0,ok:0};s.r[it.q.id]={n:p.n+1,ok:p.ok+(ok?1:0),last:ok};S.stats.set(it.bid,s);put('stats',it.bid,s)}
function card(it,reveal,onPick){
  const q=it.q;
  return [h('p',{class:'stem'},q.stem),
    ...it.order.map((o,k)=>{let c='opt';if(reveal){if(o===q.ans)c+=' ok';else if(o===it.pick)c+=' bad'}else if(o===it.pick)c+=' sel';
      return h('button',{type:'button',class:c,disabled:reveal,'aria-pressed':String(o===it.pick),onclick:()=>onPick(o)},h('span',{class:'bub'},'ABCDEFGH'[k]),h('span',{style:'min-width:0'},q.opts[o],reveal&&q.each[o]&&h('span',{class:'why'},q.each[o])))}),
    reveal&&h('div',{class:'panel'},h('div',{class:'row'},h('span',{class:'tag '+(it.pick===q.ans?'ok':'bad')},it.pick===q.ans?'Correcta':it.pick===null?'Sin responder':'Incorrecta'),q.sub&&h('span',{class:'tag'},q.sub)),
      h('h3',{},'Fundamento'),h('p',{},q.why),sourceBlock(q))];
}
function advanceSession(){
  const s=session;if(!s||s.done)return;
  const N=s.items.length,it=s.items[s.i];
  if(!s.exam&&it.pick===null)return;
  if(s.i<N-1){s.i++}else{if(s.exam)s.items.filter(x=>x.pick!==null).forEach(record);s.done=true}
  render();scrollTo(0,0);
}
function viewSession(){
  const s=session,N=s.items.length;
  if(s.done){const ok=s.items.filter(x=>x.pick===x.q.ans).length,bad=s.items.filter(x=>x.pick!==x.q.ans);
    return [h('section',{class:'panel'},h('h2',{},'Resultado'),h('p',{class:'score'},ok+' / '+N),h('p',{class:'muted'},Math.round(100*ok/N)+'% de acierto'),
      h('div',{class:'row'},bad.length>0&&h('button',{type:'button',class:'btn',onclick:()=>begin(bad,false)},'Repasar las '+bad.length+' falladas'),h('button',{type:'button',class:'btn sec',onclick:()=>{session=null;render()}},'Volver a mis bancos'))),
      ...s.items.map((it,i)=>h('details',{class:'panel',open:s.exam&&it.pick!==it.q.ans},h('summary',{},(it.pick===it.q.ans?'✓ ':'✗ ')+(i+1)+'. '+it.q.stem.slice(0,90)+(it.q.stem.length>90?'…':'')),h('div',{class:'detail-body'},card(it,true,()=>{}))))];
  }
  const it=s.items[s.i],reveal=!s.exam&&it.pick!==null;
  return [h('div',{class:'row'},h('strong',{class:'grow'},'Pregunta '+(s.i+1)+' de '+N),h('button',{type:'button',class:'btn quiet sm',onclick:()=>{session=null;render()}},'Salir')),
    h('div',{class:'bar'},h('i',{style:'width:'+(100*(s.i+1)/N)+'%'})),
    ...card(it,reveal,o=>{it.pick=o;if(!s.exam)record(it);render()}),
    h('div',{class:'row'},s.exam&&s.i>0&&h('button',{type:'button',class:'btn quiet',onclick:()=>{s.i--;render()}},'Anterior'),
      h('button',{type:'button',class:'btn',disabled:!s.exam&&it.pick===null,onclick:advanceSession},s.i<N-1?'Siguiente':'Terminar'),
      confirmBtn('q'+it.q.id,'Eliminar pregunta',async()=>{const b=S.banks.get(it.bid);b.questions=b.questions.filter(x=>x.id!==it.q.id);await saveBank(it.bid);s.items.splice(s.i,1);if(!s.items.length)session=null;else if(s.i>=s.items.length)s.i=s.items.length-1;render()})),
    h('p',{class:'kbd-hint'},'Atajos: teclas A–E o 1–5 para responder · Enter para avanzar')];
}
async function loadExample(){
  const text='Ejemplo de apendicitis aguda. La causa más frecuente de apendicitis aguda en adultos es la obstrucción de la luz apendicular por un fecalito.\n\nLa obstrucción eleva la presión intraluminal, compromete el drenaje venoso y linfático y favorece la proliferación bacteriana.\n\nEl dolor suele iniciar en la región periumbilical y luego migra a la fosa iliaca derecha, cuando se irrita el peritoneo parietal.';
  const ps=toPassages(textUnits(text));await addSource('Ejemplo: apendicitis',ps);
  const mk=(stem,opts,why,each,cita)=>({id:uid(),stem,opts,ans:0,why,each,cita,sub:'Ejemplo',ev:evidence('Ejemplo: apendicitis',ps,locate(ps,0,cita,ps.map((_,i)=>i)))});
  const bid=uid();S.banks.set(bid,{name:'Ejemplo: apendicitis',topic:'Ejemplo',created:Date.now(),questions:[
    mk('¿Cuál es la causa más frecuente de apendicitis aguda en adultos?',['Obstrucción por fecalito','Torsión del mesoapéndice','Traumatismo abdominal','Isquemia arterial primaria'],'La obstrucción de la luz inicia el proceso inflamatorio.',['Es la causa señalada en la fuente.','La fuente no la plantea como causa.','La fuente no la plantea como causa.','El compromiso vascular descrito es secundario a la obstrucción.'],'La causa más frecuente de apendicitis aguda en adultos es la obstrucción de la luz apendicular por un fecalito.'),
    mk('Un paciente refiere dolor periumbilical que luego se localiza en fosa iliaca derecha. ¿Qué explica la migración?',['Irritación del peritoneo parietal','Perforación gástrica','Cólico ureteral','Distensión de la vesícula'],'Al comprometerse el peritoneo parietal el dolor se vuelve somático y localizado.',['Es el mecanismo descrito.','No corresponde a esta secuencia.','No corresponde a esta secuencia.','No corresponde a esta secuencia.'],'luego migra a la fosa iliaca derecha, cuando se irrita el peritoneo parietal.')]});
  await saveBank(bid);picked.add(bid);tab='bancos';render();
}
function render(){
  $('nav').hidden=!!session;
  $('nav').replaceChildren(...[
    ['fuentes','1','Fuentes ('+S.sources.size+')'],
    ['crear','2','Crear'],
    ['bancos','3','Practicar ('+S.banks.size+')']
  ].map(([k,num,t])=>h('button',{type:'button',role:'tab','aria-selected':String(tab===k),onclick:()=>{tab=k;flash='';confirmKey='';render()}},h('span',{class:'step-num','aria-hidden':'true'},num),t)));
  const body=session?viewSession():tab==='fuentes'?viewSources():tab==='crear'?viewCreate():viewBanks();
  $('view').replaceChildren(...[flash&&!session&&h('div',{class:'note',role:'status'},flash),...body].filter(Boolean));
}

function initShortcuts(){
  document.addEventListener('keydown',e=>{
    if(!session||session.done||$('settings-dialog').open)return;
    if(e.target&&/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))return;
    const it=session.items[session.i];if(!it)return;
    const reveal=!session.exam&&it.pick!==null;
    const key=e.key.toUpperCase();
    const idx='ABCDEFGH'.indexOf(key)>=0?'ABCDEFGH'.indexOf(key):'12345678'.indexOf(key);
    if(idx>=0&&idx<it.order.length&&!reveal){
      e.preventDefault();
      it.pick=it.order[idx];
      if(!session.exam)record(it);
      render();
      return;
    }
    if(e.key==='Enter'&&!e.shiftKey&&(session.exam||it.pick!==null)){
      if(e.target&&e.target.tagName==='BUTTON')return;
      e.preventDefault();
      advanceSession();
    }
  });
}

async function boot(){
  initTheme();
  initShortcuts();
  $('settings-btn').addEventListener('click',openSettings);
  $('settings-close').addEventListener('click',()=>$('settings-dialog').close());

  if(!location.hostname.endsWith('.github.io')){
    try{
      const st=await fetch('/api/gemini/status');
      if(st.ok){const d=await st.json();serverGeminiReady=!!(d&&d.configured);serverDbReady=!!(d&&d.storage)}
    }catch{}
  }

  document.addEventListener('visibilitychange',async()=>{
    if(document.hidden||storageMode!=='local'||!serverDbReady||session||job||$('settings-dialog').open)return;
    try{await loadFromDb(db,base);render()}catch{}
  });

  const cfg=getStoredFirebaseConfig();
  if(cfg){
    try{
      fb=await createFirebaseBackend(cfg);
      await activateLocalStorage();
      if(S.banks.size)tab='bancos';
      render();
      fb.authMod.onAuthStateChanged(fb.auth,u=>{
        if(u)activateGoogleUser(u);
        else{fbUser=null;updateCloudStatus();if($('settings-dialog').open)renderSettings()}
      });
      return;
    }catch(e){
      fb=null;
      warn('No se pudo inicializar Firebase ('+(e.message||'revisa Configuración')+'). Usando almacenamiento local.',true);
    }
  }
  await activateLocalStorage();
  if(S.banks.size)tab='bancos';
  render();
}
boot();
})();
