const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const crypto=require('node:crypto');
process.env.DATABASE_URL=require('../scripts/local-test-db.cjs');
process.env.DB_SSL='false';
const app=require('../dist/index').default;
const db=require('../dist/utils/db.util').default;
const {signPartnerJwt,verifyPartnerJwt}=require('../dist/utils/partnerJwt.util');

const USER='fixture-vietqr-user',PASS='fixture:pass-with-colon',SECRET='x'.repeat(48);
const setEnv=()=>{process.env.VIETQR_PARTNER_USERNAME=USER;process.env.VIETQR_PARTNER_PASSWORD=PASS;process.env.VIETQR_PARTNER_JWT_SECRET=SECRET;};
const clearEnv=()=>{for(const k of ['VIETQR_PARTNER_USERNAME','VIETQR_PARTNER_PASSWORD','VIETQR_PARTNER_JWT_SECRET']) delete process.env[k];};
let server,url;
before(async()=>{server=http.createServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));url=`http://127.0.0.1:${server.address().port}/api/vietqr/api/token_generate`;});
after(async()=>{clearEnv();await new Promise(r=>server.close(r));await db.destroy();});
const basic=(u,p)=>'Basic '+Buffer.from(`${u}:${p}`).toString('base64');
const call=(authorization)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...(authorization?{Authorization:authorization}:{})}});
const b64=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
const forge=(header,payload,secret=SECRET)=>{const data=b64(header)+'.'+b64(payload);return data+'.'+crypto.createHmac('sha512',secret).update(data).digest('base64url');};

test('token_generate returns 503 when partner env is missing or secret is short',async()=>{
  clearEnv();
  let r=await call(basic(USER,PASS));assert.equal(r.status,503);assert.deepEqual(await r.json(),{status:'FAILED',message:'SERVICE_NOT_CONFIGURED'});
  setEnv();process.env.VIETQR_PARTNER_JWT_SECRET='short';
  r=await call(basic(USER,PASS));assert.equal(r.status,503);
});

test('token_generate rejects missing, malformed and wrong Basic credentials with 401',async()=>{
  setEnv();
  for(const auth of [undefined,'Bearer abc','Basic','Basic !!!',basic(USER,'wrong'),basic('wrong',PASS),basic(USER,PASS+'x'),'Basic '+Buffer.from(USER).toString('base64')]) {
    const r=await call(auth);assert.equal(r.status,401,String(auth));
    const body=await r.json();assert.deepEqual(body,{status:'FAILED',message:'INVALID_CREDENTIALS'});
    assert.equal(r.headers.get('cache-control'),'no-store');
  }
});

test('token_generate returns a Bearer HS512 token valid for 300 seconds',async()=>{
  setEnv();
  const r=await call(basic(USER,PASS));assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
  const body=await r.json();
  assert.deepEqual(Object.keys(body).sort(),['access_token','expires_in','token_type']);
  assert.equal(body.token_type,'Bearer');assert.equal(body.expires_in,300);
  const [h,p]=body.access_token.split('.').map((part,i)=>i<2?JSON.parse(Buffer.from(part,'base64url').toString()):part);
  assert.equal(h.alg,'HS512');assert.equal(p.aud,'vietqr');assert.equal(p.iss,'lah-api');assert.equal(p.exp-p.iat,300);
  assert.equal(verifyPartnerJwt(SECRET,body.access_token,Math.floor(Date.now()/1000)),true);
});

test('verifyPartnerJwt rejects alg none, wrong alg, wrong aud/iss, expired, tampered and wrong secret',()=>{
  const now=1_800_000_000;
  const {token,expiresIn}=signPartnerJwt(SECRET,now);assert.equal(expiresIn,300);
  assert.equal(verifyPartnerJwt(SECRET,token,now+299),true);
  assert.equal(verifyPartnerJwt(SECRET,token,now+300),false);
  assert.equal(verifyPartnerJwt('y'.repeat(48),token,now),false);
  const [h,p,s]=token.split('.');
  const payload=JSON.parse(Buffer.from(p,'base64url').toString());
  assert.equal(verifyPartnerJwt(SECRET,`${h}.${b64({...payload,exp:now+9999})}.${s}`,now),false);
  assert.equal(verifyPartnerJwt(SECRET,b64({alg:'none',typ:'JWT'})+'.'+p+'.',now),false);
  assert.equal(verifyPartnerJwt(SECRET,forge({alg:'HS256',typ:'JWT'},payload),now),false);
  assert.equal(verifyPartnerJwt(SECRET,forge({alg:'HS512',typ:'JWT'},{...payload,aud:'other'}),now),false);
  assert.equal(verifyPartnerJwt(SECRET,forge({alg:'HS512',typ:'JWT'},{...payload,iss:'other'}),now),false);
  for(const bad of ['','a.b','a.b.c.d','!!!.!!!.!!!']) assert.equal(verifyPartnerJwt(SECRET,bad,now),false);
});

test('token_generate is rate limited (last test: consumes the limiter)',async()=>{
  setEnv();
  let status=0;
  for(let i=0;i<31&&status!==429;i++) status=(await call(basic(USER,'wrong'))).status;
  assert.equal(status,429);
});
