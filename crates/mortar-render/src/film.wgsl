// A coarse emulsion sample carries midtone texture across nearby pixels.
// Fine grains stay independent. Both change with the local exposure frame.
fn crystal(x:u32,y:u32,f:u32)->f32{
 var h=x*1664525u+y*1013904223u+f*2246822519u;
 h=(h^(h>>16u))*2246822519u;h=h^(h>>13u);
 return f32(h&65535u)/65535.-0.5;
}
fn emulsion(rgb:vec3f,s:vec2f,f:u32,r:f32)->f32{
 let l=clamp(dot(rgb,vec3f(.2126,.7152,.0722)),0.,1.);
 let q=vec2u(s);let coarse=q/u32(clamp(round(r),2.,5.));
 return mix(crystal(q.x,q.y,f),crystal(coarse.x,coarse.y,f+311u),.52*(1.-l))*sqrt(l*(1.-l));
}
fn hot(s:vec2f,size:vec2f)->f32{
 return max(0.,dot(tex(s,size).rgb,vec3f(.3,.6,.1))-.62)/.38;
}
fn scatter(s:vec2f,size:vec2f,r:f32)->f32{
 let x=vec2f(r,0.);let y=x.yx;
 return .25*(hot(s+x,size)+hot(s-x,size)+hot(s+y,size)+hot(s-y,size));
}
fn halation(rgb:vec3f,s:vec2f,size:vec2f,r:f32)->vec3f{
 let near=scatter(s,size,r*.45);let far=scatter(s,size,r*1.6);
 return (near*vec3f(.68,.19,.045)+far*vec3f(.32,.04,.008))*(1.-clamp(dot(rgb,vec3f(.3,.6,.1)),0.,1.));
}
