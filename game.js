'use strict';
/* ============================================================
   VOXELCRAFT — Complete Mobile Voxel Game
   Architecture:
     SimplexNoise  – terrain noise
     GeomBuilder   – efficient mesh construction helper
     makeAtlas()   – procedural texture atlas generation
     Chunk         – 16×64×16 block storage + mesh build
     World         – chunk manager, terrain gen, raycast, save/load
     Player        – physics, collision, inventory
     TouchControls – joystick + look + action buttons
     DayNight      – sky color, sun, ambient, fog
     Weather       – canvas rain particles
     BlockHighlight– wireframe outline on targeted block
     UI            – hotbar, health/hunger, inventory popup
     G (Game)      – main loop + state machine
============================================================ */

/* ============================================================
   CONFIGURATION CONSTANTS
============================================================ */
const CFG = {
  CW: 16,          // Chunk width and depth (X, Z)
  CH: 64,          // Chunk height (Y)
  WATER_Y: 18,     // Water fill level
  TREE_PROB: 0.03, // Tree spawn probability per column
  RD: 3,           // Default render distance (chunks)
  GRAVITY: -22,
  JUMP_V: 8.6,
  WALK: 4.2,
  RUN:  8.0,
  REACH: 5.0,      // Block interaction reach in metres
  FOV: 75,
  BREAK_MUL: 1.0,  // Global break time multiplier
};

/* ============================================================
   BLOCK IDs
============================================================ */
const B = {
  AIR:0, GRASS:1, DIRT:2, STONE:3, SAND:4, WATER:5,
  LOG:6, LEAVES:7, GRAVEL:8, COBBLE:9, PLANKS:10,
  GLASS:11, SNOW:12, BEDROCK:13,
};

/* Block properties
   hard  – break time in seconds (-1 = unbreakable)
   drop  – block dropped when broken (null = drops nothing)
   solid – true if collideable / opaque
   fluid – true for liquid blocks
   trans – true for non-opaque blocks (renders DoubleSide) */
const BP = {
  [B.GRASS]: {name:'Grass',      hard:0.6,  drop:B.DIRT,   solid:true },
  [B.DIRT]:  {name:'Dirt',       hard:0.5,  drop:B.DIRT,   solid:true },
  [B.STONE]: {name:'Stone',      hard:1.5,  drop:B.COBBLE, solid:true },
  [B.SAND]:  {name:'Sand',       hard:0.5,  drop:B.SAND,   solid:true },
  [B.WATER]: {name:'Water',      hard:-1,   drop:null,     solid:false, fluid:true  },
  [B.LOG]:   {name:'Wood Log',   hard:2.0,  drop:B.LOG,    solid:true },
  [B.LEAVES]:{name:'Leaves',     hard:0.2,  drop:B.LEAVES, solid:false, trans:true  },
  [B.GRAVEL]:{name:'Gravel',     hard:0.6,  drop:B.GRAVEL, solid:true },
  [B.COBBLE]:{name:'Cobblestone',hard:2.0,  drop:B.COBBLE, solid:true },
  [B.PLANKS]:{name:'Planks',     hard:2.0,  drop:B.PLANKS, solid:true },
  [B.GLASS]: {name:'Glass',      hard:0.3,  drop:null,     solid:false, trans:true  },
  [B.SNOW]:  {name:'Snow',       hard:0.2,  drop:B.SNOW,   solid:true },
  [B.BEDROCK]:{name:'Bedrock',   hard:-1,   drop:null,     solid:true },
};

/* Atlas tile coordinates [tx, ty] for each block face:
   index 0 = top face, 1 = side face, 2 = bottom face */
const BT = {
  [B.GRASS]: [[0,0],[1,0],[2,0]],
  [B.DIRT]:  [[2,0],[2,0],[2,0]],
  [B.STONE]: [[3,0],[3,0],[3,0]],
  [B.SAND]:  [[4,0],[4,0],[4,0]],
  [B.WATER]: [[5,0],[5,0],[5,0]],
  [B.LOG]:   [[7,0],[6,0],[7,0]],
  [B.LEAVES]:[[8,0],[8,0],[8,0]],
  [B.GRAVEL]:[[9,0],[9,0],[9,0]],
  [B.COBBLE]:[[10,0],[10,0],[10,0]],
  [B.PLANKS]:[[11,0],[11,0],[11,0]],
  [B.GLASS]: [[12,0],[12,0],[12,0]],
  [B.SNOW]:  [[13,0],[0,1],[2,0]],
  [B.BEDROCK]:[[14,0],[14,0],[14,0]],
};

/* ============================================================
   CUBE FACE DEFINITIONS
   Each face: direction to neighbour, 4 vertex offsets, normal, type
   Winding verified: cross(v1−v0, v2−v0) = face normal (CCW front-face)
============================================================ */
const FACES = [
  {dir:[-1,0,0], v:[[0,0,1],[0,1,1],[0,1,0],[0,0,0]], n:[-1,0,0], t:'s'}, // −X
  {dir:[1,0,0],  v:[[1,0,0],[1,1,0],[1,1,1],[1,0,1]], n:[1,0,0],  t:'s'}, // +X
  {dir:[0,0,-1], v:[[1,0,0],[0,0,0],[0,1,0],[1,1,0]], n:[0,0,-1], t:'s'}, // −Z
  {dir:[0,0,1],  v:[[0,0,1],[1,0,1],[1,1,1],[0,1,1]], n:[0,0,1],  t:'s'}, // +Z
  {dir:[0,1,0],  v:[[0,1,1],[1,1,1],[1,1,0],[0,1,0]], n:[0,1,0],  t:'t'}, // +Y (top)
  {dir:[0,-1,0], v:[[0,0,0],[1,0,0],[1,0,1],[0,0,1]], n:[0,-1,0], t:'b'}, // −Y (bottom)
];

/* ============================================================
   SIMPLEX NOISE
   Inline 2D Simplex noise (no external dependency)
============================================================ */
class SN {
  constructor(seed=42) {
    const p=new Uint8Array(256);
    for(let i=0;i<256;i++) p[i]=i;
    let s=((seed*1664525+1013904223)>>>0);
    for(let i=255;i>0;i--){
      s=(s*1664525+1013904223)>>>0;
      const j=s%(i+1);
      [p[i],p[j]]=[p[j],p[i]];
    }
    this._p=new Uint8Array(512);
    for(let i=0;i<512;i++) this._p[i]=p[i&255];
    this._F=(Math.sqrt(3)-1)/2;
    this._G=(3-Math.sqrt(3))/6;
    this._g=[
      [1,1],[-1,1],[1,-1],[-1,-1],
      [1,0],[-1,0],[0,1],[0,-1],
      [1,1],[-1,1],[0,-1],[0,1]
    ];
  }
  _d(g,x,y){return g[0]*x+g[1]*y;}
  // Returns value in approximately [−1, 1]
  n(x,y){
    const F=this._F,G=this._G,p=this._p,g=this._g;
    const s=(x+y)*F, i=Math.floor(x+s), j=Math.floor(y+s), t=(i+j)*G;
    const x0=x-(i-t), y0=y-(j-t);
    const [i1,j1]=x0>y0?[1,0]:[0,1];
    const x1=x0-i1+G, y1=y0-j1+G, x2=x0-1+2*G, y2=y0-1+2*G;
    const ii=i&255, jj=j&255;
    const g0=p[ii+p[jj]]%12, g1=p[ii+i1+p[jj+j1]]%12, g2=p[ii+1+p[jj+1]]%12;
    let t0=.5-x0*x0-y0*y0, n0=t0<0?0:(t0*=t0,t0*t0*this._d(g[g0],x0,y0));
    let t1=.5-x1*x1-y1*y1, n1=t1<0?0:(t1*=t1,t1*t1*this._d(g[g1],x1,y1));
    let t2=.5-x2*x2-y2*y2, n2=t2<0?0:(t2*=t2,t2*t2*this._d(g[g2],x2,y2));
    return 70*(n0+n1+n2);
  }
  // Fractional Brownian Motion — layered octaves for natural-looking terrain
  fbm(x,y,oct=4,per=0.5,sc=0.01){
    let v=0,a=1,f=sc,mx=0;
    for(let i=0;i<oct;i++){v+=this.n(x*f,y*f)*a;mx+=a;a*=per;f*=2;}
    return v/mx;
  }
}

