// render-trailer.mjs — Step 2 pipeline driver:
//  A) synthesize soundtrack.wav (render-audio.mjs)
//  B) extract 30fps JPEG frames from trailer/raw/*.mp4
//  C) serve trailer/ over localhost
//  D) render 960 frames via stage.html -> pipe into ffmpeg + soundtrack
//  E) ffprobe report + preview PNGs
import { chromium } from 'playwright';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const RAW = join(HERE, 'raw');
const FRAMES = join(RAW, 'frames');
const PREVIEW = join(RAW, 'preview');
const OUT_MP4 = join(HERE, 'subq-invaders-x-trailer.mp4');
const FFMPEG = '/home/grokbot/.hermes/tools/ffmpeg-9.0.1-linux-x64/bin/ffmpeg';
const FFPROBE = '/home/grokbot/.hermes/tools/ffmpeg-9.0.1-linux-x64/bin/ffprobe';
const CHROME = process.env.CHROME_PATH
  || `${process.env.HOME}/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`;
const CHROME_ENV = {
  ...process.env,
  LD_LIBRARY_PATH: `${process.env.HOME}/.local/chrome-libs/usr/lib/x86_64-linux-gnu:${process.env.HOME}/.local/chrome-libs/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}`,
};
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript',
  '.json':'application/json', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.png':'image/png' };

const run = (cmd, args, opts={}) => spawnSync(cmd, args, { stdio:'inherit', ...opts });

// ---------- A: audio ----------
console.log('== A: rendering soundtrack ==');
if (process.env.SKIP_AUDIO !== '1') {
  const r = spawnSync('node', [join(HERE,'render-audio.mjs')], { stdio:'inherit' });
  if (r.status !== 0) throw new Error('render-audio.mjs failed');
} else console.log('   (SKIP_AUDIO=1 — reusing existing soundtrack.wav)');
const wavProbe = execFileSync(FFPROBE, ['-v','error','-show_entries','format=duration','-of','csv=p=0', join(RAW,'soundtrack.wav')]).toString().trim();
console.log(`   soundtrack.wav duration = ${wavProbe}s`);
if (Math.abs(parseFloat(wavProbe) - 32.0) > 0.1) throw new Error('soundtrack duration off');

// ---------- B: frame extraction ----------
console.log('== B: extracting frames ==');
mkdirSync(FRAMES, { recursive:true });
const manifest = {};
const clips = readdirSync(RAW).filter(f => f.endsWith('.mp4')).sort();
for (const f of clips) {
  const name = f.replace(/\.mp4$/,'');
  const dir = join(FRAMES, name);
  mkdirSync(dir, { recursive:true });
  const outPattern = join(dir, '%04d.jpg');
  if (process.env.SKIP_FRAMES !== '1' || readdirSync(dir).filter(x=>x.endsWith('.jpg')).length === 0) {
    const r = run(FFMPEG, ['-y','-v','error','-i', join(RAW,f), '-vf','fps=30','-q:v','2','-start_number','0', outPattern]);
    if (r.status !== 0) throw new Error(`ffmpeg frame extract failed for ${f}`);
  }
  const count = readdirSync(dir).filter(x=>x.endsWith('.jpg')).length;
  manifest[name] = { count };
  console.log(`   ${name}: ${count} frames`);
}
writeFileSync(join(FRAMES,'index.json'), JSON.stringify(manifest));

// ---------- C: static server ----------
console.log('== C: starting static server ==');
const server = createServer((req,res)=>{
  const urlPath = decodeURIComponent(new URL(req.url,'http://x').pathname);
  const fp = join(HERE, urlPath === '/' ? 'stage.html' : urlPath);
  if (!fp.startsWith(HERE)) { res.writeHead(403); res.end(); return; }
  try {
    const data = readFileSync(fp);
    res.writeHead(200, {'Content-Type': MIME[extname(fp)] || 'application/octet-stream',
      'Cache-Control':'public, max-age=3600'});
    res.end(data);
  } catch(e) { res.writeHead(404); res.end('nf'); }
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port = server.address().port;
const BASE = `http://127.0.0.1:${port}`;
console.log(`   serving ${HERE} at ${BASE}`);

// ---------- D: render ----------
console.log('== D: rendering 960 frames ==');
const browser = await chromium.launch({ executablePath: CHROME, headless: true, env: CHROME_ENV,
  args:['--no-sandbox','--disable-dev-shm-usage','--force-color-profile=srgb'] });
const page = await browser.newPage({ viewport:{width:1920,height:1080}, deviceScaleFactor:1 });
page.on('pageerror', e=>console.error('PAGE ERROR:', e.message));
await page.goto(`${BASE}/stage.html`, { waitUntil:'load' });
await page.evaluate('window.__ready');
await page.evaluate('document.fonts && document.fonts.ready');
console.log('   stage ready, warming a few frames...');
await page.evaluate('renderFrame(0)');
await page.evaluate('renderFrame(300)');
await page.evaluate('renderFrame(700)');

const ff = spawn(FFMPEG, ['-y','-v','error',
  '-f','image2pipe','-framerate','30','-vcodec','mjpeg','-i','-',
  '-i', join(RAW,'soundtrack.wav'),
  '-c:v','libx264','-preset','medium','-crf','18','-pix_fmt','yuv420p',
  '-c:a','aac','-b:a','192k','-ar','44100','-ac','2',
  '-movflags','+faststart','-shortest', OUT_MP4]);
let ffErr='';
ff.stderr.on('data',d=>ffErr+=d);
ff.stdin.on('error',()=>{});
const t0=Date.now();
for (let f=0; f<960; f++) {
  await page.evaluate(fi=>window.renderFrame(fi), f);
  const shot = await page.screenshot({type:'jpeg', quality:92 });
  if (!ff.stdin.write(shot)) await new Promise(r=>ff.stdin.once('drain',r));
  if (f%120===0) console.log(`   frame ${f}/960 (${((Date.now()-t0)/1000).toFixed(0)}s)`);
}
ff.stdin.end();
const ffCode = await new Promise(r=>ff.on('close',r));
if (ffCode!==0) throw new Error(`ffmpeg encode failed (${ffCode}): ${ffErr}`);
await browser.close();
server.close();
console.log(`   encoded ${OUT_MP4} in ${((Date.now()-t0)/1000).toFixed(0)}s`);

// ---------- E: probe + previews ----------
console.log('== E: ffprobe ==');
execFileSync(FFPROBE, ['-v','error','-show_entries',
  'format=duration,size,bit_rate:stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,bit_rate,sample_rate,channels',
  '-of','default=noprint_wrappers=1', OUT_MP4], {stdio:'inherit'});

mkdirSync(PREVIEW,{recursive:true});
const times=[2.2,6.5,11.2,18.8,23.5,28.6,30.8];
for (const t of times) {
  execFileSync(FFMPEG, ['-y','-v','error','-ss',String(t),'-i',OUT_MP4,'-frames:v','1',
    join(PREVIEW,`t${String(t).replace('.','_')}s.png`)]);
}
console.log(`   previews -> ${PREVIEW}`);

// audio health on final mp4
console.log('== audio check (final mp4) ==');
execFileSync(FFMPEG, ['-i',OUT_MP4,'-map','0:a','-af','volumedetect','-f','null','-'], {stdio:'inherit'});
console.log('DONE');
