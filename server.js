// Zenvora server: zero dependencies. Needs Node >= 22.13 (built-in SQLite, fetch).
const http=require("node:http"),fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {DatabaseSync}=require("node:sqlite");
const PORT=process.env.PORT||3000,DATA=process.env.DATA_DIR||path.join(__dirname,"data");
const SECRET=process.env.JWT_SECRET||(console.warn("WARNING: set JWT_SECRET in production"),"dev-secret-change-me");
const KEY=process.env.ANTHROPIC_API_KEY,MODEL=process.env.AI_MODEL||"claude-sonnet-5-5",MOCK=process.env.MOCK_AI==="1";
fs.mkdirSync(DATA,{recursive:true});
const db=new DatabaseSync(path.join(DATA,"zenvora.db"));
db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,pw TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS state(uid INTEGER PRIMARY KEY,json TEXT,updated INTEGER);
CREATE TABLE IF NOT EXISTS seen(uid INTEGER,h TEXT,PRIMARY KEY(uid,h));`);
const b64=b=>Buffer.from(b).toString("base64url");
const sign=p=>{const h=b64(JSON.stringify({u:p,e:Date.now()+30*864e5}));return h+"."+crypto.createHmac("sha256",SECRET).update(h).digest("base64url")};
function verify(t){try{const[h,s]=t.split(".");const x=crypto.createHmac("sha256",SECRET).update(h).digest("base64url");if(s.length!==x.length||!crypto.timingSafeEqual(Buffer.from(s),Buffer.from(x)))return null;const p=JSON.parse(Buffer.from(h,"base64url"));return p.e>Date.now()?p.u:null}catch{return null}}
const hash=(pw,salt=crypto.randomBytes(16).toString("hex"))=>salt+":"+crypto.scryptSync(pw,salt,32).toString("hex");
const check=(pw,s)=>{const[salt]=s.split(":");const a=Buffer.from(hash(pw,salt)),b=Buffer.from(s);return a.length===b.length&&crypto.timingSafeEqual(a,b)};
const hits=new Map();const limited=(k,n,ms)=>{const t=Date.now(),a=(hits.get(k)||[]).filter(x=>t-x<ms);a.push(t);hits.set(k,a);return a.length>n};
const LV=["Absolute Beginner","Elementary","Intermediate","Upper Intermediate","Advanced"];
/* ---------- AI ---------- */
async function callAI(prompt,system="You are a precise, kind English tutor. Reply with valid JSON only.",max=1800){
 if(MOCK)return mock(prompt);
 if(!KEY)throw Object.assign(new Error("Server has no ANTHROPIC_API_KEY"),{code:503});
 const r=await fetch("https://api.anthropic.com/v1/messages",{method:"POST",headers:{"content-type":"application/json","x-api-key":KEY,"anthropic-version":"2023-06-01"},body:JSON.stringify({model:MODEL,max_tokens:max,system,messages:[{role:"user",content:prompt}]})});
 if(!r.ok)throw Object.assign(new Error("AI error "+r.status),{code:502});
 const j=await r.json();return (j.content||[]).map(c=>c.text||"").join("");
}
const parseJSON=t=>{t=String(t).replace(/```json|```/g,"").trim();const a=t.search(/[\[{]/),z=Math.max(t.lastIndexOf("}"),t.lastIndexOf("]"));return JSON.parse(t.slice(a,z+1))};
function mock(p){if(/multiple-choice/.test(p)){const n=+(p.match(/Create (\d+)/)||[0,3])[1];return JSON.stringify({qs:Array.from({length:n},(_,i)=>({q:"Mock question "+Math.random().toString(36).slice(2,7)+" #"+i,options:["A","B","C","D"],answer:i%4,explain:"Mock explanation"}))})}
 return JSON.stringify({reply:"Nice! Tell me more.",better:"",fix:"",simple:"x",native:"x",examples:[],mistakes:[],practice:[],words:[],plan:["Day 1"],tip:"Keep going",report:"Good week"})}
/* ---------- adaptive engine ---------- */
function difficulty(S){const q=(S.quiz||[]).slice(-6),t=q.reduce((a,b)=>a+b.t,0),acc=t?q.reduce((a,b)=>a+b.s,0)/t:null,base=Math.max(0,Math.min(4,S.lvl|0));
 let lv=base,hint="matched to the learner’s level";
 if(acc!==null&&q.length>=2){if(acc>=.85){lv=Math.min(4,base+1);hint="stretching: slightly harder than usual"}else if(acc<.5){lv=Math.max(0,base-1);hint="supportive: easier, simple vocabulary"}}
 return{lv,acc,hint,weak:Object.keys(S.weak||{}).slice(0,3)}}
async function questions(uid,S,topic,n){
 const d=difficulty(S),seen=new Set(db.prepare("SELECT h FROM seen WHERE uid=? ORDER BY rowid DESC LIMIT 300").all(uid).map(r=>r.h));
 const lang=S.lang&&S.lang!=="English only"?S.lang:"simple English";
 const p=`Create ${n} multiple-choice English questions on "${topic}" for a ${LV[d.lv]} learner (${d.hint}). Include some on weak areas: ${d.weak.join(", ")||"none"}. If a question is a listening one, put the sentence to be read aloud in "audio". Exactly 4 options, one correct. Explanation in ${lang} plus English. JSON: {"qs":[{"q":"","audio":"","options":["","","",""],"answer":0,"explain":""}]}`;
 let out=[];
 for(let tries=0;tries<2&&out.length<n;tries++){try{const r=parseJSON(await callAI(p+(tries?" Make them different.":"")));
  for(const x of r.qs||[]){const h=crypto.createHash("sha1").update(String(x.q).toLowerCase().trim()).digest("hex");
   if(x&&x.q&&Array.isArray(x.options)&&x.options.length===4&&Number.isInteger(x.answer)&&x.answer>=0&&x.answer<4&&!seen.has(h)&&!out.some(o=>o.h===h))out.push({...x,h})}}catch(e){if(e.code===503)throw e}}
 out=out.slice(0,n);const ins=db.prepare("INSERT OR IGNORE INTO seen(uid,h) VALUES(?,?)");out.forEach(x=>ins.run(uid,x.h));
 return{level:LV[d.lv],hint:d.hint,qs:out.map(({h,...x})=>x)}}
/* ---------- http ---------- */
const MIME={".html":"text/html",".js":"text/javascript",".json":"application/json",".webmanifest":"application/manifest+json",".png":"image/png",".svg":"image/svg+xml"};
const send=(res,c,o)=>{res.writeHead(c,{"content-type":"application/json","cache-control":"no-store"});res.end(JSON.stringify(o))};
const body=req=>new Promise((ok,no)=>{let b="";req.on("data",c=>{b+=c;if(b.length>2e6){no(new Error("too big"));req.destroy()}});req.on("end",()=>{try{ok(b?JSON.parse(b):{})}catch(e){no(e)}})});
const server=http.createServer(async(req,res)=>{
 try{const u=new URL(req.url,"http://x");
 res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Referrer-Policy","same-origin");res.setHeader("Permissions-Policy","microphone=(self)");
 if(u.pathname.startsWith("/api/")){
  const ip=req.socket.remoteAddress;
  if(limited("ip"+ip,120,6e4))return send(res,429,{error:"Too many requests"});
  if(u.pathname==="/api/health")return send(res,200,{ok:true,ai:MOCK?"mock":!!KEY});
  const b=req.method==="POST"||req.method==="PUT"?await body(req):{};
  if(u.pathname==="/api/register"||u.pathname==="/api/login"){
   if(limited("auth"+ip,15,6e4))return send(res,429,{error:"Too many attempts"});
   const email=String(b.email||"").trim().toLowerCase(),pw=String(b.password||"");
   if(!/^\S+@\S+\.\S+$/.test(email)||pw.length<8)return send(res,400,{error:"Use a valid email and a password of 8+ characters"});
   if(u.pathname==="/api/register"){if(db.prepare("SELECT 1 FROM users WHERE email=?").get(email))return send(res,409,{error:"Email already registered"});
    const r=db.prepare("INSERT INTO users(email,pw,created) VALUES(?,?,?)").run(email,hash(pw),Date.now());return send(res,200,{token:sign(Number(r.lastInsertRowid))})}
   const row=db.prepare("SELECT id,pw FROM users WHERE email=?").get(email);if(!row||!check(pw,row.pw))return send(res,401,{error:"Wrong email or password"});return send(res,200,{token:sign(row.id)})}
  const uid=verify((req.headers.authorization||"").replace("Bearer ",""));if(!uid)return send(res,401,{error:"Please sign in"});
  if(u.pathname==="/api/state"){if(req.method==="GET"){const r=db.prepare("SELECT json FROM state WHERE uid=?").get(uid);return send(res,200,{state:r?JSON.parse(r.json):null})}
   if(req.method==="PUT"){db.prepare("INSERT INTO state(uid,json,updated) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET json=excluded.json,updated=excluded.updated").run(uid,JSON.stringify(b.state||{}),Date.now());return send(res,200,{ok:true})}}
  if(u.pathname==="/api/delete"&&req.method==="POST"){db.prepare("DELETE FROM state WHERE uid=?").run(uid);db.prepare("DELETE FROM seen WHERE uid=?").run(uid);if(b.account)db.prepare("DELETE FROM users WHERE id=?").run(uid);return send(res,200,{ok:true})}
  if(limited("ai"+uid,40,6e4))return send(res,429,{error:"Slow down a little 🙂"});
  const st=()=>{const r=db.prepare("SELECT json FROM state WHERE uid=?").get(uid);return r?JSON.parse(r.json):{}};
  if(u.pathname==="/api/questions"){const n=Math.max(1,Math.min(8,+b.count||5));return send(res,200,await questions(uid,{...st(),...(b.state||{})},String(b.topic||"General English").slice(0,200),n))}
  if(u.pathname==="/api/ai"){return send(res,200,{data:parseJSON(await callAI(String(b.prompt||"").slice(0,6000)+"\nReturn ONLY valid JSON, no markdown."))})}
  return send(res,404,{error:"Not found"})}
 let f=path.normalize(path.join(__dirname,"public",u.pathname==="/"?"index.html":u.pathname));
 if(!f.startsWith(path.join(__dirname,"public"))||!fs.existsSync(f)||fs.statSync(f).isDirectory())f=path.join(__dirname,"public","index.html");
 res.writeHead(200,{"content-type":MIME[path.extname(f)]||"application/octet-stream","cache-control":path.basename(f)==="sw.js"?"no-cache":"public,max-age=300"});fs.createReadStream(f).pipe(res);
 }catch(e){send(res,e.code>=400&&e.code<600?e.code:500,{error:e.code===503?e.message:"Server error — please try again"});if(!e.code)console.error(e)}});
if(require.main===module)server.listen(PORT,()=>console.log("Zenvora on :"+PORT));
module.exports={server,difficulty};
