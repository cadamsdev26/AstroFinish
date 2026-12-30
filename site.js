// AstroFinish website: the app's First Light sky, its split line, its slider and its tab bar.
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

// ---- Film grain, the same as in the app: light and dark specks on nothing, made once
(window.requestIdleCallback || (f => setTimeout(f, 200)))(() => {
  const side = 512, c = document.createElement('canvas'), g = c.getContext('2d');
  c.width = c.height = side;
  const d = g.createImageData(side, side);
  let s = 0x9e3779b9;
  const next = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
  for (let k = 0; k < d.data.length; k += 4) {
    const v = (next() + next() + next() - 1.5) * 2, a = Math.min(Math.abs(v) * (v > 0 ? 7 : 17), 255);
    if (v > 0) d.data[k] = d.data[k + 1] = d.data[k + 2] = 255;
    d.data[k + 3] = a;
  }
  g.putImageData(d, 0, 0);
  c.toBlob(b => document.body.style.setProperty('--grain', `url(${URL.createObjectURL(b)}) 0 0 / ${side / 2}px`));
});

// ---- First Light: the formula of the app's FirstLight.metal, drawn once and then left alone
const SKY = `#version 300 es
precision highp float; precision highp int;
uniform vec2 size, star; uniform float px, unit, slope, bend, rise; uniform vec4 words[2];
out vec4 color;
float chance(ivec2 p, uint seed) {
  uint n = uint(p.x) * 1597334677u ^ uint(p.y) * 3812015801u ^ seed * 2798796415u;
  n = (n ^ (n >> 15)) * 2246822519u; n = (n ^ (n >> 13)) * 3266489917u;
  return float((n ^ (n >> 16)) & 0xFFFFFFu) / 16777215.0;
}
float grain(ivec2 p, uint seed) { return (chance(p, seed) + chance(p, seed + 1u) + chance(p, seed + 2u) - 1.5) * 2.0; }
vec3 rgb(int h) { return vec3((h >> 16) & 255, (h >> 8) & 255, h & 255) / 255.0; }
vec3 blues(float t) {
  float at[7] = float[7](0.0, 0.17, 0.36, 0.57, 0.76, 0.88, 1.0);
  int tone[7] = int[7](0x061120, 0x0A1B2D, 0x10304C, 0x1C5A83, 0x5DB0CE, 0xBFE6EF, 0xF6F6F2);
  for (int i = 1; i < 7; i++) if (t <= at[i]) return mix(rgb(tone[i - 1]), rgb(tone[i]), (t - at[i - 1]) / (at[i] - at[i - 1]));
  return rgb(tone[6]);
}
vec3 lin(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
float sat(float v) { return clamp(v, 0.0, 1.0); }
float ray(float a, float b, float len, float wide) {
  float rest = sat(1.0 - abs(a) / len), side = b / (wide * pow(rest, 1.4) + 0.0007);
  return pow(rest, 2.2) * exp(-side * side);
}
vec3 spike(float a, float len) {
  float f = sat(abs(a) / len);
  vec3 c = mix(rgb(0xFFFDF6), rgb(0xE4F2CF), sat(f / 0.25));
  c = mix(c, rgb(0xE8CF9A), sat((f - 0.25) / 0.30));
  return lin(mix(c, rgb(0xB07A66), sat((f - 0.55) / 0.45)));
}
void main() {
  vec2 at = vec2(gl_FragCoord.x, size.y * px - gl_FragCoord.y) / px, from = (at - star) / unit;
  float d = (from.y + slope * from.x + bend * from.x * from.x) / sqrt(1.0 + slope * slope), up = max(-d, 0.0), down = max(d, 0.0);
  ivec2 fine = ivec2(floor(at * 2.0));
  float noise = grain(fine, 1u) * 0.75 + grain(fine >> 1, 9u) * 0.45;
  float beside = from.x / 0.75, near = exp(-beside * beside);
  float reach = 0.52 * clamp(star.y / unit, 0.5, 1.0) * (0.80 + 0.20 * near) * mix(0.35, 1.0, rise);
  float t = 0.98 * exp(-pow(up / reach, 1.05)) * mix(0.30, 1.0, rise);
  t = sat(t + noise * 0.044 * (0.22 + 3.0 * t * sat(1.06 - t)));
  float low = smoothstep(0.50, 1.55, down) * 0.44;
  vec3 ground = blues(sat(low + noise * 0.045 * (0.10 + low * 0.9)));
  ground += (exp(-down / 0.018) * rgb(0xA0482C) * 0.85 + exp(-down / 0.075) * rgb(0x5E2C20) * 0.62) * (1.0 + 0.10 * noise) * rise;
  vec3 light = lin(mix(blues(t), ground, 1.0 / (1.0 + exp(clamp(-(d - 0.002) / 0.0055, -60.0, 60.0)))));
  float cell = 21.0; ivec2 home = ivec2(floor(at / cell));
  if (chance(home, 31u) < 0.30) {
    vec2 middle = (vec2(home) + 0.2 + 0.6 * vec2(chance(home, 32u), chance(home, 33u))) * cell;
    float q = chance(home, 34u), away = distance(at, middle), s = 0.42 + 0.42 * pow(q, 8.0), hue = chance(home, 35u);
    vec3 tint = hue < 0.5 ? vec3(1.0) : hue < 0.82 ? vec3(0.66, 0.86, 1.0) : vec3(1.0, 0.80, 0.64);
    // no stars behind the words, where they would pass for a dot or a stroke
    bool held = false;
    for (int i = 0; i < 2; i++) held = held || (middle.x > words[i].x && middle.y > words[i].y && middle.x < words[i].z && middle.y < words[i].w);
    if (!held) light += tint * (0.16 + 0.80 * pow(q, 6.0)) * exp(-away * away / (2.0 * s * s)) * sat(1.15 - 1.5 * t * step(d, 0.0));
  }
  float shine = smoothstep(0.35, 1.0, rise), r = length(from);
  light += (exp(-pow(r / 0.0150, 4.0)) * 2.2 + exp(-pow(r / 0.026, 1.3)) * 0.75) * vec3(1.0, 0.985, 0.95) * shine;
  light += exp(-r / 0.055) * 0.16 * vec3(1.0, 0.86, 0.74) * shine;
  float tall = 0.45 * mix(0.3, 1.0, shine), wide = 0.30 * mix(0.3, 1.0, shine);
  light += (ray(from.y, from.x, tall, 0.0042) * spike(from.y, tall) * 1.5 + ray(from.x, from.y, wide, 0.0024) * spike(from.x, wide)) * shine;
  vec2 turned = vec2(from.x + from.y, from.x - from.y) * 0.70710678;
  light += (ray(turned.x, turned.y, 0.13, 0.0028) + ray(turned.y, turned.x, 0.13, 0.0028)) * vec3(1.0, 0.95, 0.86) * 0.55 * shine;
  color = vec4(pow(clamp(light, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}`;

