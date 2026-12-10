const fs=require('fs'),path=require('path');
const env=Object.fromEntries(fs.readFileSync(path.join(__dirname,'demo-shots.env'),'utf8').trim().split(/\r?\n/).map(l=>l.split(/=(.*)/s).slice(0,2)));
(async()=>{const out={};
for(const [k,email,pw] of [['admin',env.ADMIN_EMAIL,env.ADMIN_PASSWORD],['asha','asha@demo.test',env.RIDER_PASSWORD]]){
const r=await fetch('http://localhost:3099/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:pw})});
const j=await r.json(); out[k]={token:j.token,user:j.user};}
fs.writeFileSync(path.join(__dirname,'sessions.json'),JSON.stringify(out));console.log('ok');})();
