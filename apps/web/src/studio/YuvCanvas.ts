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
uniform bool rgba;
out vec4 pixel;
void main(){
 if(rgba){pixel=texture(legacy,uv);return;}
 bool left=uv.x<wipe;
 float y=left?texture(rawY,uv).r:texture(yPlane,uv).r;
 vec2 chroma=left?texture(rawUV,uv).rg:texture(uvPlane,uv).rg;
 pixel=vec4(matrix*(vec3(y,chroma)-vec3(16.,128.,128.)/255.),1.);
}`,
  );
  g.linkProgram(program);
  if (!g.getProgramParameter(program, g.LINK_STATUS))
    throw Error(g.getProgramInfoLog(program) || "Monitor link failed");
  g.useProgram(program);
  const loc = (key: string) => g.getUniformLocation(program, key);
  const matrix = loc("matrix"),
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
  return {
    draw(data: Uint8Array, raw: Uint8Array | undefined, fraction: number) {
      const { width: w, height: h } = canvas;
      function upload(v: Uint8Array, i: number) {
        if (v.length !== w * h * 1.5)
          throw Error("Invalid NV12 preview length");
        put(i, w, h, v.subarray(0, w * h));
        put(i + 1, w / 2, h / 2, v.subarray(w * h));
      }
      upload(data, 0);
      if (raw) upload(raw, 2);
      g.uniformMatrix3fv(
        matrix,
        false,
        h >= 720
          ? [1.164, 1.164, 1.164, 0, -0.213, 2.112, 1.793, -0.533, 0]
          : [1.164, 1.164, 1.164, 0, -0.392, 2.017, 1.596, -0.813, 0],
      );
      g.uniform1f(wipe, raw ? fraction : 0);
      g.uniform1i(rgba, 0);
      draw();
    },
    legacy(source: HTMLCanvasElement) {
      g.activeTexture(g.TEXTURE4);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, source);
      g.uniform1i(rgba, 1);
      draw();
    },
    close() {
      textures.forEach((tex) => g.deleteTexture(tex));
      g.deleteProgram(program);
    },
  };
}
