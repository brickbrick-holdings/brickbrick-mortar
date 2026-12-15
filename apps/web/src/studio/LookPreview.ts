import { ipc, error } from "./session";
type Grid = { size: number; values: number[][]; min: number[]; max: number[] };
export function lookPreview(refresh: () => void) {
  const canvas = document.createElement("canvas"),
    gl = canvas.getContext("webgl2", {
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
  const grids = new Map<string, Grid | null>();
  let current = "",
    program: WebGLProgram | undefined,
    source: WebGLTexture | null = null,
    volume: WebGLTexture | null = null;
  function setup(g: WebGL2RenderingContext) {
    const shader = (type: number, code: string) => {
      const s = g.createShader(type)!;
      g.shaderSource(s, code);
      g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS))
        throw Error("Could not initialize color preview");
      return s;
    };
    const p = g.createProgram()!;
    g.attachShader(
      p,
      shader(
        g.VERTEX_SHADER,
        `#version 300 es
   out vec2 uv; void main(){vec2 xy=vec2((gl_VertexID<<1)&2,gl_VertexID&2);uv=vec2(xy.x,1.-xy.y);gl_Position=vec4(xy*2.-1.,0,1);}`,
      ),
    );
    g.attachShader(
      p,
      shader(
        g.FRAGMENT_SHADER,
        `#version 300 es
   precision highp float;precision highp sampler3D;
   in vec2 uv;out vec4 pixel;uniform sampler2D src;uniform sampler3D cube;uniform float size;uniform float amount;uniform vec3 low;uniform vec3 high;
   void main(){vec4 c=texture(src,uv);vec3 pos=(clamp((c.rgb-low)/(high-low),0.,1.)*(size-1.)+.5)/size;
   pixel=vec4(mix(c.rgb,texture(cube,pos).rgb,amount),c.a);}`,
      ),
    );
    g.linkProgram(p);
    if (!g.getProgramParameter(p, g.LINK_STATUS))
      throw Error("Could not link color preview");
    g.useProgram(p);
    program = p;
    source = g.createTexture();
    volume = g.createTexture();
    for (const [i, target, texture] of [
      [0, g.TEXTURE_2D, source],
      [1, g.TEXTURE_3D, volume],
    ] as const) {
      g.activeTexture(g.TEXTURE0 + i);
      g.bindTexture(target, texture);
      g.texParameteri(target, g.TEXTURE_MIN_FILTER, g.LINEAR);
      g.texParameteri(target, g.TEXTURE_MAG_FILTER, g.LINEAR);
      for (const axis of [
        g.TEXTURE_WRAP_S,
        g.TEXTURE_WRAP_T,
        ...(i ? [g.TEXTURE_WRAP_R] : []),
      ])
        g.texParameteri(target, axis, g.CLAMP_TO_EDGE);
    }
    g.uniform1i(g.getUniformLocation(p, "src"), 0);
    g.uniform1i(g.getUniformLocation(p, "cube"), 1);
  }
  return {
    draw(image: HTMLCanvasElement, id: string, amount: number) {
      if (!grids.has(id)) {
        grids.set(id, null);
        void ipc<Grid>("look_grid", { id })
          .then((data) => {
            grids.set(id, data);
            refresh();
          })
          .catch(error);
      }
      const grid = grids.get(id);
      if (!grid || !amount) return image;
      if (!gl) {
        throw Error("WebGL 2 is required for live LUT preview");
      }
      if (!program) setup(gl);
      const p = program!;
      if (canvas.width !== image.width || canvas.height !== image.height) {
        canvas.width = image.width;
        canvas.height = image.height;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      if (current !== id) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_3D, volume);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage3D(
          gl.TEXTURE_3D,
          0,
          gl.RGB8,
          grid.size,
          grid.size,
          grid.size,
          0,
          gl.RGB,
          gl.UNSIGNED_BYTE,
          Uint8Array.from(grid.values.flat(), (v) =>
            Math.round(255 * Math.max(0, Math.min(1, v))),
          ),
        );
        gl.uniform3fv(gl.getUniformLocation(p, "low"), grid.min);
        gl.uniform3fv(gl.getUniformLocation(p, "high"), grid.max);
        gl.uniform1f(gl.getUniformLocation(p, "size"), grid.size);
        current = id;
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, source);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        image,
      );
      gl.uniform1f(gl.getUniformLocation(p, "amount"), amount);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return canvas;
    },
    close() {
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
