import { useEffect, useRef } from "react";

/**
 * 顶部动态背景：浅色是草地上的叶影；深色是雨，指针移到顶部时才下，平时静止并蒙一层雾。
 * 叶影的视觉灵感来自 koshish.dev/ranch/leaf-shadow，代码与素材均为自行实现。
 */

/** 草地限制在约 30 帧；略小于两帧间隔，避免抖动时掉到 20 帧 */
const FRAME_MS = 1000 / 30 - 4;

interface Scene {
  resize: (width: number, height: number, ratio: number) => void;
  /** 参数为秒 */
  draw: (time: number) => void;
}

/* ---------- 浅色：草地叶影 ---------- */

const MAX_BLADES = 90_000;
const FLOATS_PER_BLADE = 5;
/** 依次为：阴影、半影、受光 */
const GRASS = {
  shade: [0.38, 0.57, 0.36],
  middle: [0.66, 0.8, 0.54],
  lit: [0.93, 0.97, 0.81],
} as const;

const GRASS_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 corner;  // x：沿草叶 0 到 1，y：左右两侧
layout(location = 1) in vec2 root;    // 生长位置，0 到 1
layout(location = 2) in vec3 rnd;
uniform sampler2D shadow;
uniform vec2 size;
uniform float time;
uniform vec3 shade, middle, lit;
out vec3 color;

