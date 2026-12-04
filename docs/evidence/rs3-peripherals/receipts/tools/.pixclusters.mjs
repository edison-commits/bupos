import fs from 'fs'; import path from 'path';
import { PNG } from 'pngjs';
const [pre, post, file] = process.argv.slice(2);
const A = PNG.sync.read(fs.readFileSync(path.join(pre,file)));
const B = PNG.sync.read(fs.readFileSync(path.join(post,file)));
const W=A.width,H=A.height;
const mask=new Uint8Array(W*H);
for(let i=0;i<W*H;i++){const j=i*4;
  if(Math.abs(A.data[j]-B.data[j])>30||Math.abs(A.data[j+1]-B.data[j+1])>30||Math.abs(A.data[j+2]-B.data[j+2])>30)mask[i]=1;}
// connected components (4-neigh, BFS, coarse)
const seen=new Uint8Array(W*H); const clusters=[];
const idx=(x,y)=>y*W+x;
for(let y=0;y<H;y++)for(let x=0;x<W;x++){
  if(!mask[idx(x,y)]||seen[idx(x,y)])continue;
  let q=[[x,y]],n=0,minx=x,maxx=x,miny=y,maxy=y; seen[idx(x,y)]=1;
  while(q.length){const[cx,cy]=q.pop();n++;
    if(cx<minx)minx=cx;if(cx>maxx)maxx=cx;if(cy<miny)miny=cy;if(cy>maxy)maxy=cy;
    for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){const nx=cx+dx,ny=cy+dy;
      if(nx<0||ny<0||nx>=W||ny>=H)continue;const k=idx(nx,ny);
      if(mask[k]&&!seen[k]){seen[k]=1;q.push([nx,ny]);}}}
  if(n>150)clusters.push({n,box:[minx,miny,maxx,maxy]});
}
clusters.sort((a,b)=>b.n-a.n);
console.log(file, JSON.stringify(clusters.slice(0,12)));
