// Four columns and two rows own two packed Y words and one packed UV word.
// Use the exact limited-range integer coefficients in mortar-codecs::nv12_into.
@group(0) @binding(0) var<storage,read> rgba:array<u32>;
@group(0) @binding(1) var<storage,read_write> nv12:array<u32>;
@group(0) @binding(2) var<storage,read> params:array<f32>;

fn rgb(i:u32)->vec3i {
    let p=rgba[i];
    return vec3i((vec3u(p) >> vec3u(0u,8u,16u)) & vec3u(255u));
}

fn luma(s:vec3i,hd:bool)->u32 {
    let y=select(vec3i(66,129,25),vec3i(47,157,16),hd);
    return u32(16 + ((dot(s,y)+128) >> 8u));
}

fn chroma(s:vec3i,hd:bool)->u32 {
    let u=select(vec3i(-38,-74,112),vec3i(-26,-87,112),hd);
    let v=select(vec3i(112,-94,-18),vec3i(112,-102,-10),hd);
    let cb=u32(128 + ((dot(s,u)+512) >> 10u));
    let cr=u32(128 + ((dot(s,v)+512) >> 10u));
    return cb | (cr << 8u);
}

@compute @workgroup_size(256)
fn pack_nv12(@builtin(global_invocation_id) id:vec3u) {
    // First layer metadata begins at the offset in header slot four.
    let p=u32(params[4]);
    let w=u32(params[p]);
    let h=u32(params[p+1u]);
    let hd=h>=720u;
    if(id.x>=w*h/8u){return;}
    let i=id.x*4u+(id.x*4u/w)*w;
    var top=0u;
    var bottom=0u;
    var uv=0u;
    for(var col=0u; col<4u; col+=2u) {
        let a=rgb(i+col);
        let b=rgb(i+col+1u);
        let c=rgb(i+col+w);
        let d=rgb(i+col+w+1u);
        let shift=col*8u;
        top|=(luma(a,hd) | (luma(b,hd)<<8u)) << shift;
        bottom|=(luma(c,hd) | (luma(d,hd)<<8u)) << shift;
        uv|=chroma(a+b+c+d,hd) << shift;
    }
    nv12[i/4u]=top;
    nv12[(i+w)/4u]=bottom;
    nv12[w*h/4u+id.x]=uv;
}