void main() {
  vec2 p = root * size;
  // 两股不同快慢的风叠加，自左向右吹过
  float gust = sin(p.x * 0.006 - time * 0.9 + p.y * 0.01) * 0.6 + sin(p.x * 0.017 - time * 1.7 + rnd.x * 1.5) * 0.4;

  // 叶影本身也在缓慢摇动，两层错开，边缘才会柔和变化
  vec2 sway = vec2(sin(time * 0.45 + root.y * 2.0), cos(time * 0.37 + root.x * 5.0)) * vec2(0.010, 0.030);
  float light = mix(texture(shadow, root + sway).r, texture(shadow, root * 0.96 + 0.02 - sway * 0.7).r, 0.45);
  light = clamp(light + (rnd.x - 0.5) * 0.18 + gust * 0.04, 0.0, 1.0);
  color = light < 0.5 ? mix(shade, middle, light * 2.0) : mix(middle, lit, light * 2.0 - 1.0);
  color *= 0.97 + rnd.z * 0.06;

  float along = corner.x;
  float len = mix(6.0, 14.0, rnd.y);
  float angle = (rnd.z - 0.5) * 1.1;
  vec2 up = vec2(sin(angle), -cos(angle));
  vec2 pos = p + up * along * len;
  pos.x += (gust * 3.0 + 1.5) * along * along;
  pos += vec2(-up.y, up.x) * corner.y * mix(0.6, 1.0, rnd.x) * (1.0 - along * 0.85);
  gl_Position = vec4(pos.x / size.x * 2.0 - 1.0, 1.0 - pos.y / size.y * 2.0, 0.0, 1.0);
}`;

const GRASS_FRAGMENT = `#version 300 es
precision mediump float;
in vec3 color;
out vec4 result;
void main() { result = vec4(color, 1.0); }`;

/** 固定种子，保证每次打开的叶影一致。 */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 画几根从右上方垂下的枝条，白底黑叶，边缘虚化。 */
function drawShadow(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 192;
  const ctx = canvas.getContext("2d")!;
  const random = seeded(11);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // 只保留投影：图形画在画布外，投影偏移回来
  const away = 4000;
  ctx.shadowOffsetX = away;
  ctx.fillStyle = "#000";

  const leaf = (x: number, y: number, length: number, angle: number) => {
    ctx.save();
    ctx.translate(x - away, y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(length * 0.4, -length * 0.42, length, 0);
    ctx.quadraticCurveTo(length * 0.4, length * 0.42, 0, 0);
    ctx.fill();
    ctx.restore();
  };

  // 可见的主要是顶部约 90 像素，所以枝叶集中在上半部；右侧浓荫，向左渐疏，留出光斑
  for (let branch = 0; branch < 13; branch++) {
    const near = branch / 12;
    let x = 380 + near * 680 + random() * 40;
    let y = -40 + random() * 30;
    let angle = Math.PI * (0.7 + random() * 0.24);
    ctx.shadowBlur = 3 + random() * 6;
    ctx.shadowColor = `rgb(0 0 0 / ${0.5 + near * 0.35})`;
    const count = 4 + Math.round(near * 3);
    for (let i = 0; i < count; i++) {
      x += Math.cos(angle) * 34;
      y += Math.sin(angle) * 30;
      angle += (random() - 0.5) * 0.3;
      const length = 52 + random() * 34;
      leaf(x, y, length, angle - 0.7 - random() * 0.4);
      leaf(x, y, length, angle + 0.7 + random() * 0.4);
    }
  }
  return canvas;
}

function grass(gl: WebGL2RenderingContext): Scene | null {
  const program = compile(gl, GRASS_VERTEX, GRASS_FRAGMENT);
  if (!program) return null;
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 0, 1, 0.5, -1, 0.5, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const random = seeded(7);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    Float32Array.from({ length: MAX_BLADES * FLOATS_PER_BLADE }, (_, i) =>
      // 纵向多留一点，底边和顶边才不会露出空白
      i % FLOATS_PER_BLADE === 1 ? random() * 1.15 : random(),
    ),
    gl.STATIC_DRAW,
  );
  const stride = FLOATS_PER_BLADE * 4;
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 0);
  gl.vertexAttribDivisor(1, 1);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 8);
  gl.vertexAttribDivisor(2, 1);

  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawShadow());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  gl.useProgram(program);
  for (const [name, rgb] of Object.entries(GRASS)) gl.uniform3fv(gl.getUniformLocation(program, name), rgb);
  const sizeAt = gl.getUniformLocation(program, "size");
  const timeAt = gl.getUniformLocation(program, "time");
  let count = 0;

  return {
    resize(width, height) {
      gl.useProgram(program);
      gl.uniform2f(sizeAt, width, height);
      count = Math.min(MAX_BLADES, Math.round((width * height) / 5));
    },
    draw(time) {
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.uniform1f(timeAt, time);
      gl.clearColor(GRASS.middle[0], GRASS.middle[1], GRASS.middle[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 6, count);
    },
  };
}

/* ---------- 深色：下雨 ---------- */

/** 时间每 10 分钟回绕一次，避免长时间开着时浮点精度下降、雨丝抖动。 */
const RAIN_LOOP = 600;

/** 一个盖满画布的三角形 */
const RAIN_VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const RAIN_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 size;
uniform float ratio, time;
out vec4 result;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

// 一层雨：横向分列，每列里的雨丝以各自的速度下落，头亮尾淡
float rain(vec2 p, float column, float speed, float len, float thick, float seed) {
  p.x += p.y * 0.14;
  float col = floor(p.x / column);
  float own = hash(vec2(col, seed));
  float y = p.y - time * speed * (0.85 + own * 0.3) + own * 900.0;
  float cell = len * 3.2;
  float drop = hash(vec2(col + seed * 13.0, floor(y / cell)));
  float along = fract(y / cell) * cell / (len * (0.6 + drop * 0.4));
  float across = abs(fract(p.x / column) - 0.2 - drop * 0.6) * column;
  float body = smoothstep(0.0, 1.0, along) * step(along, 1.0);
  return body * (1.0 - smoothstep(thick * 0.4, thick, across)) * step(0.35, drop) * (0.5 + drop * 0.5);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y * ratio - gl_FragCoord.y) / ratio;
  vec2 uv = p / size;
  float turn = time * 6.2831853 / ${RAIN_LOOP}.0;

  // 雨雾：左上透一点天光，向右压暗，几团雾缓慢飘动（频率取整数圈，回绕时无缝）
  vec3 color = mix(vec3(0.165, 0.290, 0.384), vec3(0.047, 0.098, 0.145), smoothstep(0.0, 0.95, uv.x * 0.8 + uv.y * 0.3));
  float mist = sin(uv.x * 5.0 + turn * 21.0) * sin(uv.x * 2.3 - turn * 13.0 + uv.y * 3.0);
  color += vec3(0.055, 0.085, 0.105) * mist * (1.0 - uv.y * 0.5);

  // 由远及近三层
  float drops = rain(p, 5.0, 260.0, 16.0, 0.8, 1.0) * 0.20
              + rain(p, 11.0, 420.0, 30.0, 1.0, 2.0) * 0.34
              + rain(p, 27.0, 640.0, 54.0, 1.4, 3.0) * 0.50;
  color += vec3(0.64, 0.78, 0.87) * drops;
  result = vec4(color, 1.0);
}`;