function prepare(box, canvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [kind, text] of [[gl.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1, 0, 1); }'], [gl.FRAGMENT_SHADER, SKY]]) {
    const s = gl.createShader(kind); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const place = {};
  return { gl, at: n => place[n] ??= gl.getUniformLocation(program, n) };
}

function firstLight(box) {
  const canvas = box.querySelector('canvas'), still = () => { box.classList.remove('drawn'); box.classList.add('still'); };   // then the picture under the canvas shows
  canvas.addEventListener('webglcontextlost', still);
  let gl, at; const words = [...box.parentElement.querySelectorAll('[data-words]')].slice(0, 2);
  let rise = calm ? 1 : 0;
  const draw = () => {
    const w = box.clientWidth, h = box.clientHeight, px = Math.min(devicePixelRatio || 1, 2);
    if (!w || !h || gl.isContextLost()) return;
    const W = Math.round(w * px), H = Math.round(h * px);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    gl.viewport(0, 0, canvas.width, canvas.height);
    const wide = !matchMedia('(max-width: 860px), (max-height: 500px) and (max-width: 1080px)').matches, set = JSON.parse(box.dataset[wide ? 'wide' : 'narrow']);
    gl.uniform2f(at('size'), canvas.width / px, canvas.height / px); gl.uniform1f(at('px'), px);
    // on a narrow page the star comes up at the shoulder of the phone
    const by = set.by && box.parentElement.querySelector(set.by).getBoundingClientRect(), own = box.getBoundingClientRect();
    gl.uniform2f(at('star'), by ? by.right - own.left + 7 : w * set.x, by ? by.top - own.top + 12 : Math.max(h * set.y, set.below ? words[0].querySelector('.lead').getBoundingClientRect().bottom - own.top + set.below * Math.min(w * set.of, set.most) : 0)); gl.uniform1f(at('unit'), Math.min(w * set.of, set.most));
    gl.uniform1f(at('slope'), set.slope); gl.uniform1f(at('bend'), set.bend); gl.uniform1f(at('rise'), rise);
    gl.uniform4fv(at('words'), [0, 1].flatMap(k => { const t = words[k]?.getBoundingClientRect(); return t ? [t.left - own.left - 16, t.top - own.top - 16, t.right - own.left + 10, t.bottom - own.top + 10] : [0, 0, 0, 0]; }));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    box.classList.add('drawn');
  };
  let begun = false;
  new IntersectionObserver((seen, watch) => {
    if (begun || !seen[0].isIntersecting) return;
    watch.disconnect();
    const ready = prepare(box, canvas);
    if (!ready) return still();
    ({ gl, at } = ready); begun = true;
    if (calm) return draw();
    const start = performance.now(), step = now => {
      const k = clamp((now - start) / 1500, 0, 1);
      rise = 1 - (1 - k) ** 2.4; draw();
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, { threshold: Number(box.dataset.when || 0) }).observe(box);
  let last = 0;
  new ResizeObserver(() => { cancelAnimationFrame(last); if (begun && rise === 1) last = requestAnimationFrame(draw); }).observe(box);
}
document.querySelectorAll('.light').forEach(firstLight);

// ---- The header gets its veil once the page has moved
{
  const top = document.querySelector('.top'), mark = document.createElement('span');
  mark.style.cssText = 'position:absolute;top:24px;width:1px;height:1px';
  document.body.prepend(mark);
  new IntersectionObserver(s => top.classList.toggle('over', !s[0].isIntersecting)).observe(mark);
}

// ---- Dragging: a mouse acts at once, a finger only once it moves sideways or taps, so scrolling past changes nothing
function drag(el, move, start = () => {}, end = () => {}) {
  let from = null, high = 0, on = false;
  const begin = e => { on = true; el.setPointerCapture(e.pointerId); start(); move(e); };
  el.addEventListener('pointerdown', e => { if (e.button || !e.isPrimary) return; from = e.clientX; high = e.clientY; on = false; if (e.pointerType !== 'touch') begin(e); });
  el.addEventListener('pointermove', e => { if (from === null || !e.isPrimary) return; if (on) move(e); else if (Math.abs(e.clientY - high) > 10) from = null; else if (Math.abs(e.clientX - from) > 6) begin(e); });
  el.addEventListener('pointerup', e => { if (from === null) return; if (!on) begin(e); from = null; on = false; end(); });
  el.addEventListener('pointercancel', () => { if (on) end(); from = null; on = false; });
}

// ---- Before, Split, After
document.querySelectorAll('.split').forEach(split => {
  const input = split.querySelector('input'), choices = [...(split.parentElement.querySelectorAll('.choice button'))];
  const go = (x, eases) => {
    x = clamp(x, 0, 100);
    split.classList.toggle('eases', !!eases); split.style.setProperty('--x', x + '%'); input.value = x;
    choices.forEach(b => b.setAttribute('aria-pressed', b.dataset.x === '50' ? x > 0 && x < 100 : Number(b.dataset.x) === x));
  };
  const from = e => { const b = split.getBoundingClientRect(); go((e.clientX - b.left) / b.width * 100); };
  drag(split, from);
  input.addEventListener('input', () => go(Number(input.value)));
  choices.forEach(b => b.addEventListener('click', () => go(Number(b.dataset.x), true)));
});

// ---- Star Dimming: the app's slider, a string that gives under the finger
document.querySelectorAll('.stars').forEach(stars => {
  const pictures = [...stars.querySelectorAll('.steps img')], wire = stars.querySelector('.wire'), input = wire.querySelector('input');
  const [rest, done] = wire.querySelectorAll('path'), bead = wire.querySelector('.bead'), told = stars.querySelector('output');
  let value = 0, sag = 0, goal = 0, speed = 0, moving = 0, played = calm, held = false;
  const strand = (a, b, x, w, mid) => {
    let p = '';
    for (let k = 0; k <= 48; k++) {
      const at = a + (b - a) * k / 48, reach = clamp(at <= x ? at / Math.max(x, 1) : (w - at) / Math.max(w - x, 1), 0, 1), bow = Math.sin(reach * Math.PI / 2);
      p += (k ? 'L' : 'M') + at.toFixed(1) + ' ' + (mid + sag * bow * bow * .35 + sag * reach * .65).toFixed(2);
    }
    return p;
  };
  const show = () => {
    const w = wire.clientWidth, mid = wire.clientHeight / 2, x = clamp(w * value / 100, 14, w - 14);
    rest.setAttribute('d', strand(0, w, x, w, mid)); done.setAttribute('d', value > .1 ? strand(0, x, x, w, mid) : '');
    bead.style.transform = `translate(${x}px, ${sag}px) scale(${1 + sag / 40})`;
    const step = value / 100 * (pictures.length - 1), low = Math.floor(step);
    pictures.forEach((p, k) => { p.style.opacity = k <= low ? 1 : k === low + 1 ? step - low : 0; });
    told.textContent = input.value = Math.round(value);
  };
  const spring = () => {
    speed = (speed + (goal - sag) * .16) * .72; sag += speed;
    if (Math.abs(goal - sag) + Math.abs(speed) < .05) { sag = goal; moving = 0; } else moving = requestAnimationFrame(spring);
    show();
  };
  const hold = on => { goal = on && !calm ? 9 : 0; if (!moving) moving = requestAnimationFrame(spring); };
  const load = () => pictures.forEach(p => {
    const s = p.previousElementSibling;
    if (s?.dataset.srcset) { s.srcset = s.dataset.srcset; s.removeAttribute('data-srcset'); }
    if (p.dataset.src) { p.src = p.dataset.src; p.removeAttribute('data-src'); }
  });
  const take = () => { played = true; told.setAttribute('aria-live', 'off'); load(); };
  const from = e => { const b = wire.getBoundingClientRect(); value = clamp((e.clientX - b.left) / b.width * 100, 0, 100); show(); };
  drag(wire, from, () => { take(); held = true; hold(true); }, () => { held = false; hold(false); });
  input.addEventListener('input', () => { take(); value = Number(input.value); show(); });
  stars.querySelectorAll('.string button').forEach(b => b.addEventListener('click', () => { take(); told.setAttribute('aria-live', 'polite'); value = clamp(Math.round(value) + Number(b.dataset.by), 0, 100); show(); }));
  new ResizeObserver(show).observe(wire);
  new IntersectionObserver((s, watch) => { if (s[0].isIntersecting) { watch.disconnect(); load(); } }, { rootMargin: '900px' }).observe(stars);
  // Like a chapter in the app: the slider shows itself once and stops the moment it is touched
  new IntersectionObserver(async (s, watch) => {
    if (!s[0].isIntersecting) return;
    watch.disconnect(); load();
    await Promise.all(pictures.map(p => p.decode().catch(() => 0)));
    if (played) return;
    hold(true);
    const start = performance.now(), step = now => {
      if (played) { if (!held) hold(false); return; }
      const k = clamp((now - start - 350) / 2600, 0, 1); value = 100 * (k < .5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2); show();
      if (k < 1) requestAnimationFrame(step); else { played = true; hold(false); }
    };
    requestAnimationFrame(step);
  }, { threshold: .55 }).observe(stars.querySelector('.steps'));
  show();
});

// ---- Develop: six tabs, each icon traced in the colors of a nebula when it is chosen
document.querySelectorAll('.develop').forEach(develop => {
  const tabs = [...develop.querySelectorAll('[role=tab]')], pages = [...develop.querySelectorAll('[role=tabpanel]')], screens = [...develop.querySelectorAll('.screens img')], lens = develop.querySelector('.lens');
  const choose = (n, focus) => {
    tabs.forEach((t, k) => { t.setAttribute('aria-selected', k === n); t.tabIndex = k === n ? 0 : -1; t.classList.toggle('plays', k === n); });
    pages.forEach((p, k) => { p.hidden = k !== n; });
    const next = screens[n]; next.loading = 'eager';
    next.decode().catch(() => 0).then(() => { if (tabs[n].getAttribute('aria-selected') === 'true') screens.forEach((s, k) => s.classList.toggle('on', k === n)); });
    lens.style.translate = n * 100 + '% 0';
    if (focus) tabs[n].focus();
  };
  tabs.forEach((t, n) => {
    t.addEventListener('click', () => choose(n));
    t.addEventListener('keydown', e => {
      const to = { ArrowRight: n + 1, ArrowLeft: n - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to !== undefined) { e.preventDefault(); choose((to + tabs.length) % tabs.length, true); }
    });
  });
});
