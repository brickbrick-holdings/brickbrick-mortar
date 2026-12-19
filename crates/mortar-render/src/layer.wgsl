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
 if(p[14]==2.0){return vec4f(1.164*v.x+vec3f(1.793*v.z,-0.213*v.y-0.533*v.z,2.112*v.y),1);}
 return vec4f(1.164*v.x+vec3f(1.596*v.z,-0.392*v.y-0.813*v.z,2.017*v.y),1);
 }
 return c;
}
fn overlay(a:vec3f,b:vec3f)->vec3f{
 return select(1.0-2.0*(1.0-a)*(1.0-b),2.0*a*b,a<=vec3f(0.5));
}
fn composite(a:vec3f,b:vec3f,mode:u32)->vec3f{
 switch mode {
 case 1u:{return a*b;}
 case 2u:{return a+b-a*b;}
 case 3u:{return overlay(a,b);}
 case 4u:{
 let d=select(sqrt(a),((16.0*a-12.0)*a+4.0)*a,a<vec3f(0.25));
 return select(a+(2.0*b-1.0)*(d-a),a-(1.0-2.0*b)*a*(1.0-a),b<=vec3f(0.5));}
 case 5u:{return overlay(b,a);}
 case 6u:{return a+b;}
 case 7u:{return min(a,b);}
 case 8u:{return max(a,b);}
 case 9u:{return abs(a-b);}
 case 10u:{return a+b-2.0*a*b;}
 case 11u:{return b+dot(a-b,vec3f(0.3,0.59,0.11));}
 default:{return b;}
 }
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
 let n=u32(p[9]);let k=16u+3u*n*n*n;
 var coverage=1.0;var mode=0u;
 if(arrayLength(&p)>=k+12u){
   mode=u32(p[k]);let pos=s/size;
   if(any(pos<vec2f(p[k+8u],p[k+9u]))||any(pos>=vec2f(p[k+10u],p[k+11u]))){return;}
   if(p[k+1u]>0.0){
    let offset=abs(pos-vec2f(p[k+4u],p[k+5u]))*2.0/vec2f(p[k+6u],p[k+7u]);
    let dist=select(length(offset),max(offset.x,offset.y),p[k+1u]==1.0);
    coverage=select(0.0,1.0,dist<=1.0);
    if(p[k+3u]>0.0){coverage=smoothstep(0.0,1.0,(1.0-dist)/p[k+3u]+0.5);}
    if(p[k+2u]>0.0){coverage=1.0-coverage;}
    if(coverage<=0.0){return;}
   }
 }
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
 let col=composite(old.xyz,clamp(mix(grade(src.xyz),vec3f(p[13]),p[12]),vec3f(0),vec3f(1)),mode);
 let rgb=mix(linear(old.xyz),linear(clamp(col,vec3f(0),vec3f(1))),clamp(src.a*p[8]*coverage,0.0,1.0));
 dst[i]=pack4x8unorm(vec4f(srgb(rgb),1.0));
}
