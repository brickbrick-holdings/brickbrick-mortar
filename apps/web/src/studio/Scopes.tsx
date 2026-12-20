import { useEffect, useRef, useState } from "react";
import { useProject } from "./session";
const modes = ["Waveform", "RGB parade", "Histogram", "Vectorscope"];
const vertex = `#version 300 es
precision highp float;
uniform sampler2D frame;
uniform int mode;
out vec3 tint;
void main(){
 int j=gl_VertexID/3;int c=gl_VertexID%3;
 vec2 uv=(vec2(j%384,j/384)+0.5)/vec2(384.,216.);
 vec3 a=texture(frame,uv).rgb;
 float y=dot(a,vec3(.2126,.7152,.0722));
 vec2 pt=vec2(uv.x,y);
 tint=vec3(.49,.89,.78)*.065;
 if(mode==1||mode==2){
   pt=mode==1?vec2((uv.x+float(c))/3.,a[c]):vec2((round(a[c]*255.)+.5)/256.,.5);
   tint=vec3(.07);tint[c]=1.;tint*=mode==1?.12:.026;
 }else if(mode==3){pt=vec2((a.b-y)*.54,(a.r-y)*.635)+.5;tint=(a+.2)*.07;}
 if(mode==2){tint=vec3(0.);tint[c]=1.;gl_PointSize=1.;gl_Position=vec4(pt*2.-1.,0.,1.);return;}
 gl_PointSize=1.5;
 gl_Position=vec4(pt*1.94-.97,0.,1.);
}`;
const fragment = `#version 300 es
precision mediump float;
in vec3 tint;
out vec4 result;
void main(){ result=vec4(tint,1.);}`;
export function Scopes() {
  const pq = useProject((p) => p.project.colorSpace === "pq");
  const [mode, M] = useState(0),
    ref = useRef<HTMLCanvasElement>(null),
    [err, E] = useState("");
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      E("Scopes require WebGL 2");
      return;
    }
    const program = gl.createProgram()!;
    for (const [kind, src] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(kind)!;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      E("Scope shader unavailable");
      gl.deleteProgram(program);
      return;
    }
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "mode"), mode);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const bins = gl.createTexture(),
      fb = gl.createFramebuffer(),
      bars = gl.createProgram()!;
    if (mode === 2) {
      gl.getExtension("EXT_color_buffer_float");
      gl.bindTexture(gl.TEXTURE_2D, bins);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 256, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        bins,
        0,
      );
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        E("Histogram needs floating point color buffers");
      const barsVertex =
        "#version 300 es\nvoid main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}";
      const barsFragment =
        "#version 300 es\nprecision highp float;uniform sampler2D bins;out vec4 result;void main(){vec3 counts=texture(bins,vec2(gl_FragCoord.x/840.,.5)).rgb;vec3 peak=log2(counts+1.)/11.;result=vec4(.055+.72*step(vec3(gl_FragCoord.y/224.),peak),1.);}";
      for (const [kind, source] of [
        [gl.VERTEX_SHADER, barsVertex],
        [gl.FRAGMENT_SHADER, barsFragment],
      ] as const) {
        const shader = gl.createShader(kind)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(bars, shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(bars);
      if (!gl.getProgramParameter(bars, gl.LINK_STATUS))
        E("Histogram unavailable");
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    let then = -Infinity;
    const draw = () => {
      const src = document.querySelector<HTMLCanvasElement>(
        'canvas[aria-label="Program preview"]',
      );
      if (!src || performance.now() - then < 40) return;
      then = performance.now();
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0.055, 0.066, 0.075, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (mode === 2) {
        gl.useProgram(program);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.viewport(0, 0, 256, 1);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.enable(gl.BLEND);
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.drawArrays(gl.POINTS, 0, 384 * 216 * 3);
      if (mode === 2) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.disable(gl.BLEND);
        gl.useProgram(bars);
        gl.bindTexture(gl.TEXTURE_2D, bins);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    };
    const schedule = () => {
      draw();
      clearTimeout(timer);
      timer = setTimeout(draw, 65);
    };
    let timer: ReturnType<typeof setTimeout>;
    draw();
    window.addEventListener("mortar-frame", schedule);
    return () => {
      window.removeEventListener("mortar-frame", schedule);
      clearTimeout(timer);
      gl.deleteTexture(bins);
      gl.deleteFramebuffer(fb);
      gl.deleteProgram(bars);
      gl.deleteTexture(tex);
      gl.deleteProgram(program);
    };
  }, [mode]);
  return (
    <section className="scopes9">
      <nav>
        {modes.map((m, i) => (
          <button
            key={m}
            aria-pressed={i === mode}
            onClick={() => {
              E("");
              M(i);
            }}
          >
            {m}
          </button>
        ))}
      </nav>
      {err && <span>{err}</span>}
      <div className="graticule9">
        <canvas
          ref={ref}
          width={840}
          height={224}
          aria-label={modes[mode] + " scope"}
        />
        <svg viewBox="0 0 800 200" preserveAspectRatio="none">
          {pq &&
            mode === 0 &&
            [1, 10, 50, 100, 203].map((n) => {
              const v = n / 203,
                y =
                  200 *
                  (1 -
                    (v <= 0.0031308
                      ? 12.92 * v
                      : 1.055 * v ** (1 / 2.4) - 0.055));
              return (
                <g key={n}>
                  <path d={"M0 " + y + "h800"} />
                  <text
                    x="5"
                    y={Math.max(14, y - 3)}
                    fill="currentColor"
                    fontSize="16"
                  >
                    {n} nits
                  </text>
                </g>
              );
            })}
          {(!pq || mode !== 0) &&
            [4, 50, 100, 150, 196].map((y) => (
              <path key={y} d={"M0 " + y + "h800"} />
            ))}
        </svg>
      </div>
    </section>
  );
}