/* ============================================================
   GEOMETRY BUILDER HELPER
   Accumulates vertex data then creates a BufferGeometry mesh
============================================================ */
class GeomBuilder {
  constructor(){this.p=[];this.n=[];this.u=[];this.id=[];this.vi=0;}
  addFace(bx,by,bz,verts,norm,u0,v0,u1,v1){
    for(const[vx,vy,vz] of verts){
      this.p.push(bx+vx,by+vy,bz+vz);
      this.n.push(norm[0],norm[1],norm[2]);
    }
    // UV: v0→bottom-left, v1→bottom-right, v2→top-right, v3→top-left
    this.u.push(u0,v0, u1,v0, u1,v1, u0,v1);
    const i=this.vi;
    this.id.push(i,i+1,i+2, i,i+2,i+3);
    this.vi+=4;
  }
  build(mat,ox,oz){
    if(!this.p.length) return null;
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(this.p,3));
    g.setAttribute('normal',  new THREE.Float32BufferAttribute(this.n,3));
    g.setAttribute('uv',      new THREE.Float32BufferAttribute(this.u,2));
    g.setIndex(this.id);
    const m=new THREE.Mesh(g,mat);
    m.position.set(ox,0,oz);
    m.matrixAutoUpdate=false;
    m.updateMatrix();
    return m;
  }
}

/* ============================================================
   PROCEDURAL TEXTURE ATLAS
   Generates a 256×256 canvas with 16px tiles using pixel noise.
   Layout (tile columns, row 0 → top of canvas):
     [0,0]=grass-top  [1,0]=grass-side  [2,0]=dirt
     [3,0]=stone      [4,0]=sand        [5,0]=water
     [6,0]=log-side   [7,0]=log-top     [8,0]=leaves
     [9,0]=gravel     [10,0]=cobble     [11,0]=planks
     [12,0]=glass     [13,0]=snow-top   [14,0]=bedrock
     [0,1]=snow-side
============================================================ */
function makeAtlas(){
  const TS=16, AS=256;
  const cv=document.createElement('canvas');
  cv.width=cv.height=AS;
  const cx=cv.getContext('2d');

  // Seeded per-pixel random: deterministic hash → [0,1)
  const rp=(s,x,y)=>{let v=Math.sin(s*127.1+x*311.7+y*74.3)*43758.5;return v-Math.floor(v);};

  // Return rgba string with slight noise variation
  const col=(r,g,b,x,y,s=0,v=20)=>{
    const n=(rp(s,x,y)-.5)*v;
    const c=a=>Math.max(0,Math.min(255,(a+n)|0));
    return`rgb(${c(r)},${c(g)},${c(b)})`;
  };

  // Draw a tile at atlas grid position (tx, ty)
  const tile=(tx,ty,fn)=>{
    for(let y=0;y<TS;y++) for(let x=0;x<TS;x++){
      cx.fillStyle=fn(x,y);
      cx.fillRect(tx*TS+x,ty*TS+y,1,1);
    }
  };

  /* --- Grass top --- */
  tile(0,0,(x,y)=>{
    const n=rp(1,x,y);
    return n>.6?col(80,162,52,x,y,2,18):col(92,148,64,x,y,3,14);
  });

  /* --- Grass side (grassy band at top, dirt below) --- */
  tile(1,0,(x,y)=>{
    if(y<=3){
      const f=y/3;
      return col((82+f*40)|0,(158-f*73)|0,(54+f*2)|0,x,y,4,10);
    }
    return col(122,86,58,x,y,5,22);
  });

  /* --- Dirt --- */
  tile(2,0,(x,y)=>col(122,86,58,x,y,5,24));

  /* --- Stone (two slightly different grey values) --- */
  tile(3,0,(x,y)=>{
    const n=rp(6,x,y);
    return n>.55?col(132,132,132,x,y,7,18):col(120,120,122,x,y,8,12);
  });

  /* --- Sand --- */
  tile(4,0,(x,y)=>col(216,194,136,x,y,9,16));

  /* --- Water (animated‑look via alternating rows) --- */
  tile(5,0,(x,y)=>{
    const wave=(y%4<2)?8:0;
    return`rgba(${20+wave},${82+wave},${200+rp(10,x,y)*30|0},0.9)`;
  });

  /* --- Log side (bark rings) --- */
  tile(6,0,(x,y)=>{
    const r=Math.abs(x-8);
    const[br,bg,bb]=r<3?[168,126,65]:r<5?[148,108,54]:[158,116,62];
    return col(br,bg,bb,x,y,11,14);
  });

  /* --- Log top (concentric growth rings) --- */
  tile(7,0,(x,y)=>{
    const r=Math.sqrt((x-7.5)**2+(y-7.5)**2);
    const ring=((r|0)%2===0);
    return col(ring?145:175,ring?108:138,ring?54:78,x,y,12,10);
  });

  /* --- Leaves (semi-transparent holes for depth) --- */
  tile(8,0,(x,y)=>{
    const n=rp(13,x,y);
    if(n>.8) return'rgba(0,0,0,0)';
    return n>.45?col(48,126,38,x,y,14,22):col(38,108,28,x,y,15,18);
  });

  /* --- Gravel --- */
  tile(9,0,(x,y)=>{
    const n=rp(16,x,y);
    return n>.5?col(140,130,124,x,y,17,22):col(126,116,110,x,y,18,18);
  });

  /* --- Cobblestone (grid pattern) --- */
  tile(10,0,(x,y)=>{
    if(x%5===0||y%5===0) return'rgb(72,72,72)';
    const n=rp(19,x/5|0,y/5|0);
    return col(105+n*40|0,105+n*40|0,107+n*40|0,x,y,20,8);
  });

  /* --- Wooden planks (horizontal boards) --- */
  tile(11,0,(x,y)=>{
    if(y%8===0) return'rgb(98,68,28)';
    const bd=y>>3;
    const[pr,pg,pb]=bd%2?[164,124,58]:[156,116,52];
    return col(pr,pg,pb,x,y,21,12);
  });

  /* --- Glass (frame + transparent centre) --- */
  tile(12,0,(x,y)=>{
    const border=x<2||x>13||y<2||y>13;
    if(border) return'rgba(192,228,255,0.95)';
    return'rgba(140,196,255,0.22)';
  });

  /* --- Snow top --- */
  tile(13,0,(x,y)=>col(238,242,250,x,y,22,8));

  /* --- Bedrock --- */
  tile(14,0,(x,y)=>{
    const n=rp(23,x,y);
    return n>.65?col(44,44,44,x,y,24,6):col(30,30,32,x,y,25,5);
  });

  /* --- Snow + dirt side (row 1) --- */
  tile(0,1,(x,y)=>{
    if(y<=3) return col(234,238,248,x,y,26,10);
    return col(122,86,58,x,y,27,22);
  });

  // Create Three.js texture with nearest-pixel filtering (pixelated look)
  const tex=new THREE.CanvasTexture(cv);
  tex.magFilter=THREE.NearestFilter;
  tex.minFilter=THREE.NearestMipmapLinearFilter;
  tex.generateMipmaps=true;
  return tex;
}

