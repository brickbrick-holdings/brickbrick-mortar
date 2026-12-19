@group(0) @binding(0) var<storage,read> bg:array<u32>;
@group(0) @binding(1) var<storage,read> fg:array<u32>;
@group(0) @binding(2) var<storage,read> params:array<f32>;
@group(0) @binding(3) var<storage,read_write> dst:array<u32>;
@group(0) @binding(4) var<storage,read> fg1:array<u32>;
@group(0) @binding(5) var<storage,read> fg2:array<u32>;
@group(0) @binding(6) var<storage,read> fg3:array<u32>;
@group(0) @binding(7) var previousLinear:texture_2d<f32>;
@group(0) @binding(8) var nextLinear:texture_storage_2d<rgba16float,write>;
@group(0) @binding(9) var horizontal:texture_2d<f32>;
// Header stores count, clear flag, fast path and four triples (offset, length, format).
var<private> layerIndex:u32;
var<private> start:u32;
var<private> planar:bool;
fn pixel(i:u32)->u32{
 switch layerIndex {
  case 1u:{return fg1[i];}
  case 2u:{return fg2[i];}
  case 3u:{return fg3[i];}
  default:{return fg[i];}
 }
}
fn sample8(i:u32)->f32{return f32((pixel(i>>2u)>>((i&3u)*8u))&255u)/255.0;}
fn linear(c:vec3f)->vec3f{return select(pow((c+0.055)/1.055,vec3f(2.4)),c/12.92,c<=vec3f(0.04045));}
fn srgb(c:vec3f)->vec3f{return select(1.055*pow(c,vec3f(1.0/2.4))-0.055,c*12.92,c<=vec3f(0.0031308));}
fn lut(pt:vec3u)->vec3f{
 let n=u32(params[start+9]);
 let k=16u+3u*(pt.x+n*(pt.y+n*pt.z));
 return vec3f(params[start+k],params[start+k+1],params[start+k+2]);
}
fn grade(color:vec3f)->vec3f{
 if(params[start+9]<2.0){
  if(u32(params[5u+layerIndex*3u])<33u){return color;}
  let base=start+29u;
  let primaries=(color*exp2(params[base])-0.5)*params[base+1u]+0.5;
  let l=dot(primaries,vec3f(0.2126,0.7152,0.0722));
  return mix(vec3f(l),primaries,params[base+2u])+vec3f(0.15,0.0,-0.15)*params[base+3u];
 }
 let c=clamp(color,vec3f(0),vec3f(1))*(params[start+9]-1.0);
 let a=vec3u(floor(c));let b=vec3u(ceil(c));let t=fract(c);
 return mix(
 mix(mix(lut(a),lut(vec3u(b.x,a.yz)),t.x),mix(lut(vec3u(a.x,b.y,a.z)),lut(vec3u(b.xy,a.z)),t.x),t.y),
 mix(mix(lut(vec3u(a.xy,b.z)),lut(vec3u(b.x,a.y,b.z)),t.x),mix(lut(vec3u(a.x,b.yz)),lut(b),t.x),t.y),t.z);
}
fn tex(pos:vec2f,size:vec2f)->vec4f{
 let q=vec2u(clamp(pos,vec2f(0),size-1.0));
 let stride=u32(size.x);
 let off=q.y*stride+q.x;
 var c:vec4f;
 if(planar){
   let uv=stride*u32(size.y)+(q.y/2u)*stride+(q.x&~1u);
   c=vec4f(sample8(off),sample8(uv),sample8(uv+1u),1.0);
 }else{c=unpack4x8unorm(pixel(off));}
 if(params[start+14]>0.0){
 let v=c.xyz-vec3f(16.0,128.0,128.0)/255.0;
 if(params[start+14]==2.0){return vec4f(1.164*v.x+vec3f(1.793*v.z,-0.213*v.y-0.533*v.z,2.112*v.y),1);}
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
fn applyLayer(i:u32,bottom:vec3f)->vec3f{
 let wh=vec2f(params[start+0],params[start+1]);let size=vec2f(params[start+2],params[start+3]);
 let xy=vec2f(f32(i%u32(params[start+0])),f32(i/u32(params[start+0])))+0.5;
 let uv=xy/wh;let d=xy-vec2f(params[start+4],params[start+5])*wh;
 let a=cos(params[start+7]);let b=sin(params[start+7]);
 let n=u32(params[start+9]);let k=16u+3u*n*n*n;
 var stretch=1.0;
 if(u32(params[5u+layerIndex*3u])>=k+13u){stretch=max(0.05,params[start+k+12u]);}
 let s=vec2f(a*d.x+b*d.y,(-b*d.x+a*d.y)/stretch)/params[start+6]+size*0.5;

 if(any(s<vec2f(0))||any(s>=size)){return bottom;}
 var coverage=1.0;var mode=0u;
 if(u32(params[5u+layerIndex*3u])>=k+12u){
   mode=u32(params[start+k]);let pos=s/size;
   if(any(pos<vec2f(params[start+k+8u],params[start+k+9u]))||any(pos>=vec2f(params[start+k+10u],params[start+k+11u]))){return bottom;}
   if(params[start+k+1u]>0.0){
    let offset=abs(pos-vec2f(params[start+k+4u],params[start+k+5u]))*2.0/vec2f(params[start+k+6u],params[start+k+7u]);
    let dist=select(length(offset),max(offset.x,offset.y),params[start+k+1u]==1.0);
    coverage=select(0.0,1.0,dist<=1.0);
    if(params[start+k+3u]>0.0){coverage=smoothstep(0.0,1.0,(1.0-dist)/params[start+k+3u]+0.5);}
    if(params[start+k+2u]>0.0){coverage=1.0-coverage;}
    if(coverage<=0.0){return bottom;}
   }
 }
 let u=params[start+11];let r=distance(uv,vec2f(0.5))*1.41421356;
 switch u32(params[start+10]){
 case 1u:{if(uv.x<1.0-u){return bottom;}}
 case 2u:{if(uv.x>u){return bottom;}}
 case 3u:{if(uv.x+uv.y>u*2.0){return bottom;}}
 case 4u:{if(r>u){return bottom;}}
 case 5u:{if(r<1.0-u){return bottom;}}
 default:{}
 }
 let base=floor(s-0.5);let t=fract(s-0.5);
 var src=mix(mix(tex(base,size),tex(base+vec2f(1,0),size),t.x),mix(tex(base+vec2f(0,1),size),tex(base+1.0,size),t.x),t.y);
 if(params[start+15]>0.0){src=verticalGaussian(s,size,params[start+15]);}
 let old=srgb(bottom);
 let col=composite(old,clamp(mix(grade(src.xyz),vec3f(params[start+13]),params[start+12]),vec3f(0),vec3f(1)),mode);
 return mix(bottom,linear(clamp(col,vec3f(0),vec3f(1))),clamp(src.a*params[start+8]*coverage,0.0,1.0));
}

fn overNormal(rgb:vec3f,packed:u32,opacity:f32)->vec3f{
 let src=unpack4x8unorm(packed);
 return mix(rgb,linear(src.rgb),clamp(src.a*opacity,0.0,1.0));
}
@compute @workgroup_size(256)
fn layers4(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_index) lane:u32){
 for(var pos=0u;pos<1024u;pos+=256u){
 let i=block.x*1024u+lane+pos;
 if(i>=arrayLength(&dst)){return;}
 let count=u32(params[0]);
 let size=u32(params[u32(params[4])]);
 let pt=vec2i(vec2u(i%size,i/size));
 var color=vec3f(0);
 if(params[1]==0.0){color=linear(unpack4x8unorm(bg[i]).rgb);}
 if(params[1]==2.0){color=textureLoad(previousLinear,pt,0).rgb;}
 for(var j=0u;j<count;j++){
  layerIndex=j;
  start=u32(params[4u+3u*j]);
  planar=params[6u+3u*j]!=0.0;
  color=applyLayer(i,color);
 }
 if(params[3]==1.0){dst[i]=pack4x8unorm(vec4f(srgb(color),1.0));}
 else{textureStore(nextLinear,pt,vec4f(color,1.0));}
 }
}

// Specialize the common untransformed blend so the compiler can use fewer
// registers than the general mask, grade, crop and multi-format kernel.
@compute @workgroup_size(256)
fn normal4(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_index) lane:u32){
 for(var pos=0u;pos<1024u;pos+=256u){
 let i=block.x*1024u+lane+pos;
 if(i>=arrayLength(&dst)){return;}
 let count=u32(params[0]);
 var color=0xff000000u;
 if(params[1]==0.0){color=bg[i];}
 // For untransformed normal layers blend in linear space, round only at output.

   var rgb=linear(unpack4x8unorm(color).rgb);
   rgb=overNormal(rgb,fg[i],params[u32(params[4])+8u]);
   if(count>1u){rgb=overNormal(rgb,fg1[i],params[u32(params[7])+8u]);}
   if(count>2u){rgb=overNormal(rgb,fg2[i],params[u32(params[10])+8u]);}
   if(count>3u){rgb=overNormal(rgb,fg3[i],params[u32(params[13])+8u]);}
   dst[i]=pack4x8unorm(vec4f(srgb(rgb),1.0));

}
}
