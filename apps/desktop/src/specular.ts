const PAD = 24;

const VERTEX_SHADER = `#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform vec2 uCenter;
uniform vec2 uHalf;
uniform float uRadius;
uniform float uPx;
uniform float uSpot;
uniform vec2 uEntry;
uniform vec3 uBaseColor;
uniform float uIntensity;
uniform vec2 uWindow;
uniform float uThickness;
uniform float uGlow;
out vec4 outColor;

float roundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float loopPosition(vec2 p, vec2 b, float r) {
  vec2 inner = b - r;
  float arc = 1.5707963 * r;
  float quarter = inner.x + inner.y + arc;
  vec2 a = abs(p);
  vec2 q = a - inner;
  float s = q.x > 0.0 && q.y > 0.0
    ? inner.y + atan(q.y, q.x) * r
    : (q.x > q.y ? min(a.y, inner.y) : inner.y + arc + inner.x - min(a.x, inner.x));
  if (p.x < 0.0) s = p.y >= 0.0 ? 2.0 * quarter - s : 2.0 * quarter + s;
  else if (p.y < 0.0) s = 4.0 * quarter - s;
  return s / max(4.0 * quarter, 0.0001);
}

float lobe(float position, float center) {
  float gap = abs(fract(position - center + 0.5) - 0.5);
  return 1.0 - smoothstep(uWindow.x, uWindow.x + uWindow.y, gap);
}

vec3 prismaticSpecular(float position, float spot) {
  float delta = fract(position - spot + 0.5) - 0.5;
  vec3 cyan = vec3(0.46, 0.85, 1.0);
  vec3 violet = vec3(0.76, 0.62, 1.0);
  vec3 rose = vec3(1.0, 0.64, 0.80);
  vec3 tint = mix(cyan, violet, smoothstep(-0.15, 0.02, delta));
  tint = mix(tint, rose, smoothstep(0.02, 0.17, delta));
  float core = exp(-pow(delta * 15.0, 2.0));
  return mix(tint, vec3(1.0), 0.24 + core * 0.56);
}

void main() {
  vec2 p = gl_FragCoord.xy - uCenter;
  float d = roundedBox(p, uHalf, uRadius);
  float position = loopPosition(p, uHalf, uRadius);
  float key = lobe(position, uSpot);
  float back = lobe(position, uSpot + 0.5);
  float streak = key + back * 0.45;
  float width = max(uThickness * uPx * mix(1.0, max(key, back), 0.6), 0.35);
  float band = smoothstep(-width - 0.6, -width + 0.6, d) * (1.0 - smoothstep(-0.6, 0.6, d));
  float hair = smoothstep(-uPx - 0.6, -uPx + 0.6, d) * (1.0 - smoothstep(-0.6, 0.6, d));
  float inside = 1.0 - smoothstep(-0.6, 0.6, d);
  vec2 pool = (p - uEntry) / (uHalf.y * vec2(1.6, 1.1));
  float glow = streak * 0.22 * exp(-abs(d + width * 0.5) / (5.2 * uPx))
    + inside * 0.085 * exp(-dot(pool, pool));
  float light = clamp((band * streak + glow * uGlow) * uIntensity, 0.0, 1.0);
  vec3 lineCol = prismaticSpecular(position, uSpot);
  vec4 base = vec4(uBaseColor, 1.0) * hair * 0.56;
  outColor = vec4(lineCol, 1.0) * light + base * (1.0 - light);
}`;

const UNIFORM_NAMES = [
  "uCenter",
  "uHalf",
  "uRadius",
  "uPx",
  "uSpot",
  "uEntry",
  "uBaseColor",
  "uIntensity",
  "uWindow",
  "uThickness",
  "uGlow",
] as const;

type UniformName = (typeof UNIFORM_NAMES)[number];

export interface SpecularOptions {
  readonly radius?: number;
  readonly intensity?: number;
  readonly idleIntensity?: number;
  readonly shineSize?: number;
  readonly shineFade?: number;
  readonly thickness?: number;
  readonly glow?: number;
  readonly proximity?: number;
  readonly baseColor?: readonly [number, number, number];
}

