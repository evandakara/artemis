// Landing-only atmosphere on one fixed, viewport-sized WebGL canvas (1 GL_POINTS draw call):
//  - Embers rise from the footer and thin out upward until "02 Inside Artemis"
//    (from [data-embers-from] to the bottom of the page).
//  - A faint yellow smoke trail follows the cursor, in the hero only.
// Automatically pauses rAF when off the ember section and no puffs remain.
import { useEffect, useRef } from 'react';

interface Ember {
  x: number;
  y: number; // document coordinates
  vy: number;
  r: number;
  sway: number;
  phase: number;
  age: number;
  life: number;
  hue: number;
}

interface Puff {
  x: number;
  y: number; // document coordinates
  vx: number;
  vy: number;
  r0: number;
  r1: number;
  age: number;
  life: number;
  tone: number;
}

const MAX_PUFFS = 180;
const MAX_EMBERS = 320;
const PUFF_SPACING = 12;
const FLOATS_PER_VERTEX = 7; // x, y, size, r, g, b, a

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const h = hDeg / 60;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 1) [r, g, b] = [c, x, 0];
  else if (h < 2) [r, g, b] = [x, c, 0];
  else if (h < 3) [r, g, b] = [0, c, x];
  else if (h < 4) [r, g, b] = [0, x, c];
  else if (h < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [r + m, g + m, b + m];
}

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function LandingAtmosphere() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, premultipliedAlpha: true });
    if (!gl) return;

    const vs = compile(
      gl,
      gl.VERTEX_SHADER,
      `
      attribute vec2 a_pos;
      attribute float a_size;
      attribute vec4 a_color;
      uniform vec2 u_viewport;
      uniform float u_dpr;
      varying vec4 v_color;
      void main() {
        vec2 clip = (a_pos / u_viewport) * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
        gl_PointSize = a_size * u_dpr;
        v_color = a_color;
      }`,
    );
    const fs = compile(
      gl,
      gl.FRAGMENT_SHADER,
      `
      precision mediump float;
      varying vec4 v_color;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        if (d >= 1.0) discard;
        float g = pow(1.0 - d, 2.2) * v_color.a;
        gl_FragColor = vec4(v_color.rgb, g);
      }`,
    );
    if (!vs || !fs) return;

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    gl.useProgram(program);
    const aPos = gl.getAttribLocation(program, 'a_pos');
    const aSize = gl.getAttribLocation(program, 'a_size');
    const aColor = gl.getAttribLocation(program, 'a_color');
    const uViewport = gl.getUniformLocation(program, 'u_viewport');
    const uDpr = gl.getUniformLocation(program, 'u_dpr');

    const verts = new Float32Array((MAX_PUFFS + MAX_EMBERS) * FLOATS_PER_VERTEX);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts.byteLength, gl.DYNAMIC_DRAW);

    const stride = FLOATS_PER_VERTEX * 4;
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(aSize);
    gl.vertexAttribPointer(aSize, 1, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(aColor);
    gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, stride, 12);

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);

    const finePointer = window.matchMedia('(pointer: fine)').matches;
    let vw = 0;
    let vh = 0;
    let dpr = 1;
    let top = 0;
    let bottom = 0;
    let heroTop = 0;
    let heroBottom = 0;
    let embers: Ember[] = [];
    const puffs: Puff[] = [];
    let last = performance.now();
    let raf = 0;
    let running = false;
    let cleared = true;
    let lastPt: { x: number; y: number } | null = null;

    const measure = () => {
      const sy = window.scrollY;
      const from = document.querySelector('[data-embers-from]');
      top = from ? from.getBoundingClientRect().top + sy : 0;
      bottom = document.documentElement.scrollHeight;
      const hero = document.querySelector('[data-hero]');
      if (hero) {
        const r = hero.getBoundingClientRect();
        heroTop = r.top + sy;
        heroBottom = r.bottom + sy;
      } else {
        heroTop = 0;
        heroBottom = 0;
      }
    };

    const spawn = (ember?: Ember, fresh = false): Ember => {
      const h = Math.max(1, bottom - top);
      const e = ember ?? ({} as Ember);
      e.x = Math.random() * vw;
      e.y = top + h * (1 - Math.pow(Math.random(), 1.7));
      e.vy = 16 + Math.random() * 36;
      e.r = 0.6 + Math.random() * 1.7;
      e.sway = 6 + Math.random() * 20;
      e.phase = Math.random() * Math.PI * 2;
      e.life = 6 + Math.random() * 10;
      e.age = fresh ? Math.random() * e.life : 0;
      e.hue = 20 + Math.random() * 20;
      return e;
    };

    const hasWork = () => {
      if (puffs.length > 0) return true;
      const sy = window.scrollY;
      return sy + vh > top && sy < bottom;
    };

    const ensureRunning = () => {
      if (running || document.visibilityState !== 'visible') return;
      if (!hasWork()) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };

    const stopLoop = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    const resize = () => {
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      vw = window.innerWidth;
      vh = window.innerHeight;
      canvas.width = Math.round(vw * dpr);
      canvas.height = Math.round(vh * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uViewport, vw, vh);
      gl.uniform1f(uDpr, dpr);
      measure();
      const target = Math.round(((bottom - top) * vw) / 22000);
      embers = Array.from({ length: Math.max(60, Math.min(MAX_EMBERS, target)) }, () => spawn(undefined, true));
      ensureRunning();
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerType !== 'mouse' && ev.pointerType !== 'pen') return;
      const docY = ev.clientY + window.scrollY;
      if (docY < heroTop || docY > heroBottom) {
        lastPt = null;
        return;
      }
      const p = { x: ev.clientX, y: docY };
      const from = lastPt ?? p;
      const dist = Math.hypot(p.x - from.x, p.y - from.y);
      const steps = Math.min(16, Math.max(1, Math.floor(dist / PUFF_SPACING)));
      for (let i = 1; i <= steps; i++) {
        if (puffs.length >= MAX_PUFFS) puffs.shift();
        const t = i / steps;
        puffs.push({
          x: from.x + (p.x - from.x) * t + (Math.random() - 0.5) * 6,
          y: from.y + (p.y - from.y) * t + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 14,
          vy: -10 - Math.random() * 16,
          r0: 8 + Math.random() * 6,
          r1: 30 + Math.random() * 22,
          age: 0,
          life: 1.3 + Math.random() * 1.1,
          tone: Math.random(),
        });
      }
      lastPt = p;
      ensureRunning();
    };
    const onLeave = () => {
      lastPt = null;
    };

    const frame = (now: number) => {
      if (!running) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const sy = window.scrollY;
      let count = 0;

      for (let i = puffs.length - 1; i >= 0; i--) {
        const p = puffs[i];
        p.age += dt;
        if (p.age >= p.life) {
          puffs.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= 0.985;
        const t = p.age / p.life;
        const r = p.r0 + (p.r1 - p.r0) * (1 - Math.pow(1 - t, 2));
        const a = Math.sin(Math.PI * Math.min(1, t * 1.6 + 0.08)) * (1 - t) * 0.06;
        const y = p.y - sy;
        if (y < -r || y > vh + r || a <= 0.002) continue;
        const off = count * FLOATS_PER_VERTEX;
        verts[off] = p.x;
        verts[off + 1] = y;
        verts[off + 2] = r * 2;
        verts[off + 3] = 1.0;
        verts[off + 4] = p.tone > 0.5 ? 226 / 255 : 200 / 255;
        verts[off + 5] = p.tone > 0.5 ? 140 / 255 : 96 / 255;
        verts[off + 6] = a;
        count++;
      }

      if (sy + vh > top && sy < bottom) {
        const span = Math.max(1, bottom - top);
        for (const e of embers) {
          e.age += dt;
          e.y -= e.vy * dt;
          e.phase += dt * 0.9;
          if (e.age >= e.life || e.y < top) {
            spawn(e);
            continue;
          }
          const y = e.y - sy;
          if (y < -10 || y > vh + 10) continue;
          const x = e.x + Math.sin(e.phase) * e.sway;
          const lifeT = e.age / e.life;
          const depth = Math.min(1, ((e.y - top) / span) * 5);
          const a = Math.sin(Math.PI * lifeT) * depth * (0.6 + 0.4 * Math.sin(e.phase * 5));
          if (a <= 0.01) continue;
          const [er, eg, eb] = hslToRgb(e.hue, 0.95, 0.62);
          const off = count * FLOATS_PER_VERTEX;
          verts[off] = x;
          verts[off + 1] = y;
          verts[off + 2] = e.r * 8;
          verts[off + 3] = er;
          verts[off + 4] = eg;
          verts[off + 5] = eb;
          verts[off + 6] = a;
          count++;
          if (count >= MAX_PUFFS + MAX_EMBERS) break;
        }
      }

      if (count > 0) {
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts.subarray(0, count * FLOATS_PER_VERTEX));
        gl.drawArrays(gl.POINTS, 0, count);
        cleared = false;
      } else if (!cleared) {
        gl.clear(gl.COLOR_BUFFER_BIT);
        cleared = true;
      }

      if (hasWork() && document.visibilityState === 'visible') {
        raf = requestAnimationFrame(frame);
      } else {
        running = false;
      }
    };

    const onScroll = () => ensureRunning();
    const onVis = () => {
      if (document.visibilityState === 'visible') ensureRunning();
      else stopLoop();
    };

    resize();
    ensureRunning();
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(() => {
      measure();
      ensureRunning();
    });
    ro.observe(document.body);
    document.addEventListener('visibilitychange', onVis);
    if (finePointer) {
      window.addEventListener('pointermove', onMove, { passive: true });
      document.documentElement.addEventListener('pointerleave', onLeave);
    }

    return () => {
      stopLoop();
      window.removeEventListener('resize', resize);
      window.removeEventListener('scroll', onScroll);
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      gl.deleteBuffer(vbo);
      gl.deleteProgram(program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden className="pointer-events-none fixed inset-0 z-[15] h-full w-full" />;
}
