const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { createServer } = require('../server');
const demoDir = path.join(__dirname,'../demo/adapter');
async function withServer(demo, callback) {
  const server=createServer({demo});server.listen(0,'127.0.0.1');await once(server,'listening');
  try { await callback('http://127.0.0.1:'+server.address().port); } finally { await new Promise(resolve=>server.close(resolve)); }
}
test('fixture HTTP endpoints: fixed synthetic film and two episodes, headers, precise start times', async()=>withServer(true, async base=>{
  const status=await(await fetch(base+'/adapter-demo/status')).json();assert.deepEqual(status.seek,[-30,-10,10,30]);assert.equal(status.adapterVersion,'4.1');
  for(const [clip,id] of Object.entries({movie:1001,'episode-1':1002,'episode-2':1003})){
    const r=await fetch(base+'/adapter-demo/player?clip='+clip+'&startAt=12.345');assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/media-src 'self'/);assert.equal(r.headers.get('x-content-type-options'),'nosniff');const body=await r.text();assert.ok(body.includes('data-video-id="'+id+'"'));assert.ok(body.includes('data-start-at="12.345"'));assert.ok(body.includes('/demo-media/'+clip+'.mp4'));assert.ok(!body.includes('__CLIP__'));
  }
  const script=await fetch(base+'/adapter-demo/player.js');assert.equal(script.status,200);assert.match(script.headers.get('content-type'),/javascript/);
  const head=await fetch(base+'/adapter-demo/player?clip=movie&startAt=0',{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
}));
test('malformed, arbitrary URLs, invalid times, unknown and duplicate query fields are rejected',async()=>withServer(true,async base=>{
  for(const q of ['clip=constructor&startAt=0','clip=movie&startAt=76','clip=movie&startAt=-1','clip=movie&startAt=1e1','clip=movie&startAt=0&url=https://example.com','clip=movie&clip=episode-2','clip=movie','clip=movie&startAt=%22','clip=movie&startAt=0.1234'])assert.equal((await fetch(base+'/adapter-demo/player?'+q)).status,400,q);
  assert.equal((await fetch(base+'/adapter-demo/unknown')).status,404);
}));
test('console embeds exact parent script and CSP hash, preserves old demo manifest/streams',async()=>withServer(true,async base=>{
  const r=await fetch(base+'/adapter-demo/console');assert.equal(r.status,200);const h=await r.text();const js=fs.readFileSync(path.join(demoDir,'console.js'),'utf8');const hash=createHash('sha256').update(js).digest('base64');assert.ok(h.includes("script-src 'sha256-"+hash+"'"));assert.ok(h.includes(js));assert.ok(h.includes('data-episode-two="0"'));
  const manifest=await(await fetch(base+'/manifest.json')).json();assert.equal(manifest.version,'3.2.0');assert.equal(manifest.id,'com.eugenio.helloview.native.demo');
  const s=await(await fetch(base+'/stream/movie/helloview-demo%3Amovie.json')).json();assert.equal(s.streams.length,3);assert.ok(s.streams[2].externalUrl.endsWith('/adapter-demo/player?clip=movie&startAt=0'));
}));
test('adapter pages and fixture status are inaccessible in production',async()=>withServer(false,async base=>{
  for(const endpoint of ['status','console','player.js','player?clip=movie&startAt=0'])assert.equal((await fetch(base+'/adapter-demo/'+endpoint)).status,404);
}));
function child(startAt=0) {
  const listeners={}, hostEvents=[], parent={postMessage:(data,target)=>hostEvents.push({data:JSON.parse(JSON.stringify(data)),target})};
  const origin='https://helloview-native-demo.onrender.com';
  const video={currentTime:0,duration:75,addEventListener:(event,fn)=>listeners[event]=fn,pause(){listeners.pause?.();}};
  const window={parent,location:{origin},addEventListener:(event,fn)=>listeners[event]=fn};
  vm.runInNewContext(fs.readFileSync(path.join(demoDir,'player.js'),'utf8'),{window,document:{getElementById:id=>id==='video'?video:{dataset:{videoId:'1001',startAt:String(startAt)}}}});
  const command=(delta,override={})=>listeners.message({origin:'null',source:parent,data:{type:'HV_DEMO_COMMAND',video_id:1001,action:'seekBy',delta},...override});
  return{listeners,hostEvents,video,parent,command};
}
test('real child command handler clamps ±10/30 without changing media URL and reports confirmed seek',()=>{
  const f=child(31.125);f.listeners.loadedmetadata();assert.equal(f.video.currentTime,31.125);assert.equal(f.hostEvents.at(-1).data.data.event,'timeupdate');
  for(const [delta,expected] of [[10,41.125],[-30,11.125],[-30,0],[30,30],[30,60],[30,74.9],[-10,64.9]]){const before=f.video.currentTime;f.command(delta);assert.ok(Math.abs(f.video.currentTime-expected)<1e-8);if (before!==f.video.currentTime) {f.listeners.seeked();assert.equal(f.hostEvents.at(-1).data.data.event,'seeked');} else assert.equal(f.hostEvents.at(-1).data.data.event,'timeupdate');}
  assert.ok(f.hostEvents.every(x=>x.target==='*'));
});
test('child rejects wrong window/origin/id/unsupported delta and pre-metadata commands',()=>{
  const f=child();f.command(10);assert.equal(f.video.currentTime,0);f.listeners.loadedmetadata();
  for(const override of [{source:{}},{origin:'https://example.com'},{data:{type:'HV_DEMO_COMMAND',video_id:1002,action:'seekBy',delta:10}}])f.command(10,override);
  f.command(999);f.command('10');assert.equal(f.video.currentTime,0);f.command(10);assert.equal(f.video.currentTime,10);
});