/* ============================================================
   CHUNK CLASS
   Stores block data for a 16×64×16 region and builds its mesh.
============================================================ */
class Chunk {
  constructor(cx,cz,world){
    this.cx=cx; this.cz=cz; this.world=world;
    // Flat Uint8Array: index = (y * CW + z) * CW + x
    this.data=new Uint8Array(CFG.CW*CFG.CH*CFG.CW);
    this.mesh=null; this.wMesh=null; // solid + water mesh
    this.dirty=false; this.built=false;
  }
  idx(x,y,z){return(y*CFG.CW+z)*CFG.CW+x;}

  // Get block — falls back to world query for out-of-bounds
  get(x,y,z){
    if(y<0) return B.BEDROCK;
    if(y>=CFG.CH) return B.AIR;
    if(x>=0&&x<CFG.CW&&z>=0&&z<CFG.CW) return this.data[this.idx(x,y,z)];
    return this.world.getBlock(this.cx*CFG.CW+x, y, this.cz*CFG.CW+z);
  }

  set(x,y,z,b){
    if(x<0||x>=CFG.CW||y<0||y>=CFG.CH||z<0||z>=CFG.CW) return;
    this.data[this.idx(x,y,z)]=b;
    this.dirty=true;
  }

  /* Build (or rebuild) the Three.js mesh for this chunk.
     Iterates every block, checks 6 neighbours, adds only visible faces. */
  buildMesh(){
    const sc=this.world.scene;
    if(this.mesh){sc.remove(this.mesh);this.mesh.geometry.dispose();this.mesh=null;}
    if(this.wMesh){sc.remove(this.wMesh);this.wMesh.geometry.dispose();this.wMesh=null;}

    const W=CFG.CW, H=CFG.CH;
    const uvSz=16/256; // one tile = 16/256 of atlas
    const solid=new GeomBuilder(), water=new GeomBuilder();

    for(let y=0;y<H;y++){
      for(let z=0;z<W;z++){
        for(let x=0;x<W;x++){
          const b=this.data[this.idx(x,y,z)];
          if(!b) continue;
          const isWater=(b===B.WATER);
          const bld=isWater?water:solid;
          const texRow=BT[b]||BT[B.STONE];

          for(let fi=0;fi<6;fi++){
            const f=FACES[fi];
            const [dx,dy,dz]=f.dir;
            const nb=this.get(x+dx,y+dy,z+dz);
            const nbp=BP[nb];

            // Decide whether to draw this face:
            // • solid block: draw if neighbour is air / water / transparent
            // • water block: draw only toward air (top face + sides toward air)
            let show=false;
            if(isWater){
              show=(nb===B.AIR);
            } else {
              show=(!nb)||(nb===B.WATER)||(nbp&&!nbp.solid);
            }
            if(!show) continue;

            // Pick tile in atlas (top=0, side=1, bottom=2)
            const ti=f.t==='t'?0:f.t==='b'?2:1;
            const[tx,ty]=texRow[ti];
            const u0=tx*uvSz, v0=1-(ty+1)*uvSz;
            const u1=u0+uvSz, v1=v0+uvSz;

            bld.addFace(x,y,z,f.v,f.n,u0,v0,u1,v1);
          }
        }
      }
    }

    const ox=this.cx*W, oz=this.cz*W;
    this.mesh=solid.build(this.world.mat,ox,oz);
    this.wMesh=water.build(this.world.wMat,ox,oz);
    if(this.mesh)  sc.add(this.mesh);
    if(this.wMesh) sc.add(this.wMesh);
    this.dirty=false; this.built=true;
  }

  dispose(){
    const sc=this.world.scene;
    if(this.mesh){sc.remove(this.mesh);this.mesh.geometry.dispose();this.mesh=null;}
    if(this.wMesh){sc.remove(this.wMesh);this.wMesh.geometry.dispose();this.wMesh=null;}
  }
}

/* ============================================================
   WORLD CLASS
   Manages all chunks, terrain generation, block queries, raycast.
============================================================ */
class World {
  constructor(scene,seed){
    this.scene=scene;
    this.seed=seed;
    this.noise=new SN(seed);
    this.chunks=new Map();
    this.buildQ=[];   // Chunks waiting to have their mesh built
    this.rd=CFG.RD;

    // Generate atlas texture
    const atlasTex=makeAtlas();

    // Solid block material (all block types share one atlas texture)
    this.mat=new THREE.MeshLambertMaterial({map:atlasTex,side:THREE.FrontSide});

    // Water material (transparent, double-sided for underwater look)
    this.wMat=new THREE.MeshLambertMaterial({
      map:atlasTex,transparent:true,opacity:.72,
      side:THREE.DoubleSide,depthWrite:false
    });
  }

  key(cx,cz){return`${cx},${cz}`;}
  getChunk(cx,cz){return this.chunks.get(this.key(cx,cz));}

  /* Terrain height at world position (wx, wz).
     Uses layered simplex noise for mountains, hills, details. */
  height(wx,wz){
    const n=this.noise;
    const h1=n.n(wx*.007, wz*.007)*18; // large mountains
    const h2=n.n(wx*.03,  wz*.03 )*8;  // medium hills
    const h3=n.n(wx*.12,  wz*.12 )*3;  // small detail
    return Math.max(4,Math.min(CFG.CH-8, 22+h1+h2+h3|0));
  }

  /* Generate block data for a chunk via deterministic terrain noise. */
  generateChunk(chunk){
    const W=CFG.CW, H=CFG.CH, WY=CFG.WATER_Y;
    const cx=chunk.cx, cz=chunk.cz;

    for(let lz=0;lz<W;lz++){
      for(let lx=0;lx<W;lx++){
        const wx=cx*W+lx, wz=cz*W+lz;
        const th=this.height(wx,wz);

        for(let y=0;y<H;y++){
          let b=B.AIR;
          if(y===0){
            b=B.BEDROCK;
          } else if(y<th-4){
            // 3D cave carving using a smoothly-varying noise value
            const cn=this.noise.n(wx*.06+y*.08, wz*.06-y*.05);
            b=cn>.62?B.AIR:B.STONE;
          } else if(y<th-1){
            b=B.DIRT;
          } else if(y===th-1){
            b=th<=WY+1?B.SAND:B.GRASS;
          } else if(y<WY&&y>=th){
            b=B.WATER;
          }
          chunk.data[chunk.idx(lx,y,lz)]=b;
        }

        // Random tree generation on land above water
        if(th>WY+2){
          const tn=this.noise.n(wx*.4+500, wz*.4+500);
          if(tn>.78&&Math.random()<CFG.TREE_PROB){
            this.plantTree(chunk,lx,th,lz);
          }
        }
      }
    }
    chunk.built=false;
  }

