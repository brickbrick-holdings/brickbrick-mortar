@group(0) @binding(0) var<storage,read> bg:array<u32>;
@group(0) @binding(1) var<storage,read> fg:array<u32>;
@group(0) @binding(2) var<storage,read> p:array<f32>;
@group(0) @binding(3) var<storage,read_write> dst:array<u32>;
fn linear(c:vec3f)->vec3f{return select(pow((c+0.055)/1.055,vec3f(2.4)),c/12.92,c<=vec3f(0.04045));}
fn srgb(c:vec3f)->vec3f{return select(1.055*pow(c,vec3f(1.0/2.4))-0.055,c*12.92,c<=vec3f(0.0031308));}
fn lut(pt:vec3u)->vec3f{
 let n=u32(p[9]);
 let k=16u+3u*(pt.x+n*(pt.y+n*pt.z));
 return vec3f(p[k],p[k+1],p[k+2]);
}
fn grade(color:vec3f)->vec3f{
 if(p[9]<2.0){return color;}
 let c=clamp(color,vec3f(0),vec3f(1))*(p[9]-1.0);
 let a=vec3u(floor(c));let b=vec3u(ceil(c));let t=fract(c);
 return mix(
 mix(mix(lut(a),lut(vec3u(b.x,a.yz)),t.x),mix(lut(vec3u(a.x,b.y,a.z)),lut(vec3u(b.xy,a.z)),t.x),t.y),
 mix(mix(lut(vec3u(a.xy,b.z)),lut(vec3u(b.x,a.y,b.z)),t.x),mix(lut(vec3u(a.x,b.yz)),lut(b),t.x),t.y),t.z);
}
fn tex(pos:vec2f,size:vec2f)->vec4f{
 let q=vec2u(clamp(pos,vec2f(0),size-1.0));
 let c=unpack4x8unorm(fg[q.y*u32(size.x)+q.x]);
 if(p[14]>0.0){
 let v=c.xyz-vec3f(16.0,128.0,128.0)/255.0;
 return vec4f(1.164*v.x+vec3f(1.596*v.z,-0.392*v.y-0.813*v.z,2.017*v.y),1);
 }
 return c;
}
@compute @workgroup_size(256)
fn layer(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;if(i>=arrayLength(&dst)){return;}
 let wh=vec2f(p[0],p[1]);let size=vec2f(p[2],p[3]);
 let xy=vec2f(f32(i%u32(p[0])),f32(i/u32(p[0])))+0.5;
 let uv=xy/wh;let d=xy-vec2f(p[4],p[5])*wh;
 let a=cos(p[7]);let b=sin(p[7]);
 let s=vec2f(a*d.x+b*d.y,-b*d.x+a*d.y)/p[6]+size*0.5;
 dst[i]=bg[i];
 if(any(s<vec2f(0))||any(s>=size)){return;}
 let u=p[11];let r=distance(uv,vec2f(0.5))*1.41421356;
 switch u32(p[10]){
 case 1u:{if(uv.x<1.0-u){return;}}
 case 2u:{if(uv.x>u){return;}}
 case 3u:{if(uv.x+uv.y>u*2.0){return;}}
 case 4u:{if(r>u){return;}}
 case 5u:{if(r<1.0-u){return;}}
 default:{}
 }
 let base=floor(s-0.5);let t=fract(s-0.5);
 var src=mix(mix(tex(base,size),tex(base+vec2f(1,0),size),t.x),mix(tex(base+vec2f(0,1),size),tex(base+1.0,size),t.x),t.y);
 if(p[15]>0.0){src=(src+tex(s+vec2f(p[15],0),size)+tex(s-vec2f(p[15],0),size))/3.0;}
 let old=unpack4x8unorm(bg[i]);
 let col=mix(grade(src.xyz),vec3f(p[13]),p[12]);
 let rgb=mix(linear(old.xyz),linear(clamp(col,vec3f(0),vec3f(1))),clamp(src.a*p[8],0.0,1.0));
 dst[i]=pack4x8unorm(vec4f(srgb(rgb),1.0));
}
