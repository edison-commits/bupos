import fs from 'fs'; import path from 'path';
import { PNG } from 'pngjs';
const pre = '/tmp/snap-pre', post = 'e2e/visual/visual-register.spec.ts-snapshots';
for (const f of fs.readdirSync(post).filter(f=>f.endsWith('.png')).sort()) {
  const a = path.join(pre,f), b = path.join(post,f);
  if (!fs.existsSync(a)) { console.log(f,'NEW'); continue; }
  const A = PNG.sync.read(fs.readFileSync(a)), B = PNG.sync.read(fs.readFileSync(b));
  if (A.width!==B.width||A.height!==B.height){console.log(f,'DIM',A.width,A.height,B.width,B.height);continue;}
  let n=0, minx=1e9,miny=1e9,maxx=-1,maxy=-1;
  for (let y=0;y<A.height;y++) for (let x=0;x<A.width;x++){
    const i=(y*A.width+x)*4;
    if (Math.abs(A.data[i]-B.data[i])>30||Math.abs(A.data[i+1]-B.data[i+1])>30||Math.abs(A.data[i+2]-B.data[i+2])>30){
      n++; if(x<minx)minx=x; if(x>maxx)maxx=x; if(y<miny)miny=y; if(y>maxy)maxy=y;
    }
  }
  if(n) console.log(`${f} changedPx=${n} box=[${minx},${miny}..${maxx},${maxy}]`);
}
