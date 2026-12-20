import type { ScrubFrame } from "./ScrubSource";
// The native compositor outputs limited-range NV12. Keep both planes on the GPU.
export function yuvCanvas(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    preserveDrawingBuffer: true,
    depth: false,
    stencil: false,
  });
  if (!gl) return null;
  const g = gl;
  const program = g.createProgram()!;
  const add = (type: number, src: string) => {
    const shader = g.createShader(type)!;
    g.shaderSource(shader, "#version 300 es\n" + src);
    g.compileShader(shader);
    if (!g.getShaderParameter(shader, g.COMPILE_STATUS))
      throw Error(g.getShaderInfoLog(shader) || "Program shader failed");
    g.attachShader(program, shader);
    g.deleteShader(shader);
  };
  add(
    g.VERTEX_SHADER,
    `out vec2 uv;
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  uv=vec2(p.x,1.-p.y);
  gl_Position=vec4(p*2.-1.,0.,1.);
}`,
  );
  add(
    g.FRAGMENT_SHADER,
    `precision highp float;
in vec2 uv;
uniform sampler2D yPlane,uvPlane,rawY,rawUV,legacy;
uniform float wipe;
uniform mat3 matrix;
uniform bool rgba,sourcePlane;
uniform vec4 primary,glyphRect;
vec3 linearRGB(vec3 c){return mix(pow((c+.055)/1.055,vec3(2.4)),c/12.92,lessThanEqual(c,vec3(.04045)));}
vec3 srgb(vec3 c){return mix(1.055*pow(c,vec3(1./2.4))-.055,c*12.92,lessThanEqual(c,vec3(.0031308)));}
out vec4 pixel;
void main(){
 if(rgba){pixel=texture(legacy,uv);return;}
 bool left=uv.x<wipe;
 float y=left?texture(rawY,uv).r:texture(yPlane,uv).r;
 vec2 chroma=left?texture(rawUV,uv).rg:texture(uvPlane,uv).rg;
 vec3 rgb=matrix*(vec3(y,chroma)-vec3(16.,128.,128.)/255.);
 if(sourcePlane){
   rgb=(rgb*exp2(primary.x)-.5)*primary.y+.5;
   rgb=clamp(mix(vec3(dot(rgb,vec3(.2126,.7152,.0722))),rgb,primary.z)+vec3(.15,0.,-.15)*primary.w,0.,1.);
   if(glyphRect.z>0.){
     vec2 pt=(uv-glyphRect.xy)/glyphRect.zw+.5;
     if(all(greaterThanEqual(pt,vec2(0.)))&&all(lessThan(pt,vec2(1.)))){
       vec4 ink=texture(legacy,pt);
       rgb=srgb(mix(linearRGB(rgb),linearRGB(ink.rgb),ink.a));
     }
   }
 }
 pixel=vec4(rgb,1.);
}`,
  );
  g.linkProgram(program);
  if (!g.getProgramParameter(program, g.LINK_STATUS))
    throw Error(g.getProgramInfoLog(program) || "Monitor link failed");
  g.useProgram(program);
  const loc = (key: string) => g.getUniformLocation(program, key);
  const sourcePlane = loc("sourcePlane"),
    primary = loc("primary"),
    glyphRect = loc("glyphRect"),
    matrix = loc("matrix"),
    wipe = loc("wipe"),
    rgba = loc("rgba");
  g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
  const names = ["yPlane", "uvPlane", "rawY", "rawUV", "legacy"];
  const textures = names.map((name, i) => {
    const tex = g.createTexture()!;
    g.activeTexture(g.TEXTURE0 + i);
    g.bindTexture(g.TEXTURE_2D, tex);
    for (const dim of [g.TEXTURE_WRAP_S, g.TEXTURE_WRAP_T])
      g.texParameteri(g.TEXTURE_2D, dim, g.CLAMP_TO_EDGE);
    for (const mode of [g.TEXTURE_MIN_FILTER, g.TEXTURE_MAG_FILTER])
      g.texParameteri(g.TEXTURE_2D, mode, g.NEAREST);
    g.texImage2D(
      g.TEXTURE_2D,
      0,
      g.RGBA,
      1,
      1,
      0,
      g.RGBA,
      g.UNSIGNED_BYTE,
      null,
    );
    g.uniform1i(loc(name), i);
    return tex;
  });
  const sizes = names.map(() => 0);
  function put(id: number, w: number, h: number, bytes: Uint8Array) {
    const uv = id % 2 === 1,
      fmt = uv ? g.RG : g.RED;
    g.activeTexture(g.TEXTURE0 + id);
    g.bindTexture(g.TEXTURE_2D, textures[id]);
    if (sizes[id] !== w * 65536 + h) {
      g.texImage2D(
        g.TEXTURE_2D,
        0,
        uv ? g.RG8 : g.R8,
        w,
        h,
        0,
        fmt,
        g.UNSIGNED_BYTE,
        null,
      );
      sizes[id] = w * 65536 + h;
    }
    g.texSubImage2D(g.TEXTURE_2D, 0, 0, 0, w, h, fmt, g.UNSIGNED_BYTE, bytes);
  }
  const draw = () => {
    g.viewport(0, 0, canvas.width, canvas.height);
    g.drawArrays(g.TRIANGLES, 0, 3);
  };
  // A paused seek must not copy the same pixels across the GPU boundary again.
  // Keep a bounded set of reduced playback textures, keyed by the actual bytes
  // in the frame cache. Full size, raw compare and ungraded source planes bypass it.
  const resident = new Map<Uint8Array, WebGLTexture[]>();
  let dimensions = 0,
    capacity = 0;
  function clearFrames() {
    for (const pair of resident.values())
      for (const tex of pair) g.deleteTexture(tex);
    resident.clear();
    dimensions = 0;
  }
  function prepare(data: Uint8Array, w: number, h: number) {
    if (
      w * h > 960 * 540 ||
      data.length !== w * h * 1.5 ||
      resident.has(data) ||
      g.isContextLost()
    )
      return;
    if (dimensions !== w * 65536 + h) {
      clearFrames();
      dimensions = w * 65536 + h;
      capacity = Math.min(320, Math.floor((192 * 1024 * 1024) / data.length));
    }
    let pair: WebGLTexture[] | undefined;
    if (resident.size >= capacity) {
      const oldest = resident.keys().next().value!;
      pair = resident.get(oldest);
      resident.delete(oldest);
    }
    const target = pair ?? [];
    for (let i = 0; i < 2; i++) {
      g.activeTexture(g.TEXTURE0 + i);
      const width = i ? w / 2 : w,
        height = i ? h / 2 : h;
      if (!pair) {
        const tex = g.createTexture();
        if (!tex) {
          for (const other of target) g.deleteTexture(other);
          return;
        }
        target.push(tex);
        g.bindTexture(g.TEXTURE_2D, tex);
        for (const dim of [g.TEXTURE_WRAP_S, g.TEXTURE_WRAP_T])
          g.texParameteri(g.TEXTURE_2D, dim, g.CLAMP_TO_EDGE);
        for (const mode of [g.TEXTURE_MIN_FILTER, g.TEXTURE_MAG_FILTER])
          g.texParameteri(g.TEXTURE_2D, mode, g.NEAREST);
        g.texStorage2D(g.TEXTURE_2D, 1, i ? g.RG8 : g.R8, width, height);
      } else g.bindTexture(g.TEXTURE_2D, pair[i]);
      g.texSubImage2D(
        g.TEXTURE_2D,
        0,
        0,
        0,
        width,
        height,
        i ? g.RG : g.RED,
        g.UNSIGNED_BYTE,
        data,
        i ? w * h : 0,
      );
    }
    resident.set(data, target);
  }
  let lastGlyph: Uint8Array | undefined;
  return {
    prepare,
    clearFrames,
    draw(
      data: Uint8Array,
      raw: Uint8Array | undefined,
      fraction: number,
      source?: ScrubFrame,
    ) {
      const w = source?.w ?? canvas.width,
        h = source?.h ?? canvas.height;
      g.uniform1i(sourcePlane, source ? 1 : 0);
      if (source) {
        const c = source.clip,
          t = source.title;
        g.uniform4f(
          primary,
          c.exposure ?? 0,
          c.contrast ?? 1,
          c.saturation ?? 1,
          c.temperature ?? 0,
        );
        if (t) {
          if (lastGlyph !== t.bytes) {
            g.activeTexture(g.TEXTURE4);
            g.texImage2D(
              g.TEXTURE_2D,
              0,
              g.RGBA,
              t.w,
              t.h,
              0,
              g.RGBA,
              g.UNSIGNED_BYTE,
              t.bytes,
            );
            lastGlyph = t.bytes;
          }
          const fit = Math.min(canvas.width / t.w, canvas.height / t.h);
          g.uniform4f(
            glyphRect,
            t.x,
            t.y,
            (t.w * fit) / canvas.width,
            (t.h * fit) / canvas.height,
          );
        } else g.uniform4f(glyphRect, 0, 0, 0, 0);
      }
      function upload(v: Uint8Array, i: number) {
        if (v.length !== w * h * 1.5)
          throw Error("Invalid NV12 preview length");
        put(i, w, h, v.subarray(0, w * h));
        put(i + 1, w / 2, h / 2, v.subarray(w * h));
      }
      const pair = source ? undefined : resident.get(data);
      if (pair) {
        g.activeTexture(g.TEXTURE0);
        g.bindTexture(g.TEXTURE_2D, pair[0]);
        g.activeTexture(g.TEXTURE1);
        g.bindTexture(g.TEXTURE_2D, pair[1]);
      } else upload(data, 0);
      if (raw) upload(raw, 2);
      g.uniformMatrix3fv(
        matrix,
        false,
        (source ? source.matrix === 2 : h >= 720)
          ? [1.164, 1.164, 1.164, 0, -0.213, 2.112, 1.793, -0.533, 0]
          : [1.164, 1.164, 1.164, 0, -0.392, 2.017, 1.596, -0.813, 0],
      );
      g.uniform1f(wipe, raw ? fraction : 0);
      g.uniform1i(rgba, 0);
      draw();
    },
    legacy(source: HTMLCanvasElement) {
      lastGlyph = undefined;
      g.activeTexture(g.TEXTURE4);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, source);
      g.uniform1i(rgba, 1);
      draw();
    },
    close() {
      clearFrames();
      textures.forEach((tex) => g.deleteTexture(tex));
      g.deleteProgram(program);
    },
  };
}