  /* Plant a tree of random height rooted at (lx, baseY, lz) in local coords. */
  plantTree(chunk,lx,baseY,lz){
    const h=4+Math.floor(Math.random()*3);
    const W=CFG.CW;
    // Trunk
    for(let y=baseY;y<baseY+h&&y<CFG.CH;y++){
      if(lx>=0&&lx<W&&lz>=0&&lz<W)
        chunk.data[chunk.idx(lx,y,lz)]=B.LOG;
    }
    // Leaf canopy
    const ty=baseY+h;
    for(let dy=-1;dy<=2;dy++){
      const Y=ty+dy; if(Y>=CFG.CH) continue;
      const r=dy<=0?2:1;
      for(let dz=-r;dz<=r;dz++) for(let dx=-r;dx<=r;dx++){
        if(dy>0&&Math.abs(dx)===r&&Math.abs(dz)===r) continue;
        const nx=lx+dx, nz=lz+dz;
        if(nx>=0&&nx<W&&nz>=0&&nz<W){
          if(!chunk.data[chunk.idx(nx,Y,nz)])
            chunk.data[chunk.idx(nx,Y,nz)]=B.LEAVES;
        }
      }
    }
  }

  /* Return block type at world coordinates.
     Returns B.STONE for unloaded (not yet generated) chunks. */
  getBlock(wx,wy,wz){
    if(wy<0) return B.BEDROCK;
    if(wy>=CFG.CH) return B.AIR;
    const cx=Math.floor(wx/CFG.CW), cz=Math.floor(wz/CFG.CW);
    const chunk=this.getChunk(cx,cz);
    if(!chunk) return B.AIR; // treat unloaded as air for mesh faces
    const lx=((wx%CFG.CW)+CFG.CW)%CFG.CW, lz=((wz%CFG.CW)+CFG.CW)%CFG.CW;
    return chunk.data[chunk.idx(lx,wy,lz)];
  }

  setBlock(wx,wy,wz,b){
    if(wy<0||wy>=CFG.CH) return;
    const cx=Math.floor(wx/CFG.CW), cz=Math.floor(wz/CFG.CW);
    const chunk=this.getChunk(cx,cz);
    if(!chunk) return;
    const lx=((wx%CFG.CW)+CFG.CW)%CFG.CW, lz=((wz%CFG.CW)+CFG.CW)%CFG.CW;
    chunk.set(lx,wy,lz,b);
    // Mark adjacent chunks dirty when a border block changes
    if(lx===0){const nc=this.getChunk(cx-1,cz);if(nc) nc.dirty=true;}
    if(lx===CFG.CW-1){const nc=this.getChunk(cx+1,cz);if(nc) nc.dirty=true;}
    if(lz===0){const nc=this.getChunk(cx,cz-1);if(nc) nc.dirty=true;}
    if(lz===CFG.CW-1){const nc=this.getChunk(cx,cz+1);if(nc) nc.dirty=true;}
  }

  /* Load chunks around the player. Called every frame.
     Limits mesh-building to 2 chunks per frame to avoid stalls. */
  tick(px,pz){
    const pcx=Math.floor(px/CFG.CW), pcz=Math.floor(pz/CFG.CW);
    const rd=this.rd;

    // Ensure all chunks in render distance exist and are queued for building
    for(let dz=-rd;dz<=rd;dz++){
      for(let dx=-rd;dx<=rd;dx++){
        const cx=pcx+dx, cz=pcz+dz;
        const k=this.key(cx,cz);
        if(!this.chunks.has(k)){
          const chunk=new Chunk(cx,cz,this);
          this.generateChunk(chunk);
          this.chunks.set(k,chunk);
          this.buildQ.push(chunk);
        } else {
          const chunk=this.chunks.get(k);
          if(chunk.dirty&&!this.buildQ.includes(chunk)) this.buildQ.push(chunk);
        }
      }
    }

    // Build up to 2 chunks this frame
    let built=0;
    while(this.buildQ.length&&built<2){
      const chunk=this.buildQ.shift();
      chunk.buildMesh();
      built++;
    }

    // Unload chunks beyond render distance+2
    const limit=rd+2;
    for(const[k,chunk] of this.chunks){
      if(Math.abs(chunk.cx-pcx)>limit||Math.abs(chunk.cz-pcz)>limit){
        chunk.dispose();
        this.chunks.delete(k);
      }
    }
  }

  /* DDA voxel raycast — returns hit block info or {hit:false}.
     origin: THREE.Vector3, dir: THREE.Vector3 (unit) */
  raycast(origin,dir,maxDist=CFG.REACH){
    const STEP=0.04;
    let px=origin.x, py=origin.y, pz=origin.z;
    let lastAir=null;
    for(let t=0;t<maxDist;t+=STEP){
      const bx=Math.floor(px), by=Math.floor(py), bz=Math.floor(pz);
      const b=this.getBlock(bx,by,bz);
      if(b&&b!==B.WATER&&b!==B.LEAVES){
        return{hit:true,b,pos:{x:bx,y:by,z:bz},place:lastAir};
      }
      lastAir={x:bx,y:by,z:bz};
      px+=dir.x*STEP; py+=dir.y*STEP; pz+=dir.z*STEP;
    }
    return{hit:false};
  }

  /* Serialize all chunks to localStorage */
  save(slot='0'){
    const d={};
    for(const[k,chunk] of this.chunks) d[k]=Array.from(chunk.data);
    try{
      localStorage.setItem('vc_world_'+slot,JSON.stringify(d));
      localStorage.setItem('vc_seed',String(this.seed));
      return true;
    }catch(e){return false;}
  }

  load(slot='0'){
    const raw=localStorage.getItem('vc_world_'+slot);
    if(!raw) return false;
    try{
      const d=JSON.parse(raw);
      for(const[k,data] of Object.entries(d)){
        const[cx,cz]=k.split(',').map(Number);
        const chunk=new Chunk(cx,cz,this);
        chunk.data=new Uint8Array(data);
        this.chunks.set(k,chunk);
        this.buildQ.push(chunk);
      }
      return true;
    }catch(e){return false;}
  }
}

/* ============================================================
   PLAYER CLASS
   First-person physics: gravity, collision, swimming, fall damage.
============================================================ */
class Player {
  constructor(camera,world){
    this.cam=camera; this.world=world;
    this.pos=new THREE.Vector3(8,50,8);
    this.vel=new THREE.Vector3();
    this.yaw=0; this.pitch=0;
    this.onGround=false; this.inWater=false;

    // Stats
    this.hp=20; this.maxHp=20;
    this.food=20; this.maxFood=20;
    this.foodTimer=0;
    this.fallPeak=0; // track fastest falling speed for fall damage

    // Inventory: 9 hotbar slots + full inventory (27)
    this.hotbar=[B.GRASS,B.DIRT,B.STONE,B.SAND,B.LOG,B.PLANKS,B.COBBLE,B.GLASS,B.LEAVES];
    this.inv=new Array(27).fill(0);
    this.slot=0; // selected hotbar slot

    // Movement flags set by TouchControls
    this.fwd=0; this.side=0;
    this.wantJump=false; this.running=false;

    // Dimensions
    this.PH=1.8; this.PW=0.28; this.EYE=1.6;
  }

  update(dt){
    this.physics(dt);
    this.updateCamera();
    this.updateStats(dt);
  }

