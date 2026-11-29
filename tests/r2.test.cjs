const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const r2=()=>require('../dist/utils/r2.util');

// Local stand-in for the R2 S3 endpoint; tests never use real keys or the network.
const requests=[];let respond=null,server;
before(async()=>{
 server=http.createServer((req,res)=>{
  const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
   const entry={method:req.method,url:req.url,headers:req.headers,body:Buffer.concat(chunks)};requests.push(entry);
   if(respond)return respond(entry,res);
   res.writeHead(200);res.end();
  });
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
});
after(async()=>{await new Promise(r=>server.close(r));});
beforeEach(()=>{
 requests.length=0;respond=null;
 process.env.R2_ENDPOINT=`http://127.0.0.1:${server.address().port}`;
 process.env.R2_ACCESS_KEY_ID='test-ak';process.env.R2_SECRET_ACCESS_KEY='test-sk';process.env.R2_PUBLIC_BUCKET='lah-public-media';
 delete process.env.R2_ACCOUNT_ID;
});
const name='11111111-1111-4111-8111-111111111111.png';

test('r2Config returns null unless keys are set and strips the trailing slash',()=>{
 const {r2Config}=r2();
 for(const key of ['R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY']){
  const saved=process.env[key];delete process.env[key];
  try{assert.equal(r2Config(),null,key);}finally{process.env[key]=saved;}
 }
 delete process.env.R2_ENDPOINT;assert.equal(r2Config(),null,'no endpoint and no account id');
 process.env.R2_ACCOUNT_ID='abc';assert.equal(r2Config().endpoint,'https://abc.r2.cloudflarestorage.com');
 process.env.R2_ENDPOINT='http://x/';assert.equal(r2Config().endpoint,'http://x');
 delete process.env.R2_PUBLIC_BUCKET;assert.equal(r2Config().bucket,'lah-public-media');
 assert.equal(r2Config().accessKeyId,'test-ak');
});

test('putObject signs a PUT with type and cache headers',async()=>{
 const {r2Config,putObject}=r2();
 const data=Buffer.from([1,2,3,4,5]);
 await putObject(r2Config(),name,data,'image/png','public, max-age=604800');
 assert.equal(requests.length,1);
 const [put]=requests;
 assert.equal(put.method,'PUT');assert.equal(put.url,'/lah-public-media/'+name);
 assert.match(put.headers.authorization,/^AWS4-HMAC-SHA256 Credential=test-ak\//);
 assert.match(put.headers.authorization,/\/auto\/s3\/aws4_request/);
 assert.equal(put.headers['content-type'],'image/png');
 assert.equal(put.headers['cache-control'],'public, max-age=604800');
 assert.deepEqual(put.body,data);
});

test('deleteObject sends DELETE and treats 404 as success',async()=>{
 const {r2Config,deleteObject}=r2();
 respond=(_e,res)=>{res.writeHead(204);res.end();};
 await deleteObject(r2Config(),name);
 respond=(_e,res)=>{res.writeHead(404);res.end('<Error><Code>NoSuchKey</Code></Error>');};
 await deleteObject(r2Config(),name);
 assert.deepEqual(requests.map(r=>[r.method,r.url]),[['DELETE','/lah-public-media/'+name],['DELETE','/lah-public-media/'+name]]);
});

test('listObjects follows continuation tokens across pages',async()=>{
 const {r2Config,listObjects}=r2();
 respond=(entry,res)=>{
  const page2=entry.url.includes('continuation-token=');
  const keys=page2?['c.png']:['a.png','b.mp4'];
  res.writeHead(200,{'Content-Type':'application/xml'});
  res.end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>lah-public-media</Name>${keys.map(k=>`<Contents><Key>${k}</Key><Size>1</Size></Contents>`).join('')}<IsTruncated>${page2?'false':'true'}</IsTruncated>${page2?'':'<NextContinuationToken>a+b/c=</NextContinuationToken>'}</ListBucketResult>`);
 };
 assert.deepEqual(await listObjects(r2Config()),['a.png','b.mp4','c.png']);
 assert.equal(requests.length,2);
 for(const r of requests){assert.equal(r.method,'GET');assert.ok(r.url.startsWith('/lah-public-media?'));assert.match(r.url,/list-type=2/);}
 assert.match(requests[1].url,/continuation-token=a%2Bb%2Fc%3D/);
});

test('listObjects rejects a listing that is not a complete S3 result',async()=>{
 const {r2Config,listObjects}=r2();
 // A 200 from something that is not R2 (proxy/HTML page) must not read as an empty bucket.
 respond=(_e,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end('<html>ok</html>');};
 await assert.rejects(listObjects(r2Config()),{name:'R2Error',code:0});
 // Truncated without a continuation token must not read as "all pages done".
 respond=(_e,res)=>{res.writeHead(200);res.end('<ListBucketResult><Contents><Key>a.png</Key></Contents><IsTruncated>true</IsTruncated></ListBucketResult>');};
 await assert.rejects(listObjects(r2Config()),{name:'R2Error',code:0});
});

test('R2 errors throw R2Error with only the status',async()=>{
 const {r2Config,putObject,listObjects}=r2();
 respond=(_e,res)=>{res.writeHead(403,{'Content-Type':'application/xml'});res.end(`<Error><Code>AccessDenied</Code><Resource>${process.env.R2_ENDPOINT}/lah-public-media/${name}</Resource></Error>`);};
 const err=await putObject(r2Config(),name,Buffer.from([1]),'image/png','public, max-age=604800').catch(e=>e);
 assert.equal(err.name,'R2Error');assert.equal(err.code,403);assert.equal(err.message,'R2 request failed');
 assert.ok(!String(err).includes('127.0.0.1'));assert.ok(!(err.stack||'').includes('127.0.0.1'));
 await assert.rejects(listObjects(r2Config()),{name:'R2Error',code:403});
 // 5xx answers fail at once with their status (no client-side retry loop).
 requests.length=0;respond=(_e,res)=>{res.writeHead(503);res.end();};
 const started=Date.now();
 await assert.rejects(putObject(r2Config(),name,Buffer.from([1]),'image/png','x'),{name:'R2Error',code:503});
 assert.equal(requests.length,1);assert.ok(Date.now()-started<2000);
 // Network failure (nothing listening) reports code 0.
 process.env.R2_ENDPOINT='http://127.0.0.1:9';
 await assert.rejects(putObject(r2Config(),name,Buffer.from([1]),'image/png','x'),{name:'R2Error',code:0});
});
