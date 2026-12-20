// Coarse-to-fine block matching with a symmetric, two-source warp.
@group(0) @binding(0) var<storage,read> before:array<u32>;
@group(0) @binding(1) var<storage,read> after:array<u32>;
@group(0) @binding(2) var<storage,read_write> outputPixels:array<u32>;
@group(0) @binding(3) var<storage,read> cfg:array<u32>;
var<workgroup> motion:vec2i;
fn indexOf(p:vec2i)->u32{
 let q=vec2u(clamp(p,vec2i(0),vec2i(i32(cfg[0]),i32(cfg[1]))-1));
 return q.y*cfg[0]+q.x;
}
fn luma(v:u32)->i32{return i32(v&255u)+2*i32((v>>8u)&255u)+i32((v>>16u)&255u);}
fn residual(o:vec2i,v:vec2i)->i32{
 var e=abs(v.x)+abs(v.y);
 for(var y=0;y<8;y+=2){for(var x=0;x<8;x+=2){
 let p=o+vec2i(x,y);
 e+=abs(luma(before[indexOf(p)])-luma(after[indexOf(p+v)]));
 }}return e;
}
fn pixel(p:vec2i,b:bool)->vec4f{
 let i=indexOf(p);
 if b{return unpack4x8unorm(after[i]);}
 return unpack4x8unorm(before[i]);
}
fn sampleAt(p:vec2f,b:bool)->vec4f{
 let base=vec2i(floor(p));let f=fract(p);
 return mix(mix(pixel(base,b),pixel(base+vec2i(1,0),b),f.x),mix(pixel(base+vec2i(0,1),b),pixel(base+vec2i(1,1),b),f.x),f.y);
}
@compute @workgroup_size(8,8)
fn warp(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32){
 if lane==0u{
 let o=vec2i(id.xy);
 var v=vec2i(0);
 if cfg[3]!=0u{
 var best=residual(o,v);
 for(var step=4;step>0;step/=2){
 let base=v;
 for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){
 let trial=base+vec2i(x,y)*step;
 let cost=residual(o,trial);
 if cost<best{v=trial;best=cost;}
 }}}
 if best>3000{v=vec2i(0);}
 }motion=v;
 }
 workgroupBarrier();
 if id.x>=cfg[0]||id.y>=cfg[1]{return;}
 let t=f32(cfg[2])/65536.;
 let p=vec2f(id.xy);let v=vec2f(motion);
 outputPixels[id.y*cfg[0]+id.x]=pack4x8unorm(mix(sampleAt(p-t*v,false),sampleAt(p+(1.-t)*v,true),t));
}