  physics(dt){
    const w=this.world;
    const bx=Math.floor(this.pos.x), bz=Math.floor(this.pos.z);

    // Detect if feet / body are in water
    const bodyB=w.getBlock(bx,Math.floor(this.pos.y+.5),bz);
    const feetB=w.getBlock(bx,Math.floor(this.pos.y),bz);
    this.inWater=(bodyB===B.WATER||feetB===B.WATER);

    // Head tint
    const headB=w.getBlock(bx,Math.floor(this.pos.y+this.EYE),bz);
    document.getElementById('watertint').style.display=
      headB===B.WATER?'block':'none';

    // Apply gravity
    if(!this.onGround){
      const grav=this.inWater?-6:CFG.GRAVITY;
      this.vel.y+=grav*dt;
      this.vel.y=Math.max(this.vel.y, this.inWater?-3:-30);
      if(this.vel.y<this.fallPeak) this.fallPeak=this.vel.y;
    }

    // Jump
    if(this.wantJump){
      if(this.onGround){this.vel.y=CFG.JUMP_V;this.onGround=false;this.fallPeak=0;}
      else if(this.inWater){this.vel.y=3.5;}
      this.wantJump=false;
    }

    // Horizontal movement based on joystick input
    const spd=(this.running?CFG.RUN:CFG.WALK)*(this.inWater?.4:1);
    const fw=new THREE.Vector3(-Math.sin(this.yaw),0,-Math.cos(this.yaw));
    const rt=new THREE.Vector3(Math.cos(this.yaw),0,-Math.sin(this.yaw));
    this.vel.x=(fw.x*this.fwd+rt.x*this.side)*spd;
    this.vel.z=(fw.z*this.fwd+rt.z*this.side)*spd;

    // Ground friction
    if(this.onGround&&!this.inWater){this.vel.x*=.7;this.vel.z*=.7;}

    this.moveCollide(dt);
  }

  /* Axis-separated collision sweep to prevent tunnelling */
  moveCollide(dt){
    const pw=this.PW, ph=this.PH;
    const cornerOffsets=[[-pw,-pw],[pw,-pw],[-pw,pw],[pw,pw]];

    // Move X, check XZ collisions
    this.pos.x+=this.vel.x*dt;
    if(this.collidesXZ(pw,ph,cornerOffsets)){this.pos.x-=this.vel.x*dt;this.vel.x=0;}

    // Move Z
    this.pos.z+=this.vel.z*dt;
    if(this.collidesXZ(pw,ph,cornerOffsets)){this.pos.z-=this.vel.z*dt;this.vel.z=0;}

    // Move Y — detect floor/ceiling
    this.pos.y+=this.vel.y*dt;
    this.onGround=false;

    // Floor check
    if(this.vel.y<=0){
      const fy=Math.floor(this.pos.y);
      for(const[ox,oz] of cornerOffsets){
        const b=this.world.getBlock(Math.floor(this.pos.x+ox),fy,Math.floor(this.pos.z+oz));
        const bp=BP[b];
        if(b&&bp&&bp.solid){
          // Apply fall damage: >8 m/s fall → damage proportional to excess
          if(this.vel.y<-9){
            const dmg=Math.floor(Math.abs(this.vel.y)-8);
            this.takeDamage(dmg);
          }
          this.pos.y=fy+1; this.vel.y=0; this.onGround=true;
          this.fallPeak=0; break;
        }
      }
    }

    // Ceiling check
    if(this.vel.y>0){
      const hy=Math.floor(this.pos.y+ph);
      for(const[ox,oz] of cornerOffsets){
        const b=this.world.getBlock(Math.floor(this.pos.x+ox),hy,Math.floor(this.pos.z+oz));
        const bp=BP[b];
        if(b&&bp&&bp.solid){this.vel.y=0;break;}
      }
    }

    // World bounds
    this.pos.y=Math.max(1,Math.min(CFG.CH-2,this.pos.y));
  }

  collidesXZ(pw,ph,corners){
    for(let dy=0;dy<ph;dy+=.5){
      const by=Math.floor(this.pos.y+dy);
      for(const[ox,oz] of corners){
        const b=this.world.getBlock(Math.floor(this.pos.x+ox),by,Math.floor(this.pos.z+oz));
        const bp=BP[b];
        if(b&&bp&&bp.solid) return true;
      }
    }
    return false;
  }

  updateCamera(){
    this.cam.position.set(this.pos.x, this.pos.y+this.EYE, this.pos.z);
    this.cam.rotation.order='YXZ';
    this.cam.rotation.y=this.yaw;
    this.cam.rotation.x=Math.max(-Math.PI*.499,Math.min(Math.PI*.499,this.pitch));
  }

  getDir(){
    const d=new THREE.Vector3(0,0,-1);
    d.applyEuler(new THREE.Euler(this.pitch,this.yaw,0,'YXZ'));
    return d;
  }

  updateStats(dt){
    // Hunger drains slowly over time
    this.foodTimer+=dt;
    if(this.foodTimer>12){this.foodTimer=0;this.food=Math.max(0,this.food-.5);}
    // Starving: lose health
    if(this.food<=0&&this.hp>1) this.hp-=.5;
    // Well-fed: slowly regenerate health
    if(this.food>18&&this.hp<this.maxHp) this.hp=Math.min(this.maxHp,this.hp+.05*dt*20);
  }

  takeDamage(dmg){
    this.hp=Math.max(0,this.hp-dmg);
    // Red flash
    const f=document.getElementById('dmgflash');
    f.style.background='rgba(200,0,0,.35)';
    setTimeout(()=>f.style.background='rgba(200,0,0,0)',200);
    if(this.hp<=0) G.respawn();
  }

  eat(food=2){this.food=Math.min(this.maxFood,this.food+food);}

  respawn(){
    const sx=8,sz=8;
    const sy=this.world.height(sx,sz)+2;
    this.pos.set(sx,sy,sz);
    this.vel.set(0,0,0);
    this.hp=this.maxHp; this.food=this.maxFood;
    toast('You respawned');
  }

  addToInventory(blockId){
    // Try hotbar first
    const hIdx=this.hotbar.indexOf(0);
    if(hIdx>=0){this.hotbar[hIdx]=blockId;UI.buildHotbar();return;}
    // Then inventory
    const iIdx=this.inv.indexOf(0);
    if(iIdx>=0) this.inv[iIdx]=blockId;
  }
}

/* ============================================================
   TOUCH CONTROLS
   Left joystick for movement, right drag for camera look,
   + action buttons for jump / break / place / run.
============================================================ */
class TouchControls {
  constructor(player){
    this.player=player;
    this.jActive=false; this.jId=-1;
    this.jCX=0; this.jCY=0; // joystick centre (updated dynamically)
    this.lookActive=false; this.lookId=-1;
    this.lLast={x:0,y:0};
    this.JR=48; // joystick max radius
    this._setup();
  }

