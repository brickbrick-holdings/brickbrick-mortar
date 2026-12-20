// Nine Gaussian taps per axis. The horizontal surface stores premultiplied linear color.
@group(0) @binding(10) var blurOut:texture_storage_2d<rgba16float,write>;
fn kernel(j:i32)->f32{return exp(-0.125*f32(j*j));}
@compute @workgroup_size(16,16)
fn blurX(@builtin(global_invocation_id) tid:vec3u){
 layerIndex=0u;
 start=u32(params[4]);planar=params[6]!=0.0;
 let size=vec2f(params[start+2],params[start+3]);
 if(any(tid.xy>=vec2u(size))){return;}
 var sum=vec4f(0.0);var total=0.0;
 for(var j=-4;j<=4;j++){
  let offset=round(f32(j)*params[start+15]*0.5);
  let c=tex(vec2f(tid.xy)+vec2f(offset,0),size);
  let weight=kernel(j);
  sum+=vec4f(linear(clamp(c.rgb,vec3f(0),vec3f(select(1.,8.,params[2]==2.||params[2]==5.))))*c.a,c.a)*weight;
  total+=weight;
 }
 textureStore(blurOut,vec2i(tid.xy),sum/total);
}
fn verticalGaussian(p:vec2f,size:vec2f,radius:f32)->vec4f{
 var sum=vec4f(0.0);var total=0.0;
 for(var j=-4;j<=4;j++){
  let offset=round(f32(j)*radius*0.5);
  let q=vec2i(clamp(p+vec2f(0,offset),vec2f(0),size-1.0));
  let weight=kernel(j);
  sum+=textureLoad(horizontal,q,0)*weight;
  total+=weight;
 }
 return vec4f(srgb(sum.rgb/max(0.00001,sum.a)),sum.a/total);
}
