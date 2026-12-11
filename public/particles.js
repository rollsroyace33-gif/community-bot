// Vexo verify page background: a 3D particle field in plain WebGL (written for Vexo, no third-party library, no CDN).
// Slow rotation, depth fade, gentle parallax that follows the mouse / touch, crimson + white.
// Fewer particles on phones / low-power devices, one still frame for prefers-reduced-motion, and the CSS gradient
// stays visible when WebGL is not available.
(function () {
  'use strict';
  var canvas = document.getElementById('bg');
  if (!canvas) return;
  var root = document.documentElement;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var conn = navigator.connection || {};
  var low = Math.min(window.innerWidth, window.innerHeight) < 700 || (navigator.hardwareConcurrency || 8) <= 4 || conn.saveData === true;
  var COUNT = low ? 900 : 2600;

  var gl = null;
  try {
    gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, powerPreference: 'low-power', premultipliedAlpha: false });
  } catch (e) { gl = null; }
  if (!gl) { root.classList.add('no-webgl'); return; }

  var VS = [
    'attribute vec3 aPos;',
    'attribute float aSize;',
    'attribute float aHue;',
    'uniform float uTime;',
    'uniform vec2 uTilt;',
    'uniform float uAspect;',
    'uniform float uDpr;',
    'varying float vHue;',
    'varying float vFade;',
    'void main() {',
    '  float a = uTime * 0.035;',
    '  float ca = cos(a), sa = sin(a);',
    '  vec3 p = vec3(aPos.x * ca - aPos.z * sa, aPos.y, aPos.x * sa + aPos.z * ca);',
    '  float cx = cos(uTilt.y), sx = sin(uTilt.y);',
    '  p = vec3(p.x, p.y * cx - p.z * sx, p.y * sx + p.z * cx);',
    '  float cy = cos(uTilt.x), sy = sin(uTilt.x);',
    '  p = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);',
    '  float z = p.z + 3.2;',
    '  gl_Position = vec4(p.x * 1.9 / z / uAspect, p.y * 1.9 / z, 0.0, 1.0);',
    '  gl_PointSize = aSize * uDpr * (3.2 / z);',
    '  vHue = aHue;',
    '  vFade = clamp(1.35 - z * 0.3, 0.12, 1.0);',
    '}',
  ].join('\n');
  var FS = [
    'precision mediump float;',
    'varying float vHue;',
    'varying float vFade;',
    'void main() {',
    '  vec2 d = gl_PointCoord - vec2(0.5);',
    '  float r = dot(d, d);',
    '  if (r > 0.25) discard;',
    '  float soft = smoothstep(0.25, 0.0, r);',
    '  vec3 crimson = vec3(0.882, 0.114, 0.282);',
    '  vec3 col = mix(vec3(1.0), crimson, vHue);',
    '  gl_FragColor = vec4(col, soft * vFade * mix(0.55, 0.8, vHue));',
    '}',
  ].join('\n');

  function shader(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader');
    return s;
  }
  var prog;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link');
  } catch (e) {
    root.classList.add('no-webgl');
    return;
  }
  gl.useProgram(prog);

  // particles: a soft sphere, denser in the middle, ~20 % crimson
  var data = new Float32Array(COUNT * 5);
  for (var i = 0; i < COUNT; i++) {
    var u = Math.random() * 2 - 1;
    var t = Math.random() * Math.PI * 2;
    var r = 1.8 * Math.pow(Math.random(), 0.55);
    var s = Math.sqrt(1 - u * u);
    data[i * 5] = r * s * Math.cos(t);
    data[i * 5 + 1] = r * u * 0.72;
    data[i * 5 + 2] = r * s * Math.sin(t);
    data[i * 5 + 3] = 1.2 + Math.random() * (low ? 2.4 : 2.8);
    data[i * 5 + 4] = Math.random() < 0.2 ? 1.0 : 0.0;
  }
  var buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  function attr(name, size, offset) {
    var loc = gl.getAttribLocation(prog, name);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 20, offset);
  }
  attr('aPos', 3, 0);
  attr('aSize', 1, 12);
  attr('aHue', 1, 16);
  var uTime = gl.getUniformLocation(prog, 'uTime');
  var uTilt = gl.getUniformLocation(prog, 'uTilt');
  var uAspect = gl.getUniformLocation(prog, 'uAspect');
  var uDpr = gl.getUniformLocation(prog, 'uDpr');
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  gl.clearColor(0, 0, 0, 0);

  var dpr = Math.min(window.devicePixelRatio || 1, low ? 1.5 : 2);
  function resize() {
    var w = Math.floor(window.innerWidth * dpr);
    var h = Math.floor(window.innerHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.uniform1f(uAspect, w / Math.max(1, h));
    gl.uniform1f(uDpr, dpr);
  }

  // parallax: the target follows the pointer, the view eases towards it
  var target = { x: 0, y: 0 };
  var tilt = { x: 0, y: 0 };
  function point(x, y) {
    target.x = (x / window.innerWidth - 0.5) * 0.5;
    target.y = (y / window.innerHeight - 0.5) * 0.35;
  }
  window.addEventListener('mousemove', function (e) { point(e.clientX, e.clientY); }, { passive: true });
  window.addEventListener('touchmove', function (e) { if (e.touches[0]) point(e.touches[0].clientX, e.touches[0].clientY); }, { passive: true });

  var start = performance.now();
  var running = true;
  function draw(now) {
    tilt.x += (target.x - tilt.x) * 0.04;
    tilt.y += (target.y - tilt.y) * 0.04;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uTime, reduce ? 8 : (now - start) / 1000);
    gl.uniform2f(uTilt, tilt.x, tilt.y);
    gl.drawArrays(gl.POINTS, 0, COUNT);
  }
  function loop(now) {
    if (!running) return;
    draw(now);
    requestAnimationFrame(loop);
  }
  resize();
  window.addEventListener('resize', function () { resize(); if (reduce) draw(performance.now()); });
  canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); running = false; root.classList.add('no-webgl'); });
  if (reduce) {
    draw(performance.now()); // one still frame, no motion
  } else {
    document.addEventListener('visibilitychange', function () {
      var vis = document.visibilityState === 'visible';
      if (vis && !running && !root.classList.contains('no-webgl')) { running = true; requestAnimationFrame(loop); }
      if (!vis) running = false;
    });
    requestAnimationFrame(loop);
  }
})();