  _setup(){
    const p=this.player;
    const jBase=document.getElementById('jbase');
    const jThumb=document.getElementById('jthumb');

    // ——— Joystick ———
    jBase.addEventListener('touchstart',e=>{
      e.preventDefault();
      if(this.jActive) return;
      const t=e.changedTouches[0];
      this.jActive=true; this.jId=t.identifier;
      const r=jBase.getBoundingClientRect();
      this.jCX=r.left+r.width/2; this.jCY=r.top+r.height/2;
      this._joystickMove(t.clientX,t.clientY);
    },{passive:false});

    document.addEventListener('touchmove',e=>{
      e.preventDefault();
      for(const t of e.changedTouches){
        if(this.jActive&&t.identifier===this.jId)
          this._joystickMove(t.clientX,t.clientY);
        if(this.lookActive&&t.identifier===this.lookId)
          this._lookMove(t.clientX,t.clientY);
      }
    },{passive:false});

    document.addEventListener('touchend',e=>{
      for(const t of e.changedTouches){
        if(this.jActive&&t.identifier===this.jId){
          this.jActive=false; this.jId=-1;
          p.fwd=0; p.side=0;
          jThumb.style.cssText='top:34.5px;left:34.5px;';
        }
        if(this.lookActive&&t.identifier===this.lookId){
          this.lookActive=false; this.lookId=-1;
        }
      }
    });

    // ——— Look Area ———
    document.getElementById('lookzone').addEventListener('touchstart',e=>{
      e.preventDefault();
      if(this.lookActive) return;
      const t=e.changedTouches[0];
      this.lookActive=true; this.lookId=t.identifier;
      this.lLast={x:t.clientX,y:t.clientY};
    },{passive:false});

    // ——— Jump ———
    document.getElementById('bjump').addEventListener('touchstart',e=>{
      e.preventDefault(); p.wantJump=true;
    },{passive:false});

    // ——— Break (hold) ———
    const bbreak=document.getElementById('bbreak');
    bbreak.addEventListener('touchstart',e=>{e.preventDefault();G.breaking=true;},{passive:false});
    bbreak.addEventListener('touchend',e=>{e.preventDefault();G.breaking=false;G.breakT=0;},{passive:false});
    bbreak.addEventListener('touchcancel',e=>{G.breaking=false;G.breakT=0;});

    // ——— Place ———
    document.getElementById('bplace').addEventListener('touchstart',e=>{
      e.preventDefault();G.placeBlock();
    },{passive:false});

    // ——— Run (toggle) ———
    document.getElementById('brun').addEventListener('touchstart',e=>{
      e.preventDefault(); p.running=!p.running;
      document.getElementById('brun').style.background=
        p.running?'rgba(210,155,40,.85)':'rgba(210,155,40,.45)';
    },{passive:false});

    // ——— Pause ———
    document.getElementById('bpause').addEventListener('touchstart',e=>{
      e.preventDefault();
      G.paused?G.resume():G.pause();
    },{passive:false});

    // ——— Inventory ———
    document.getElementById('binv').addEventListener('touchstart',e=>{
      e.preventDefault(); showOv('invov'); UI.buildInvGrid();
    },{passive:false});
  }

  _joystickMove(cx,cy){
    const jThumb=document.getElementById('jthumb');
    let dx=cx-this.jCX, dy=cy-this.jCY;
    const dist=Math.sqrt(dx*dx+dy*dy);
    if(dist>this.JR){dx=dx/dist*this.JR;dy=dy/dist*this.JR;}
    const jBase=document.getElementById('jbase');
    const r=jBase.getBoundingClientRect();
    const cx2=r.width/2, cy2=r.height/2;
    jThumb.style.left=(cx2+dx-23)+'px';
    jThumb.style.top=(cy2+dy-23)+'px';
    this.player.fwd=-dy/this.JR;
    this.player.side=dx/this.JR;
  }

  _lookMove(cx,cy){
    const dx=cx-this.lLast.x, dy=cy-this.lLast.y;
    const spd=(+document.getElementById('s-ls').value)/5*0.003;
    this.player.yaw-=dx*spd*2;
    this.player.pitch=Math.max(-1.55,Math.min(1.55,this.player.pitch-dy*spd*2));
    this.lLast={x:cx,y:cy};
  }
}

/* ============================================================
   DAY / NIGHT CYCLE
   Controls sky colour, sun direction, ambient light, and fog.
============================================================ */
class DayNight {
  constructor(scene){
    this.scene=scene;
    this.t=.28;          // 0=midnight, .25=dawn, .5=noon, .75=dusk
    this.DAY=480;        // seconds per full day cycle
    this.dayNum=1;

    // Sky sphere (large, rendered inside-out)
    const skyGeo=new THREE.SphereGeometry(490,16,8);
    this.skyMat=new THREE.MeshBasicMaterial({color:0x87ceeb,side:THREE.BackSide});
    this.sky=new THREE.Mesh(skyGeo,this.skyMat);
    scene.add(this.sky);

    // Sun/moon directional light
    this.sun=new THREE.DirectionalLight(0xfffde8,.8);
    scene.add(this.sun);

    // Soft ambient fill light
    this.amb=new THREE.AmbientLight(0x404060,.5);
    scene.add(this.amb);

    // Scene fog
    scene.fog=new THREE.Fog(0x87ceeb,30,CFG.CW*CFG.RD);
  }

  update(dt){
    this.t+=dt/this.DAY;
    if(this.t>=1){this.t-=1;this.dayNum++;
      document.getElementById('daytxt').textContent=`Day ${this.dayNum}`;}

    // Sun arc
    const ang=(this.t-.25)*Math.PI*2;
    this.sun.position.set(Math.cos(ang)*200,Math.sin(ang)*200,80);

    // Sky, light, and fog colour interpolated across day phases
    const t=this.t;
    let sky,amb,si,ai;

    if(t<.2||t>.8){ // Night
      const f=t<.2?t/.2:(1-t)/.2;
      sky=lerpCol(0x020514,0xff6020,f*.3);
      amb=new THREE.Color(0x0a1020);
      si=.04; ai=.12;
    } else if(t<.3){ // Sunrise
      const f=(t-.2)/.1;
      sky=lerpCol(0xff8040,0x87ceeb,f);
      amb=new THREE.Color(0x706040);
      si=f*.8; ai=.15+f*.35;
    } else if(t<.7){ // Day
      sky=new THREE.Color(0x87ceeb);
      amb=new THREE.Color(0x606080);
      si=.8; ai=.5;
    } else { // Sunset
      const f=(t-.7)/.1;
      sky=lerpCol(0x87ceeb,0xff5010,f);
      amb=new THREE.Color(0x604020);
      si=(1-f)*.8; ai=.5-f*.3;
    }

    this.skyMat.color.set(sky);
    this.sun.intensity=si;
    this.amb.color.set(amb);
    this.amb.intensity=ai;
    this.scene.fog.color.set(sky);
    // Reduce visibility at night
    const far=t<.2||t>.8?CFG.CW*1.8:CFG.CW*G.world.rd;
    this.scene.fog.far=far;
    this.scene.fog.near=far*.35;
  }
}

function lerpCol(a,b,t){
  return new THREE.Color(a).lerp(new THREE.Color(b),t);
}

/* ============================================================
   WEATHER SYSTEM
   Canvas-based rain particles (no GPU needed).
============================================================ */
class Weather {
  constructor(){
    this.canvas=document.getElementById('rain');
    this.ctx=this.canvas.getContext('2d');
    this.drops=[];
    this.raining=false;
    this.weatherT=0; // timer until next weather change
    this.frameT=0;
  }

  update(dt){
    if(!document.getElementById('s-wx').checked){
      this.raining=false;
      this.canvas.style.display='none';
      return;
    }
    this.weatherT-=dt;
    if(this.weatherT<=0){
      this.weatherT=30+Math.random()*60;
      this.raining=Math.random()<.35;
    }
    if(!this.raining){this.canvas.style.display='none';return;}
    this.canvas.style.display='block';
    this.frameT+=dt;
    if(this.frameT>.04){this.frameT=0;this._renderRain();}
  }

