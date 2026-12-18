@group(0) @binding(0) var<storage,read> bottom:array<vec4<f32>>;
@group(0) @binding(1) var<storage,read> top:array<vec4<f32>>;
@group(0) @binding(2) var<storage,read> mode:u32;
@group(0) @binding(3) var<storage,read_write> dst:array<vec4<f32>>;
@compute @workgroup_size(64)
fn compose(@builtin(global_invocation_id) gid:vec3<u32>){
 let i=gid.x;
 if(i>=arrayLength(&dst)){return;}
 let b=bottom[i];let f=top[i];
 var rgb=f.rgb;
 if(mode==1u){rgb=f.rgb*b.rgb;}
 if(mode==2u){rgb=f.rgb+b.rgb-f.rgb*b.rgb;}
 let a=f.a+b.a*(1.-f.a);
 dst[i]=vec4<f32>((f.a*mix(f.rgb,rgb,b.a)+(1.-f.a)*b.a*b.rgb)/max(a,1e-12),a);
}