function rain(gl: WebGL2RenderingContext): Scene | null {
  const program = compile(gl, RAIN_VERTEX, RAIN_FRAGMENT);
  if (!program) return null;
  const vao = gl.createVertexArray();
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const [sizeAt, ratioAt, timeAt] = [uniform("size"), uniform("ratio"), uniform("time")];
  return {
    resize(width, height, ratio) {
      gl.useProgram(program);
      gl.uniform2f(sizeAt, width, height);
      gl.uniform1f(ratioAt, ratio);
    },
    draw(time) {
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.uniform1f(timeAt, time % RAIN_LOOP);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

/* ---------- 公共部分 ---------- */

function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram | null {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) console.error("顶部背景", gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) ? program : null;
}

/** 返回清理函数；不支持 WebGL2 时什么都不画，露出 CSS 渐变底色。 */
function start(canvas: HTMLCanvasElement): (() => void) | undefined {
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
  const light = gl && grass(gl);
  const night = gl && rain(gl);
  if (!gl || !light || !night) return;

  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const area = canvas.parentElement!;
  let frame = 0;
  let last = 0;
  let near = false;
  let speed = 0;
  let rainTime = 40;

  const draw = () => {
    if (dark.matches) night.draw(rainTime);
    else light.draw(still.matches ? 0 : performance.now() / 1000);
  };
  const resize = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    const ratio = Math.min(window.devicePixelRatio, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    gl.viewport(0, 0, canvas.width, canvas.height);
    light.resize(width, height, ratio);
    night.resize(width, height, ratio);
    draw();
  };
  const loop = (now: number) => {
    frame = 0;
    if (still.matches) return;
    const elapsed = now - last;
    if (dark.matches) {
      // 雨势渐起渐收，停稳后不再占用任何绘制
      speed += (Number(near) - speed) * Math.min(elapsed / 220, 1);
      if (!near && speed < 0.02) return;
      rainTime += (Math.min(elapsed, 50) / 1000) * speed;
    } else if (elapsed < FRAME_MS) {
      frame = requestAnimationFrame(loop);
      return;
    }
    last = now;
    draw();
    frame = requestAnimationFrame(loop);
  };
  const wake = () => {
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(loop);
  };
  const setNear = (next: boolean) => {
    if (next === near) return;
    near = next;
    canvas.classList.toggle("active", near);
    wake();
  };
  const onMove = (e: PointerEvent) => setNear(e.clientY < canvas.getBoundingClientRect().bottom);
  const onLeave = () => setNear(false);
  const refresh = () => {
    draw();
    wake();
  };

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  dark.addEventListener("change", refresh);
  still.addEventListener("change", refresh);
  area.addEventListener("pointermove", onMove);
  area.addEventListener("pointerleave", onLeave);
  resize();
  wake();

  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    dark.removeEventListener("change", refresh);
    still.removeEventListener("change", refresh);
    area.removeEventListener("pointermove", onMove);
    area.removeEventListener("pointerleave", onLeave);
  };
}

export function Scenery() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => start(ref.current!), []);
  return <canvas ref={ref} className="scenery" aria-hidden="true" />;
}