  _renderRain(){
    const W=window.innerWidth,H=window.innerHeight;
    this.canvas.width=W; this.canvas.height=H;
    const ctx=this.ctx;
    ctx.clearRect(0,0,W,H);
    // Spawn new drops
    while(this.drops.length<180){
      this.drops.push({x:Math.random()*W,y:Math.random()*H*.5,
        spd:9+Math.random()*8,len:12+Math.random()*14});
    }
    ctx.strokeStyle='rgba(170,195,255,.55)';
    ctx.lineWidth=1;
    for(let i=this.drops.length-1;i>=0;i--){
      const d=this.drops[i];
      ctx.beginPath();
      ctx.moveTo(d.x,d.y);
      ctx.lineTo(d.x+2,d.y+d.len);
      ctx.stroke();
      d.y+=d.spd; d.x+=1.5;
      if(d.y>H) this.drops.splice(i,1);
    }
  }
}

/* ============================================================
   BLOCK HIGHLIGHT
   Wireframe box rendered around the block the player is targeting.
============================================================ */
class BlockHighlight {
  constructor(scene){
    const geo=new THREE.BoxGeometry(1.002,1.002,1.002);
    const edges=new THREE.EdgesGeometry(geo);
    const mat=new THREE.LineBasicMaterial({color:0x000000,linewidth:1.5});
    this.mesh=new THREE.LineSegments(edges,mat);
    this.mesh.visible=false;
    scene.add(this.mesh);
  }
  update(hit){
    if(hit&&hit.hit){
      const p=hit.pos;
      this.mesh.position.set(p.x+.5,p.y+.5,p.z+.5);
      this.mesh.visible=true;
    } else {
      this.mesh.visible=false;
    }
  }
}

/* ============================================================
   UI HELPERS
============================================================ */
const UI={
  /* Build hotbar DOM from player.hotbar array */
  buildHotbar(){
    const p=G.player; if(!p) return;
    const hb=document.getElementById('hotbar');
    hb.innerHTML='';
    for(let i=0;i<9;i++){
      const sl=document.createElement('div');
      sl.className='hslot'+(i===p.slot?' active':'');
      const bid=p.hotbar[i];
      if(bid){
        const ic=this.blockIcon(bid,38);
        sl.appendChild(ic);
        // Block name tooltip
        sl.title=BP[bid]?BP[bid].name:'';
      }
      sl.addEventListener('touchstart',e=>{
        e.preventDefault(); p.slot=i;
        this.buildHotbar();
        // Show block name
        const bn=document.getElementById('bname');
        bn.textContent=BP[bid]?BP[bid].name:'';
        bn.style.opacity='1';
        clearTimeout(this._bnT);
        this._bnT=setTimeout(()=>bn.style.opacity='0',1500);
      },{passive:false});
      hb.appendChild(sl);
    }
  },

  /* Render health (❤) and hunger (🍖) icons */
  updateStatus(p){
    const hp=document.getElementById('hpbar');
    const fg=document.getElementById('fgbar');
    hp.innerHTML=''; fg.innerHTML='';
    for(let i=0;i<10;i++){
      const h=document.createElement('span');
      h.className='sico';
      h.textContent=i<Math.floor(p.hp/2)?'❤':'🖤';
      hp.appendChild(h);
    }
    for(let i=0;i<10;i++){
      const f=document.createElement('span');
      f.className='sico';
      f.textContent=i<Math.floor(p.food/2)?'🍖':'🦴';
      fg.appendChild(f);
    }
  },

  /* Build inventory grid showing all placeable blocks */
  buildInvGrid(){
    const grid=document.getElementById('invgrid');
    grid.innerHTML='';
    const allBlocks=[B.GRASS,B.DIRT,B.STONE,B.SAND,B.LOG,B.PLANKS,
      B.COBBLE,B.GLASS,B.LEAVES,B.GRAVEL,B.SNOW,B.WATER];
    for(const bid of allBlocks){
      const sl=document.createElement('div');
      sl.className='islot';
      sl.appendChild(this.blockIcon(bid,38));
      sl.title=BP[bid]?BP[bid].name:'';
      sl.addEventListener('touchstart',e=>{
        e.preventDefault();
        if(G.player) G.player.hotbar[G.player.slot]=bid;
        this.buildHotbar();
        closeOv('invov');
        toast('Selected: '+(BP[bid]?BP[bid].name:bid));
      },{passive:false});
      grid.appendChild(sl);
    }
  },

  /* Generate a small canvas icon for a block */
  blockIcon(bid,size=38){
    const cv=document.createElement('canvas');
    cv.width=cv.height=size;
    const ctx=cv.getContext('2d');
    const colors={
      [B.GRASS]:'#5a9a3a',[B.DIRT]:'#8b5a2b',[B.STONE]:'#808082',
      [B.SAND]:'#c8b466',[B.WATER]:'#2060cc',[B.LOG]:'#8b6a2a',
      [B.LEAVES]:'#2a7a1a',[B.GRAVEL]:'#8a8070',[B.COBBLE]:'#6a6a6a',
      [B.PLANKS]:'#a0753a',[B.GLASS]:'#c0e8ff',[B.SNOW]:'#e8e8f0',
      [B.BEDROCK]:'#282828',
    };
    ctx.fillStyle=colors[bid]||'#888';
    ctx.fillRect(0,0,size,size);
    // Simple 3D-ish highlight and shadow to look like a block face
    ctx.fillStyle='rgba(255,255,255,.18)';
    ctx.fillRect(0,0,size,size/3);
    ctx.fillStyle='rgba(0,0,0,.18)';
    ctx.fillRect(0,size*2/3,size,size/3);
    ctx.fillRect(size*2/3,0,size/3,size);
    return cv;
  }
};

/* ============================================================
   OVERLAY HELPERS
============================================================ */
function showOv(id){document.getElementById(id).style.display='flex';}
function closeOv(id){document.getElementById(id).style.display='none';}
function closeSettings(){
  closeOv('settingsov');
  // If we were in pause, keep pause open
}
let _toastT=null;
function toast(msg,dur=2000){
  const el=document.getElementById('toast');
  el.textContent=msg; el.style.opacity='1';
  clearTimeout(_toastT);
  _toastT=setTimeout(()=>el.style.opacity='0',dur);
}