export interface SpecularHandle {
  readonly element: HTMLElement;
  destroy(): void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function wrap(value: number): number {
  return value - Math.floor(value);
}

function loopPosition(x: number, y: number, halfX: number, halfY: number, r: number): number {
  const innerX = halfX - r;
  const innerY = halfY - r;
  const arc = (Math.PI / 2) * r;
  const quarter = innerX + innerY + arc;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const qx = ax - innerX;
  const qy = ay - innerY;
  let s: number;
  if (qx > 0 && qy > 0) s = innerY + Math.atan2(qy, qx) * r;
  else if (qx > qy) s = Math.min(ay, innerY);
  else s = innerY + arc + innerX - Math.min(ax, innerX);
  if (x < 0) s = y >= 0 ? 2 * quarter - s : 2 * quarter + s;
  else if (y < 0) s = 4 * quarter - s;
  return wrap(s / Math.max(4 * quarter, 0.0001));
}

function rimPoint(position: number, halfX: number, halfY: number, r: number): [number, number] {
  const innerX = halfX - r;
  const innerY = halfY - r;
  const arc = (Math.PI / 2) * r;
  const quarter = innerX + innerY + arc;
  let s = wrap(position) * 4 * quarter;
  let signX = 1;
  let signY = 1;
  if (s > 3 * quarter) {
    s = 4 * quarter - s;
    signY = -1;
  } else if (s > 2 * quarter) {
    s -= 2 * quarter;
    signX = -1;
    signY = -1;
  } else if (s > quarter) {
    s = 2 * quarter - s;
    signX = -1;
  }
  let x = innerX - (s - innerY - arc);
  let y = halfY;
  if (s <= innerY) {
    x = halfX;
    y = s;
  } else if (s <= innerY + arc) {
    const angle = (s - innerY) / Math.max(r, 0.0001);
    x = innerX + Math.cos(angle) * r;
    y = innerY + Math.sin(angle) * r;
  }
  return [x * signX, y * signY];
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

function linkProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.bindAttribLocation(program, 0, "aPosition");
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  gl.deleteProgram(program);
  return null;
}

export function attachSpecularRim(
  element: HTMLElement,
  canvas: HTMLCanvasElement,
  options: SpecularOptions = {},
): SpecularHandle | null {
  if (typeof canvas.getContext !== "function") return null;

  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
    });
  } catch {
    gl = null;
  }
  if (!gl) return null;

  const program = linkProgram(gl);
  if (!program) return null;

  const uniforms = {} as Record<UniformName, WebGLUniformLocation | null>;
  for (const name of UNIFORM_NAMES) {
    uniforms[name] = gl.getUniformLocation(program, name);
  }

  const buffer = gl.createBuffer();
  const vao = gl.createVertexArray();
  if (!buffer || !vao) {
    gl.deleteProgram(program);
    return null;
  }

  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  const cfg = {
    radius: Math.max(0, options.radius ?? 10),
    intensity: Math.max(0, options.intensity ?? 1.0),
    idleIntensity: clamp(options.idleIntensity ?? 0.3, 0, 1),
    shineSize: Math.max(0, options.shineSize ?? 11),
    shineFade: Math.max(0, options.shineFade ?? 36),
    thickness: Math.max(0, options.thickness ?? 1.25),
    glow: Math.max(0, options.glow ?? 1.05),
    proximity: Math.max(1, options.proximity ?? 230),
    baseColor: options.baseColor ?? ([0.34, 0.34, 0.4] as const),
  };

  const view = { width: 1, height: 1, ratio: 1 };
  const pointer = { x: 0, y: 0, known: false };
  const state = { spot: 0, level: cfg.idleIntensity, press: 0, ready: false };
  let raf = 0;
  let last = 0;
  let visible = true;
  let destroyed = false;

  const cornerRadius = (): number => Math.min(cfg.radius, view.width / 2, view.height / 2);

  const restSpot = (): number => {
    const r = cornerRadius();
    const inset = r * (1 - Math.SQRT1_2);
    return loopPosition(
      inset - view.width / 2,
      view.height / 2 - inset,
      view.width / 2,
      view.height / 2,
      r,
    );
  };

  const aim = (): { spot: number; near: number } | null => {
    if (!pointer.known) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const scale = rect.width / view.width || 1;
    const halfX = view.width / 2;
    const halfY = view.height / 2;
    const x = (pointer.x - rect.left - rect.width / 2) / scale;
    const y = (rect.top + rect.height / 2 - pointer.y) / scale;
    const distance = Math.hypot(
      Math.max(Math.abs(x) - halfX, 0),
      Math.max(Math.abs(y) - halfY, 0),
    );
    const t = clamp(1 - distance / cfg.proximity, 0, 1);
    const near = t * t * (3 - 2 * t);
    const nearest = loopPosition(x, y, halfX, halfY, cornerRadius());
    if (distance > 0) return { spot: nearest, near };
    const depth = clamp(
      Math.min(halfX - Math.abs(x), halfY - Math.abs(y)) / (halfY * 0.8),
      0,
      1,
    );
    const sway = restSpot() - (x / halfX) * 0.06 - (y / halfY) * 0.02;
    const offset = sway - nearest - Math.round(sway - nearest);
    return { spot: wrap(nearest + offset * depth * depth * (3 - 2 * depth)), near };
  };

  const draw = (): void => {
    if (destroyed || !gl) return;
    const { width, height } = view;
    const scaleX = canvas.width / (width + PAD * 2);
    const scaleY = canvas.height / (height + PAD * 2);
    const r = cornerRadius();
    const [rimX, rimY] = rimPoint(state.spot, width / 2, height / 2, r);
    const rimDist = Math.hypot(rimX, rimY);
    const pull = 1 - Math.min(0.35 * (height / 2), rimDist) / Math.max(rimDist, 0.0001);

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);
    gl.uniform2f(uniforms.uCenter, (PAD + width / 2) * scaleX, (PAD + height / 2) * scaleY);
    gl.uniform2f(uniforms.uHalf, (width / 2) * scaleX, (height / 2) * scaleY);
    gl.uniform1f(uniforms.uRadius, r * scaleX);
    gl.uniform1f(uniforms.uPx, view.ratio);
    gl.uniform1f(uniforms.uSpot, state.spot);
    gl.uniform2f(uniforms.uEntry, rimX * pull * scaleX, rimY * pull * scaleY);
    gl.uniform3f(uniforms.uBaseColor, cfg.baseColor[0], cfg.baseColor[1], cfg.baseColor[2]);
    gl.uniform1f(uniforms.uIntensity, cfg.intensity * (state.level + state.press * 0.8));
    gl.uniform2f(
      uniforms.uWindow,
      cfg.shineSize / 360 + state.press * 0.06,
      cfg.shineFade / 360 + 0.0001,
    );
    gl.uniform1f(uniforms.uThickness, cfg.thickness);
    gl.uniform1f(uniforms.uGlow, cfg.glow);
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  };

  const frame = (now: number): void => {
    raf = 0;
    if (destroyed || !visible) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
    last = now;
    const target = aim();
    const steering = Boolean(target && target.near > 0);
    if (!state.ready) {
      state.spot = restSpot();
      state.level = cfg.idleIntensity;
      state.ready = true;
    }
    let diff = (steering && target ? target.spot : restSpot()) - state.spot;
    diff -= Math.round(diff);
    state.spot = wrap(state.spot + diff * (1 - Math.exp(-dt * 8)));
    const level = cfg.idleIntensity + (1 - cfg.idleIntensity) * (target ? target.near : 0);
    state.level += (level - state.level) * (1 - Math.exp(-dt * 7));
    state.press *= Math.exp(-dt * 5);
    draw();
    const settling =
      Math.abs(diff) > 0.0002 || Math.abs(level - state.level) > 0.001 || state.press > 0.002;
    if (settling) {
      raf = window.requestAnimationFrame(frame);
    } else {
      last = 0;
    }
  };

  const wake = (): void => {
    if (!destroyed && !raf && visible) {
      raf = window.requestAnimationFrame(frame);
    }
  };

  const measure = (entry?: ResizeObserverEntry): void => {
    if (destroyed) return;
    const box = entry?.borderBoxSize?.[0];
    view.width = Math.max(
      1,
      box ? box.inlineSize : element.offsetWidth || element.getBoundingClientRect().width,
    );
    view.height = Math.max(
      1,
      box ? box.blockSize : element.offsetHeight || element.getBoundingClientRect().height,
    );
    view.ratio = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.max(1, Math.round((view.width + PAD * 2) * view.ratio));
    canvas.height = Math.max(1, Math.round((view.height + PAD * 2) * view.ratio));
    if (!state.ready) {
      state.spot = restSpot();
      state.level = cfg.idleIntensity;
      state.ready = true;
    }
    draw();
    wake();
  };

  const onPointerMove = (event: PointerEvent): void => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.known = true;
    wake();
  };

  const onPointerDown = (event: PointerEvent): void => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.known = true;
    state.press = 1;
    wake();
  };

  const onPointerEnd = (event: PointerEvent): void => {
    if (event.pointerType === "mouse") return;
    pointer.known = false;
    wake();
  };

  const onPointerLeave = (): void => {
    pointer.known = false;
    wake();
  };

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => measure(entries[entries.length - 1]))
      : null;
  resizeObserver?.observe(element);

  const intersectionObserver =
    typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver((entries) => {
          visible = entries.some((entry) => entry.isIntersecting);
          if (visible) {
            last = 0;
            wake();
          }
        })
      : null;
  intersectionObserver?.observe(element);

  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerup", onPointerEnd, { passive: true });
  window.addEventListener("pointercancel", onPointerEnd, { passive: true });
  document.documentElement?.addEventListener("pointerleave", onPointerLeave);
  element.addEventListener("pointerdown", onPointerDown);

  element.setAttribute("data-specular-gl", "true");
  measure();

  return {
    element,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (raf) window.cancelAnimationFrame(raf);
      raf = 0;
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      document.documentElement?.removeEventListener("pointerleave", onPointerLeave);
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeAttribute("data-specular-gl");
      if (gl) {
        gl.deleteBuffer(buffer);
        gl.deleteVertexArray(vao);
        gl.deleteProgram(program);
        if (!canvas.isConnected) {
          gl.getExtension("WEBGL_lose_context")?.loseContext();
        }
      }
    },
  };
}
