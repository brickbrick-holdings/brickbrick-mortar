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
// P010 stores two left-aligned 10-bit components per little-endian word.
// Keep the low bits through YCbCr conversion and the scene-linear texture.
fn sample10(i:u32)->f32{return f32((pixel(i>>1u)>>((i&1u)*16u+6u))&1023u);}
fn inversePQ(v:vec3f)->vec3f{
 let n=pow(clamp(v,vec3f(0.),vec3f(1.)),vec3f(32./2523.));
 let scene=pow(max(n-3424./4096.,vec3f(0.))/(2413./128.-(2392./128.)*n),vec3f(16384./2610.))/0.0203;
 return mat3x3f(vec3f(1.660491,-.12455,-.018151),vec3f(-.587641,1.1329,-.100579),vec3f(-.07285,-.00835,1.11873))*scene;
}
fn lut(pt:vec3u)->vec3f{
 let n=u32(params[start+9]);
 let k=16u+3u*(pt.x+n*(pt.y+n*pt.z));
 return vec3f(params[start+k],params[start+k+1],params[start+k+2]);
}
fn splineIndex(i:i32,cyclic:bool)->u32{
 return u32(select(clamp(i,0,6),(i+6)%6,cyclic));
}
fn spline(k:u32,t:f32,cyclic:bool)->f32{
 let u=clamp(t,0.,1.)*6.;
 let i=min(5,i32(u));
 let x=u-f32(i);
 let a=params[k+splineIndex(i-1,cyclic)];
 let b=params[k+splineIndex(i,cyclic)];
 let c=params[k+splineIndex(i+1,cyclic)];
 let d=params[k+splineIndex(i+2,cyclic)];
 return b+0.5*x*(c-a+x*(2.*a-5.*b+4.*c-d+x*(3.*(b-c)+d-a)));
}
fn secondary(rgb:vec3f,k:u32)->vec3f{
 let v=clamp(rgb,vec3f(0),vec3f(1));
 let high=max(max(v.r,v.g),v.b);
 let low=min(min(v.r,v.g),v.b);
 let chroma=high-low;
 let light=(high+low)*0.5;
 let sat=chroma/max(1e-6,1.-abs(2.*light-1.));
 var hue=0.;
 if(chroma>=1e-6){
  if(high==v.x){hue=fract((v.y-v.z)/chroma/6.);}
  else if(high==v.y){hue=((v.z-v.x)/chroma+2.)/6.;}
  else{hue=((v.x-v.y)/chroma+4.)/6.;}
 }
 var weight=1.;
 if(params[k]>0.){
  let delta=abs(hue-params[k+1u]);
  let distance=vec4f(params[k+2u]*0.5-min(delta,1.-delta),sat-params[k+3u],light-params[k+4u],params[k+5u]-light);
  let f=clamp(distance*24.+0.5,vec4f(0.),vec4f(1.));
  weight=f.x*f.y*f.z*f.w;
 }
 let base=k+6u;
 let h=fract(hue+spline(base+28u,hue,true));
 let s=clamp(sat+spline(base+35u,hue,true),0.,1.);
 let l=clamp(light+spline(base+42u,hue,true),0.,1.);
 let ramp=clamp(abs(fract(vec3f(h)+vec3f(0.,2./3.,1./3.))*6.-3.)-1.,vec3f(0),vec3f(1));
 let adjusted=l+(ramp-0.5)*((1.-abs(2.*l-1.))*s);
 let lum=spline(base,dot(v,vec3f(0.2126,0.7152,0.0722)),false);
 let channels=vec3f(spline(base+7u,adjusted.r,false),spline(base+14u,adjusted.g,false),spline(base+21u,adjusted.b,false));
 return mix(rgb,adjusted+lum+channels,weight);
}
fn grade(inputColor:vec3f)->vec3f{
 var color=inputColor;
 let n=u32(params[start+9u]);
 let offset=29u+3u*n*n*n;
 var len=u32(params[5u+layerIndex*3u]);
 if(len>=offset+70u){len=offset-13u+u32(params[start+offset+68u]);}
 if(len>=offset+4u){
  let base=start+offset;
  let primaries=(color*exp2(params[base])-0.5)*params[base+1u]+0.5;
  let l=dot(primaries,vec3f(0.2126,0.7152,0.0722));
  color=mix(vec3f(l),primaries,params[base+2u])+vec3f(0.15,0.0,-0.15)*params[base+3u];
  if(len>=offset+13u){
   let t=clamp(l,0.,1.);
   let weight=vec3f((1.-t)*(1.-t),2.*t*(1.-t),t*t);
   for(var j=0u;j<3u;j++){
    let i=base+4u+j*3u;
    let x=params[i];let y=params[i+1u]*0.866;
    color+=weight[j]*(vec3f(x,-0.5*x-y,-0.5*x+y)*0.32+params[i+2u]*0.5);
   }
  }
  if(len>=offset+68u){color=secondary(color,base+13u);}
 }
 if(n<2u){return color;}
 let c=clamp(color,vec3f(0),vec3f(1))*(params[start+9]-1.0);
 let a=vec3u(floor(c));let b=vec3u(ceil(c));let t=fract(c);
 return mix(
 mix(mix(lut(a),lut(vec3u(b.x,a.yz)),t.x),mix(lut(vec3u(a.x,b.y,a.z)),lut(vec3u(b.xy,a.z)),t.x),t.y),
 mix(mix(lut(vec3u(a.xy,b.z)),lut(vec3u(b.x,a.y,b.z)),t.x),mix(lut(vec3u(a.x,b.yz)),lut(b),t.x),t.y),t.z);
}
fn shapeValue(i:u32)->f32{return bitcast<f32>(pixel(i));}
fn vectorDistance(pt:vec2f)->f32{
 let k=shapeValue(0u);let halfSize=max(vec2f(0.5),vec2f(shapeValue(1u),shapeValue(2u)));
 let p=abs(pt);
 if(k==2.){return (length(pt/halfSize)-1.)*min(halfSize.x,halfSize.y);}
 var rad=select(0.,min(shapeValue(3u),min(halfSize.x,halfSize.y)),k==1.);
 if(k==5.){rad=min(halfSize.x,halfSize.y);}
 if(k==3.){return max(p.x-halfSize.x,p.y-halfSize.y);}
 if(k==4.){
 let head=min(halfSize.y*1.6,halfSize.x);
 let shaft=max(max(-pt.x-halfSize.x,pt.x-halfSize.x+head),p.y-halfSize.y*.24);
 let tip=max(halfSize.x-head-pt.x,(pt.x-halfSize.x+p.y*head/halfSize.y)*.65);
 return min(shaft,tip);
 }
 let d=p-halfSize+rad;
 return length(max(d,vec2f(0.)))+min(max(d.x,d.y),0.)-rad;
}
fn vectorPixel(pt:vec2f,size:vec2f)->vec4f{
 let p=floor(pt)+.5-size*.5;let d=vectorDistance(p);
 let k=size.y/1080.;
 let shadow=shapeValue(5u)*(1.-smoothstep(-8.*k,22.*k,vectorDistance(p-vec2f(4.,10.)*k)));
 let full=clamp(.5-d,.0,1.);let inside=clamp(.5-d-shapeValue(4u),0.,1.);
 let alpha=full+(1.-full)*shadow;
 let f=vec3f(shapeValue(6u),shapeValue(7u),shapeValue(8u));
 let s=vec3f(shapeValue(9u),shapeValue(10u),shapeValue(11u));
 return vec4f((inside*f+(full-inside)*s)/max(alpha,.000001),alpha);
}
fn tex(pos:vec2f,size:vec2f)->vec4f{
 if(params[start+14]==7.){return vectorPixel(pos,size);}
 let q=vec2u(clamp(pos,vec2f(0),size-1.0));
 let stride=u32(size.x);
 let off=q.y*stride+q.x;
 var c:vec4f;
 if(params[start+14]==6.){
   let rg=unpack2x16float(pixel(off*2u));
   let ba=unpack2x16float(pixel(off*2u+1u));
   return vec4f(srgb(max(vec3f(0),vec3f(rg,ba.x))),ba.y);
 }
 if(planar){
   let uv=stride*u32(size.y)+(q.y/2u)*stride+(q.x&~1u);
   let fmt=params[start+14];
   if(fmt>=3.){
     let y=(sample10(off)-64.)/876.;
     let u=(sample10(uv)-512.)/896.;
     let v=(sample10(uv+1u)-512.)/896.;
     if(fmt==4.){
       let rgb=y+vec3f(1.4746*v,-.164553*u-.571353*v,1.8814*u);
       return vec4f(srgb(max(inversePQ(rgb),vec3f(0.))),1.);
     }
     if(fmt==5.){return vec4f(y+vec3f(1.402*v,-.344136*u-.714136*v,1.772*u),1.);}
     return vec4f(y+vec3f(1.5748*v,-.187324*u-.468124*v,1.8556*u),1.);
   }
   c=vec4f(sample8(off),sample8(uv),sample8(uv+1u),1.0);
 }else{c=unpack4x8unorm(pixel(off));}
 if(params[start+14]<0.0){return vec4f(c.bgr,1.0);}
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
// Per-layer effects read neighbours from the unmodified source texture.
fn rack(input:vec4f,s:vec2f,size:vec2f,k:u32,len:u32)->vec4f{
 var rgb=input.rgb;var alpha=input.a;var inside=false;var distance2=1e9;
 for(var j=k+83u;j+9u<=len;j+=9u){
  let p=start+j;let kind=u32(params[p]);let amt=params[p+1u];let r=params[p+2u];
  let key=vec3f(params[p+3u],params[p+4u],params[p+5u]);
  if(kind==11u){
   let a=vec2f(amt,r);let b=key.xy;let edge=b-a;let delta=s/size-a;
   let t=clamp(dot(delta,edge)/max(dot(edge,edge),1e-12),0.,1.);
   let d=delta-edge*t;distance2=min(distance2,dot(d,d));
   if((a.y>s.y/size.y)!=(b.y>s.y/size.y)){if(delta.x<edge.x*delta.y/edge.y){inside=!inside;}}
   if(params[p+8u]>0.){
    let sd=select(-1.,1.,inside)*sqrt(distance2)+params[p+6u];
    let edgeWidth=max(0.00001,key.z);
    let cov=smoothstep(-edgeWidth,edgeWidth,sd);
    alpha*=select(cov,1.-cov,params[p+7u]>0.);
   }
   continue;
  }
  if(amt==0.0){continue;}
  if(kind==1u){
   let d=distance(key,rgb)*0.57735027;
   let a=smoothstep(amt+params[p+8u]*0.2,amt+params[p+8u]*0.2+max(0.001,params[p+6u]),d);
   alpha*=a;
   let spill=params[p+7u]*(1.-a);
   rgb=mix(rgb,min(rgb,vec3f(dot(rgb,vec3f(0.33333333)))),key*spill);
  }else if(kind==2u){
   let q=(s/size-0.5)*2.;
   rgb*=1.-amt*clamp(dot(q,q)*0.6,0.,1.);
  }else if(kind==3u){
   rgb+=vec3f(amt*emulsion(rgb,s,u32(params[start+k+82u]),r));
  }else if(kind==12u){
   let block=max(1u,u32(r+0.5));
   let point=vec2f((vec2u(s)/block)*block+vec2u(block/2u));
   let dist=distance(s,key.xy*size)/min(size.x,size.y);
   let coverage=1.-smoothstep(key.z*0.9,key.z+0.00001,dist);
   rgb=mix(rgb,tex(point,size).rgb,amt*coverage);
  }else if(kind==4u){
   let offset=(s/size-0.5)*r;
   rgb=mix(rgb,vec3f(tex(s+offset,size).r,rgb.g,tex(s-offset,size).b),amt);
  }else if(kind==5u){
   let shadow=tex(s-vec2f(r),size).a*amt*(1.-alpha);
   rgb=(rgb*alpha+key*shadow)/max(0.00001,alpha+shadow);
   alpha+=shadow;
  }else if(kind==6u||kind==7u){
   let dir=select(vec2f(cos(params[p+6u]*6.2831853),sin(params[p+6u]*6.2831853)),s/size-0.5,kind==7u);
   var acc=vec3f(0.);
   for(var n=-4;n<=4;n++){acc+=tex(s+dir*r*f32(n)*0.25,size).rgb;}
   rgb=mix(rgb,acc/9.,amt);
  }else{
   let x=vec2f(r,0.);let y=x.yx;
   let avg=(tex(s+x,size).rgb+tex(s-x,size).rgb+tex(s+y,size).rgb+tex(s-y,size).rgb)*0.25;
   if(kind==8u){rgb+=(rgb-avg)*amt;}
   else if(kind==9u){rgb+=max(vec3f(0.),avg-0.42)*amt;}
   else {rgb+=halation(rgb,s,size,r)*amt;}
  }
  rgb=clamp(rgb,vec3f(0.),vec3f(1.));
 }
 return vec4f(rgb,alpha);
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
 var src=tex(base,size);
 if(any(t!=vec2f(0.))){
    src=mix(mix(src,tex(base+vec2f(1,0),size),t.x),mix(tex(base+vec2f(0,1),size),tex(base+1.0,size),t.x),t.y);
 }
 if(params[start+15]>0.0){src=verticalGaussian(s,size,params[start+15]);}
 let total=u32(params[5u+layerIndex*3u]);
 if(total>=k+92u){src=rack(src,s,size,k,total);}
 let old=srgb(bottom);
 let ceiling=select(vec3f(1.),vec3f(8.),params[2]==2.0||params[2]==5.0);
 let col=composite(old,clamp(mix(grade(src.xyz),vec3f(params[start+13]),params[start+12]),vec3f(0),ceiling),mode);
 return mix(bottom,linear(clamp(col,vec3f(0),ceiling)),clamp(src.a*params[start+8]*coverage,0.0,1.0));
}

// All four normal layers are 8-bit sRGB. Share exact transfer values
// across the workgroup and keep blending in linear light.
var<workgroup> transfer:array<f32,256>;
fn decodePacked(v:u32)->vec3f{
 return vec3f(transfer[v&255u],transfer[(v>>8u)&255u],transfer[(v>>16u)&255u]);
}
fn overNormal(rgb:vec3f,packed:u32,opacity:f32)->vec3f{
 return mix(rgb,decodePacked(packed),clamp(f32(packed>>24u)*(opacity/255.0),0.0,1.0));
}
@compute @workgroup_size(256)
fn layers4(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_index) lane:u32){
 for(var pos=0u;pos<1024u;pos+=256u){
 let i=block.x*1024u+lane+pos;
 if(i>=u32(params[16])*u32(params[17])){return;}
 let count=u32(params[0]);
 let size=u32(params[u32(params[4])]);
 let pt=vec2i(vec2u(i%size,i/size));
 var color=vec3f(0);
 if(params[1]==0.0){color=linear(unpack4x8unorm(bg[i]).rgb);}
 if(params[1]==3.0){color=vec3f(unpack2x16float(bg[i*2u]),unpack2x16float(bg[i*2u+1u]).x);}
 if(params[1]==2.0){color=textureLoad(previousLinear,pt,0).rgb;}
 for(var j=0u;j<count;j++){
  layerIndex=j;
  start=u32(params[4u+3u*j]);
  planar=params[6u+3u*j]!=0.0;
  color=applyLayer(i,color);
 }
 if(params[3]==1.0){dst[i]=pack4x8unorm(vec4f(srgb(color),1.0));}
 else if(params[3]==2.){dst[i*2u]=pack2x16float(color.rg);dst[i*2u+1u]=pack2x16float(vec2f(color.b,1.));}
 else{textureStore(nextLinear,pt,vec4f(color,1.0));}
 }
}

// Specialize the common untransformed blend so the compiler can use fewer
// registers than the general mask, grade, crop and multi-format kernel.
@compute @workgroup_size(256)
fn normal4(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_index) lane:u32){
 transfer[lane]=linear(vec3f(f32(lane)/255.0)).x;
 workgroupBarrier();
 for(var pos=0u;pos<1024u;pos+=256u){
 let i=block.x*1024u+lane+pos;
 if(i>=arrayLength(&dst)){return;}
 let count=u32(params[0]);
 var color=0xff000000u;
 if(params[1]==0.0){color=bg[i];}
 // For untransformed normal layers blend in linear space, round only at output.

   var rgb=decodePacked(color);
   rgb=overNormal(rgb,fg[i],params[u32(params[4])+8u]);
   if(count>1u){rgb=overNormal(rgb,fg1[i],params[u32(params[7])+8u]);}
   if(count>2u){rgb=overNormal(rgb,fg2[i],params[u32(params[10])+8u]);}
   if(count>3u){rgb=overNormal(rgb,fg3[i],params[u32(params[13])+8u]);}
   dst[i]=pack4x8unorm(vec4f(srgb(rgb),1.0));

}
}
