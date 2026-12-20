// The final scene-linear texture is sampled before any RGBA8 readback.
@group(0) @binding(0) var src:texture_2d<f32>;
@group(0) @binding(1) var<storage,read_write> out10:array<u32>;
@group(0) @binding(2) var<storage,read> profileData:array<f32>;
fn pq(v:vec3f)->vec3f{
 let x=pow(max(v,vec3f(0.))*0.0203,vec3f(2610./16384.));
 return pow((3424./4096.+x*(2413./128.))/(1.+x*(2392./128.)),vec3f(2523./32.));
}
fn yuv(pt:vec2i)->vec3f{
 var v=max(textureLoad(src,pt,0).rgb,vec3f(0.));
 var k=vec3f(.2126,.7152,.0722);
 if profileData[2]==2. {
  v=pq(mat3x3f(vec3f(.627404,.069097,.016391),vec3f(.329283,.919540,.088013),vec3f(.043313,.011362,.895596))*v);
  k=vec3f(.2627,.678,.0593);
 }else{
  if profileData[2]==3. {v=mat3x3f(vec3f(.8225929,.0331995,.0170853),vec3f(.177534,.966784,.072396),vec3f(0.,0.,.910301))*v;}
  v=select(1.055*pow(v,vec3f(1./2.4))-.055,v*12.92,v<=vec3f(.0031308));
 }
 let y=dot(v,k);
 return vec3f(y,(v.b-y)/(2.-2.*k.b),(v.r-y)/(2.-2.*k.r));
}
fn word(a:f32,b:f32)->u32{
 let v=vec2u(round(clamp(vec2f(a,b),vec2f(64.),vec2f(960.))));
 return (v.x<<6u)|(v.y<<22u);
}
@compute @workgroup_size(8,8)
fn pack10(@builtin(global_invocation_id) id:vec3u){
 let size=textureDimensions(src);
 if any(id.xy>=size/2u){return;}
 let pt=vec2i(id.xy*2u);
 let a=yuv(pt);let b=yuv(pt+vec2i(1,0));let c=yuv(pt+vec2i(0,1));let d=yuv(pt+vec2i(1,1));
 let i=id.y*size.x+id.x;
 out10[i]=word(64.+876.*a.x,64.+876.*b.x);
 out10[i+size.x/2u]=word(64.+876.*c.x,64.+876.*d.x);
 let uv=vec2f(512.)+224.*(a.yz+b.yz+c.yz+d.yz);
 out10[size.x*size.y/2u+id.y*size.x/2u+id.x]=word(uv.x,uv.y);
}