/* ============================================================
   MAIN GAME STATE (G)
   Orchestrates all systems, drives the game loop.
============================================================ */
const G={
  scene:null, camera:null, renderer:null,
  world:null, player:null, tc:null,
  dayNight:null, weather:null, highlight:null,
  running:false, paused:false,
  breaking:false, breakT:0, lastHit:null,
  fps:0, fpsF:0, fpsT:0, prevT:0,

  /* Initialise Three.js renderer, scene, camera — called once at page load */
  init(){
    const canvas=document.getElementById('c');
    this.renderer=new THREE.WebGLRenderer({
      canvas, antialias:false, powerPreference:'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio,1.5));
    this.renderer.setSize(window.innerWidth,window.innerHeight);

    this.scene=new THREE.Scene();

    this.camera=new THREE.PerspectiveCamera(
      CFG.FOV, window.innerWidth/window.innerHeight, 0.05, 600
    );

    window.addEventListener('resize',()=>{
      this.camera.aspect=window.innerWidth/window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth,window.innerHeight);
    });
  },

  /* ——— Start a fresh game ——— */
  newGame(seed){
    seed=seed||(Math.random()*99999|0);
    document.getElementById('startmenu').style.display='none';
    this._showLoading(0,'Creating world…');
    setTimeout(()=>this._boot(seed,false),60);
  },

  loadGame(){
    const seed=+(localStorage.getItem('vc_seed')||Math.random()*99999|0);
    document.getElementById('startmenu').style.display='none';
    this._showLoading(0,'Loading world…');
    setTimeout(()=>this._boot(seed,true),60);
  },

  _showLoading(pct,txt){
    document.getElementById('loading').style.display='flex';
    document.getElementById('lfill').style.width=pct+'%';
    document.getElementById('ltxt').textContent=txt;
  },

  /* Construct all game objects and start the loop */
  _boot(seed,doLoad){
    this._showLoading(20,'Generating terrain…');
    // Clear old scene
    while(this.scene.children.length) this.scene.remove(this.scene.children[0]);

    this.world=new World(this.scene,seed);
    this._showLoading(40,'Setting up player…');

    this.player=new Player(this.camera,this.world);

    // Pre-generate spawn area chunks
    for(let dz=-2;dz<=2;dz++) for(let dx=-2;dx<=2;dx++)
      this.world.getOrCreateChunk?.(dx,dz) || (() => {
        const chunk=new Chunk(dx,dz,this.world);
        this.world.generateChunk(chunk);
        this.world.chunks.set(this.world.key(dx,dz),chunk);
        this.world.buildQ.push(chunk);
      })();

    this._showLoading(60,'Building meshes…');
    // Build initial meshes synchronously before displaying
    while(this.world.buildQ.length) this.world.buildQ.shift().buildMesh();

    this._showLoading(75,'Locating spawn…');
    const sy=this.world.height(8,8)+2;
    this.player.pos.set(8,sy,8);

    if(doLoad){
      this.world.load();
      const pd=localStorage.getItem('vc_player');
      if(pd){ try{
        const d=JSON.parse(pd);
        this.player.pos.set(d.x,d.y,d.z);
        this.player.yaw=d.yaw||0;
        if(d.hotbar) this.player.hotbar=d.hotbar;
      }catch(e){} }
      toast('World loaded!');
    }

    this._showLoading(85,'Initialising systems…');
    this.dayNight=new DayNight(this.scene);
    this.highlight=new BlockHighlight(this.scene);
    this.weather=new Weather();
    this.tc=new TouchControls(this.player);

    UI.buildHotbar();

    this._showLoading(100,'Ready!');
    setTimeout(()=>{
      document.getElementById('loading').style.display='none';
      document.getElementById('hud').style.display='block';
      document.getElementById('tc').style.display='block';
      this.running=true; this.paused=false;
      this.prevT=performance.now();
      requestAnimationFrame(t=>this.loop(t));
    },200);
  },

  /* Main game loop */
  loop(ts){
    if(!this.running) return;
    const dt=Math.min((ts-this.prevT)/1000,.1);
    this.prevT=ts;

    if(!this.paused){
      this.update(dt);
    }
    this.renderer.render(this.scene,this.camera);

    // FPS counter (update every 0.5s)
    this.fpsF++; this.fpsT+=dt;
    if(this.fpsT>=.5){
      this.fps=Math.round(this.fpsF/this.fpsT);
      this.fpsF=0; this.fpsT=0;
      document.getElementById('fps').textContent=`FPS ${this.fps}`;
    }

    requestAnimationFrame(t=>this.loop(t));
  },

  update(dt){
    const p=this.player, w=this.world;

    // Update player physics and camera
    p.update(dt);

    // Load / build / unload chunks around player
    w.tick(p.pos.x,p.pos.z);

    // Raycast for block targeting
    const eyePos=new THREE.Vector3(p.pos.x, p.pos.y+p.EYE, p.pos.z);
    this.lastHit=w.raycast(eyePos,p.getDir());

    // Block highlight outline
    this.highlight.update(this.lastHit);

    // Block breaking (hold break button)
    this._handleBreaking(dt);

    // Day/night & weather
    this.dayNight.update(dt);
    this.weather.update(dt);

    // HUD status bars
    UI.updateStatus(p);
  },

  _handleBreaking(dt){
    if(this.breaking&&this.lastHit&&this.lastHit.hit){
      const bid=this.lastHit.b;
      const props=BP[bid];
      if(!props||props.hard<0) return; // unbreakable
      this.breakT+=dt;
      const needed=props.hard*CFG.BREAK_MUL;
      const pct=Math.min(1,this.breakT/needed)*100;
      document.getElementById('bprog').style.display='block';
      document.getElementById('bfill').style.width=pct+'%';
      if(this.breakT>=needed){
        const pos=this.lastHit.pos;
        this.world.setBlock(pos.x,pos.y,pos.z,B.AIR);
        if(props.drop) this.player.addToInventory(props.drop);
        UI.buildHotbar();
        this.breakT=0;
        document.getElementById('bprog').style.display='none';
      }
    } else {
      if(!this.breaking){ this.breakT=0; document.getElementById('bprog').style.display='none'; }
    }
  },

  placeBlock(){
    const p=this.player;
    if(!this.lastHit||!this.lastHit.hit||!this.lastHit.place) return;
    const bid=p.hotbar[p.slot];
    if(!bid) return;
    const pl=this.lastHit.place;
    // Don't place inside the player's bounding box
    const pw=p.PW, ph=p.PH;
    if(pl.x+1>p.pos.x-pw&&pl.x<p.pos.x+pw&&
       pl.y+1>p.pos.y&&pl.y<p.pos.y+ph&&
       pl.z+1>p.pos.z-pw&&pl.z<p.pos.z+pw) return;
    this.world.setBlock(pl.x,pl.y,pl.z,bid);
  },

  pause(){
    this.paused=true;
    document.getElementById('pauseov').style.display='flex';
  },

  resume(){
    this.paused=false;
    document.getElementById('pauseov').style.display='none';
    closeOv('settingsov');
  },

  save(){
    const ok=this.world.save();
    if(ok&&this.player){
      const p=this.player;
      localStorage.setItem('vc_player',JSON.stringify({
        x:p.pos.x,y:p.pos.y,z:p.pos.z,yaw:p.yaw,hotbar:p.hotbar
      }));
      toast('World saved!');
    } else { toast('Save failed – storage full?'); }
  },

  quit(){
    this.running=false;
    document.getElementById('hud').style.display='none';
    document.getElementById('tc').style.display='none';
    closeOv('pauseov'); closeOv('settingsov');
    // Dispose all chunk geometry
    if(this.world){ for(const c of this.world.chunks.values()) c.dispose(); }
    while(this.scene.children.length) this.scene.remove(this.scene.children[0]);
    document.getElementById('startmenu').style.display='flex';
  },

  respawn(){ this.player.respawn(); },

  setRD(v){
    document.getElementById('rdv').textContent=v;
    if(this.world) this.world.rd=v;
  },

  setFOV(v){
    document.getElementById('fovv').textContent=v;
    this.camera.fov=v;
    this.camera.updateProjectionMatrix();
  }
};

/* ============================================================
   ENTRY POINT — run when page is ready
============================================================ */
window.addEventListener('load',()=>{
  // Initialise renderer, hide loading, show start menu
  G.init();
  document.getElementById('loading').style.display='none';
  document.getElementById('startmenu').style.display='flex';

  // Prevent default scroll/zoom gestures
  document.addEventListener('touchmove',e=>e.preventDefault(),{passive:false});
  document.addEventListener('gesturestart',e=>e.preventDefault());
  document.addEventListener('contextmenu',e=>e.preventDefault());

  // Request fullscreen on first touch
  document.body.addEventListener('touchstart',()=>{
    if(document.documentElement.requestFullscreen)
      document.documentElement.requestFullscreen().catch(()=>{});
  },{once:true});
});