// Head Scanner (web): camera + on-device face tracking -> guided capture -> textured mesh export.
import { FaceLandmarker, FilesetResolver } from './vendor/vision_bundle.mjs';
import { toPixels, pose, buildShape, buildTexture, meshArrays, measurements, referenceIndex } from './recon.js';
import { toGLB, toOBJ, toZip } from './export.js';

const $ = id => document.getElementById(id);
const show = id => document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id));
const status = t => { $('status').textContent = t; };

// Targets in screen terms: x = turn toward screen right (degrees), y = chin down (degrees).
const TARGETS = [
  { id: 'front', x: 0, y: 0, hint: 'Look straight at the camera and hold still' },
  { id: 'r15', x: 15, y: 0, hint: 'Turn slowly toward → and keep both eyes visible' },
  { id: 'r30', x: 30, y: 0, hint: 'Turn only as far as both eyes stay visible →' },
  { id: 'l15', x: -15, y: 0, hint: '← Turn slowly the other way and keep both eyes visible' },
  { id: 'l30', x: -30, y: 0, hint: '← Turn only as far as both eyes stay visible' },
  { id: 'up', x: 0, y: -16, hint: 'Face the camera, then tilt the chin up ↑' },
  { id: 'down', x: 0, y: 16, hint: 'Now tilt the chin down ↓' },
  { id: 'top', x: 0, y: 32, hint: 'Tilt your chin down further to show the top of the head ↓' },
];
const TOL = 6, STABLE_MS = 650, MOVE_LIMIT = 0.0045;
const FACE_CENTER_MARGIN = 0.16;

let landmarker = null, mode = null, facing = 'environment';
let stream = null, running = false;
let captures = [], basePitch = null, lastP = null, stableSince = 0, lastShot = 0;
let objectPhotos = [];
let result = null, dbg = null;   // {shape, tex, jpeg, viewer}
let pendingCapture = null, lastCandidateTime = 0;
const OBJECT_PHOTO_MIN = 36, OBJECT_PHOTO_MAX = 60;

// ---------- setup ----------
async function loadLandmarker() {
  if (landmarker) return landmarker;
  status('Loading face tracker (about 18 MB, first time only)…');
  $('loadBar').hidden = false; $('loadBar').firstChild.style.width = '30%';
  const files = await FilesetResolver.forVisionTasks(new URL('./vendor/wasm', location.href).href.replace(/\/$/, ''));
  $('loadBar').firstChild.style.width = '70%';
  const opts = delegate => ({
    baseOptions: { modelAssetPath: './vendor/face_landmarker.task', delegate },
    runningMode: 'VIDEO', numFaces: 1, minFaceDetectionConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try { landmarker = await FaceLandmarker.createFromOptions(files, opts('GPU')); }
  catch (e) { console.warn('GPU delegate failed, using CPU', e); landmarker = await FaceLandmarker.createFromOptions(files, opts('CPU')); }
  mode = 'VIDEO';
  $('loadBar').firstChild.style.width = '100%';
  setTimeout(() => { $('loadBar').hidden = true; }, 400);
  status('');
  return landmarker;
}
async function setMode(m) { if (mode !== m) { await landmarker.setOptions({ runningMode: m }); mode = m; } }

const scanName = () => ($('name').value.trim() || 'Head').replace(/[^\w\- ]+/g, '').replace(/\s+/g, '_') || 'Head';

for (const [id, f] of [['camBack', 'environment'], ['camFront', 'user']]) {
  $(id).addEventListener('click', () => {
    facing = f;
    $('camBack').setAttribute('aria-pressed', f === 'environment');
    $('camFront').setAttribute('aria-pressed', f === 'user');
  });
}

// ---------- live capture ----------
$('start').addEventListener('click', async () => {
  $('start').disabled = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no camera access here. Open the page in Safari over https.');
    const loading = loadLandmarker();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1440 } },
    });
    await loading;
    await setMode('VIDEO');
    captures = []; basePitch = null; lastP = null;
    const v = $('video'); v.srcObject = stream; await v.play();
    $('cap').classList.toggle('mirror', facing === 'user');
    show('cap'); drawPad(null); updateUI(null);
    running = true; loop();
  } catch (e) {
    console.error(e); status(e.message || String(e)); stopCamera();
  } finally { $('start').disabled = false; }
});

function updateObjectUI() {
  const count = objectPhotos.length;
  const pass = Math.min(3, Math.floor(count / 12) + 1);
  const prompts = [
    'Pass 1 of 3: eye-level views all the way around. Keep the object still and overlap each view.',
    'Pass 2 of 3: angle the camera slightly above the object and circle it again.',
    'Pass 3 of 3: angle the camera slightly below the object and circle it again.',
  ];
  $('objectHint').textContent = count < OBJECT_PHOTO_MIN ? prompts[pass - 1] :
    'Coverage set. Add close-ups or views of the top and underside if needed, then export.';
  $('objectSub').textContent = `${count} photos · ${Math.min(pass, 3)} of 3 passes · ${OBJECT_PHOTO_MIN} recommended`;
  $('objectUndo').disabled = count === 0;
  $('objectSnap').disabled = count >= OBJECT_PHOTO_MAX;
  $('objectFinish').disabled = count < OBJECT_PHOTO_MIN;
  $('objectFinish').textContent = count < OBJECT_PHOTO_MIN ?
    `Export photo set (${count}/${OBJECT_PHOTO_MIN})` : `Export photo set (${count} photos)`;
}

$('objectStart').addEventListener('click', async () => {
  $('objectStart').disabled = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no camera access here. Open the page in Safari over https.');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1440 } },
    });
    const video = $('objectVideo');
    video.srcObject = stream;
    await video.play();
    objectPhotos = [];
    show('objectCap');
    updateObjectUI();
  } catch (e) {
    console.error(e); status(e.message || String(e)); stopCamera();
  } finally { $('objectStart').disabled = false; }
});

$('objectSnap').addEventListener('click', async () => {
  const video = $('objectVideo');
  if (video.readyState < 2 || objectPhotos.length >= OBJECT_PHOTO_MAX) return;
  $('objectSnap').disabled = true;
  try {
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('Could not encode photo.')), 'image/jpeg', 0.92));
    objectPhotos.push({ blob, capturedAt: new Date().toISOString() });
    navigator.vibrate?.(25);
    updateObjectUI();
  } catch (e) {
    console.error(e); $('objectHint').textContent = e.message || String(e);
  } finally { $('objectSnap').disabled = objectPhotos.length >= OBJECT_PHOTO_MAX; }
});

$('objectUndo').addEventListener('click', () => { objectPhotos.pop(); updateObjectUI(); });
$('objectCancel').addEventListener('click', () => { stopCamera(); objectPhotos = []; show('home'); });
$('objectFinish').addEventListener('click', async () => {
  if (objectPhotos.length < OBJECT_PHOTO_MIN) return;
  stopCamera();
  show('home');
  status('Preparing object photo archive…');
  try {
    const name = scanName();
    const photoFiles = objectPhotos.map((photo, i) => ({
      name: `photos/${String(i + 1).padStart(3, '0')}.jpg`, data: photo.blob,
    }));
    const metadata = JSON.stringify({
      name,
      capturedAt: new Date().toISOString(),
      photoCount: objectPhotos.length,
      photos: objectPhotos.map((photo, i) => ({ file: `photos/${String(i + 1).padStart(3, '0')}.jpg`, capturedAt: photo.capturedAt })),
    }, null, 2);
    const instructions = [
      `Object photo set: ${name}`,
      `${objectPhotos.length} JPEG photos are included in the photos/ folder.`,
      '',
      'For photogrammetry: use all images from the same capture session. The three guided passes are eye-level, above, and below.',
      'Keep the object fixed while moving the camera. Use even, diffuse light and overlapping views.',
      'Glossy, transparent, featureless, or moving objects may not reconstruct well.',
      'This archive contains photos and capture metadata only; this web app does not generate an object mesh.',
      'Photos were captured and packaged on-device. They are not uploaded by this app.',
    ].join('\n');
    const archive = await toZip([
      { name: 'README.txt', data: instructions },
      { name: 'capture.json', data: metadata },
      ...photoFiles,
    ]);
    download(archive, `${name}_object_photos.zip`);
    objectPhotos = [];
    status('Object photos exported. Use the ZIP with a photogrammetry tool to build a 3D model.');
  } catch (e) {
    console.error(e); status(e.message || String(e));
  }
});

function stopCamera() { running = false; stream?.getTracks().forEach(t => t.stop()); stream = null; }
$('cancel').addEventListener('click', () => { stopCamera(); show('home'); });
$('done').addEventListener('click', () => { stopCamera(); build(); });

function loop() {
  if (!running) return;
  const v = $('video');
  const next = () => v.requestVideoFrameCallback ? v.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
  if (v.readyState < 2) return next();
  const W = v.videoWidth, H = v.videoHeight, now = performance.now();
  let r;
  try { r = landmarker.detectForVideo(v, now); } catch (e) { console.error(e); return next(); }
  const lm = r.faceLandmarks?.[0];
  if (!lm) {
    lastP = null; pendingCapture = null;
    drawOverlay(null); drawPad(null);
    updateUI(nextTarget(), 'Face tracking lost. Turn back until both eyes are visible.');
    return next();
  }
  const P = toPixels(lm, W, H);
  const ps = pose(P);
  const sx = facing === 'user' ? -1 : 1;
  const cur = { x: ps.yaw * sx, y: basePitch == null ? 0 : ps.pitch - basePitch };
  // Steadiness: mean landmark movement since the last frame, relative to face width.
  let move = 1;
  if (lastP) { let s = 0, n = 0; for (let i = 0; i < 468; i++) { s += Math.hypot(P[i * 3] - lastP[i * 3], P[i * 3 + 1] - lastP[i * 3 + 1]); n++; } move = s / n / ps.width; }
  lastP = P; dbg = { yaw: ps.yaw, pitch: ps.pitch, move, size: ps.width / Math.min(W, H) };
  if (move > MOVE_LIMIT) stableSince = now;
  const size = ps.width / Math.min(W, H);
  const noseX = P[1 * 3], noseY = P[1 * 3 + 1];
  const centerX = noseX / W, centerY = noseY / H;
  let warn = size < 0.28 ? 'Move closer' : size > 0.72 ? 'Move back a little' :
    centerX < FACE_CENTER_MARGIN || centerX > 1 - FACE_CENTER_MARGIN || centerY < 0.14 || centerY > 0.86 ?
      'Centre the face in the frame' : '';
  const target = nextTarget();
  const inside = t => Math.hypot(cur.x - t.x, cur.y - t.y) < TOL && (basePitch != null || t.id === 'front');
  const hit = TARGETS.find(t => !captured(t.id) && inside(t));
  if (hit && !warn && now - stableSince > STABLE_MS && now - lastShot > 500) {
    if (!pendingCapture || pendingCapture.target !== hit.id) pendingCapture = { target: hit.id, since: now, bestScore: -1, source: null, P, ps };
    if (now - lastCandidateTime > 120) {
      const sample = document.createElement('canvas'); sample.width = 160; sample.height = 120;
      sample.getContext('2d').drawImage(v, 0, 0, 160, 120);
      const score = frameSharpness(sample);
      if (score > pendingCapture.bestScore) {
        const full = document.createElement('canvas'); full.width = W; full.height = H;
        full.getContext('2d').drawImage(v, 0, 0, W, H);
        pendingCapture = { target: hit.id, since: pendingCapture.since, bestScore: score, source: full, P, ps };
      }
      lastCandidateTime = now;
    }
    const elapsed = now - pendingCapture.since;
    warn = elapsed < STABLE_MS ? 'Hold still…' : `Checking sharpness… ${Math.min(100, Math.round(elapsed / 7))}%`;
    if (elapsed >= STABLE_MS + 600) {
      shoot(v, pendingCapture.P, W, H, pendingCapture.ps, hit, pendingCapture.source);
      pendingCapture = null;
      lastShot = now;
    }
  } else {
    pendingCapture = null;
    if (hit && !warn) warn = 'Hold still…';
  }
  drawOverlay(P, W, H); drawPad(cur); updateUI(target, warn);
  next();
}

const captured = id => captures.some(c => c.target === id);
const nextTarget = () => TARGETS.find(t => !captured(t.id) && (t.id === 'front' || captured('front')));

function frameSharpness(canvas) {
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const data = g.getImageData(0, 0, canvas.width, canvas.height).data;
  let sum = 0, count = 0;
  for (let y = 1; y < canvas.height - 1; y++) {
    for (let x = 1; x < canvas.width - 1; x++) {
      const i = (y * canvas.width + x) * 4;
      const l = (dx, dy) => {
        const j = ((y + dy) * canvas.width + x + dx) * 4;
        return data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114;
      };
      const lap = 4 * l(0, 0) - l(-1, 0) - l(1, 0) - l(0, -1) - l(0, 1);
      sum += lap * lap; count++;
    }
  }
  return count ? sum / count : 0;
}

function shoot(v, P, W, H, ps, t, source = null) {
  const c = source || document.createElement('canvas');
  if (!source) { c.width = W; c.height = H; c.getContext('2d').drawImage(v, 0, 0, W, H); }
  if (t.id === 'front') basePitch = ps.pitch;
  const size = ps.width / Math.min(W, H);
  const yaw = ps.yaw * (facing === 'user' ? -1 : 1);
  const angleError = Math.hypot(yaw - t.x, (ps.pitch - (basePitch == null ? ps.pitch : basePitch)) - t.y);
  const quality = Math.max(0.2, Math.min(1, 0.55 + size * 0.45 - angleError * 0.008));
  const cap = { target: t.id, P, W, H, yaw: ps.yaw, dpitch: ps.pitch - basePitch, blob: null, quality };
  captures.push(cap);
  c.toBlob(b => { cap.blob = b; }, 'image/jpeg', 0.92);
  navigator.vibrate?.(30);
  flash();
}
function flash() {
  const o = $('ov'); o.style.transition = 'none'; o.style.background = 'rgba(255,255,255,.35)';
  requestAnimationFrame(() => { o.style.transition = 'background .35s'; o.style.background = 'transparent'; });
}

function updateUI(target, warn) {
  $('hint').textContent = warn || (target ? target.hint : 'All angles captured. Tap Build model.');
  $('sub').textContent = `${captures.length} of ${TARGETS.length} angles`;
  const qualityBar = $('quality')?.firstElementChild;
  if (qualityBar) {
    const frameReady = pendingCapture ? 55 : dbg?.move != null ? Math.max(0, 100 - dbg.move / MOVE_LIMIT * 55) : 0;
    qualityBar.style.width = `${Math.min(100, frameReady)}%`;
  }
  $('done').disabled = !captured('front');
  if (!target && captures.length === TARGETS.length && running) { stopCamera(); setTimeout(build, 400); }
}

function drawPad(cur) {
  const ring = (t) => {
    const ok = captured(t.id), next = nextTarget()?.id === t.id;
    return `<circle cx="${t.x}" cy="${t.y}" r="${TOL}" fill="${ok ? '#36d1b4' : 'none'}" stroke="${ok ? '#36d1b4' : next ? '#ffb347' : '#6b7885'}" stroke-width="${next ? 1.8 : 1}"/>`;
  };
  let s = `<line x1="-50" y1="0" x2="50" y2="0" stroke="#2b3642"/><line x1="0" y1="-32" x2="0" y2="32" stroke="#2b3642"/>` + TARGETS.map(ring).join('');
  if (cur) s += `<circle cx="${Math.max(-54, Math.min(54, cur.x))}" cy="${Math.max(-34, Math.min(34, cur.y))}" r="3.2" fill="#fff"/>`;
  $('pad').innerHTML = s;
}

function drawOverlay(P, W, H) {
  const o = $('ov'), r = o.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
  if (o.width !== Math.round(r.width * dpr)) { o.width = Math.round(r.width * dpr); o.height = Math.round(r.height * dpr); }
  const g = o.getContext('2d'); g.clearRect(0, 0, o.width, o.height);
  if (!P) return;
  const k = Math.max(o.width / W, o.height / H), ox = (o.width - W * k) / 2, oy = (o.height - H * k) / 2;
  g.fillStyle = 'rgba(54,209,180,.7)';
  for (let i = 0; i < 468; i += 2) g.fillRect(ox + P[i * 3] * k - 1, oy + P[i * 3 + 1] * k - 1, 2.2, 2.2);
  const x1 = ox + P[234 * 3] * k, x2 = ox + P[454 * 3] * k;
  const top = oy + P[10 * 3 + 1] * k, chin = oy + P[152 * 3 + 1] * k;
  g.save();
  g.setLineDash([8, 7]); g.lineWidth = 2; g.strokeStyle = 'rgba(255,179,71,.9)';
  g.beginPath(); g.ellipse((x1 + x2) / 2, (top + chin) / 2,
    Math.max(28, Math.abs(x2 - x1) * 0.62), Math.max(42, Math.abs(chin - top) * 0.62), 0, 0, Math.PI * 2);
  g.stroke(); g.restore();
}

// ---------- build from photos ----------
$('photos').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length) return;
  try {
    await loadLandmarker(); await setMode('IMAGE');
    captures = []; basePitch = null;
    const found = [];
    for (const [i, f] of files.entries()) {
      status(`Finding the face in photo ${i + 1} of ${files.length}…`);
      const bmp = await createImageBitmap(f);
      const lm = landmarker.detect(bmp).faceLandmarks?.[0];
      if (!lm) continue;
      const P = toPixels(lm, bmp.width, bmp.height);
      const ps = pose(P);
      const size = ps.width / Math.min(bmp.width, bmp.height);
      const noseX = P[1 * 3] / bmp.width, noseY = P[1 * 3 + 1] / bmp.height;
      if (size < 0.22 || noseX < 0.08 || noseX > 0.92 || noseY < 0.08 || noseY > 0.92) continue;
      found.push({ target: 'photo' + (i + 1), P, W: bmp.width, H: bmp.height, ...ps, bitmap: bmp, blob: f, quality: Math.min(1, 0.45 + size * 0.55) });
    }
    if (!found.length) throw new Error('No face found in those photos.');
    const ref = found.reduce((a, b) => Math.abs(b.yaw) < Math.abs(a.yaw) ? b : a);
    found.forEach(c => { c.dpitch = c.pitch - ref.pitch; });
    captures = found; status('');
    build();
  } catch (err) { console.error(err); status(err.message || String(err)); }
});

// ---------- build + result ----------
const scaleSetting = () => {
  const ipd = parseFloat($('ipd').value);
  return ipd > 20 ? { mode: 'ipd', mm: ipd } : { mode: 'iris', mm: parseFloat($('iris').value) || 11.7 };
};

async function build() {
  show('res'); $('resTitle').textContent = 'Building…';
  const bar = $('buildBar'); bar.hidden = false; bar.firstChild.style.width = '10%';
  await new Promise(r => setTimeout(r, 30));
  // Wait for any JPEG still encoding.
  for (let i = 0; i < 100 && captures.some(c => !c.blob); i++) await new Promise(r => setTimeout(r, 50));
  try {
    const shape = buildShape(captures, scaleSetting());
    bar.firstChild.style.width = '35%';
    const tex = await buildTexture(captures, 2048);
    bar.firstChild.style.width = '75%';
    const jpeg = await new Promise(r => tex.toBlob(r, 'image/jpeg', 0.9));
    result = { shape, tex, jpeg };
    await showResult();
    bar.firstChild.style.width = '100%';
    setTimeout(() => { bar.hidden = true; }, 300);
    $('resTitle').textContent = `${scanName().replace(/_/g, ' ')}: face scan`;
  } catch (e) {
    console.error(e); $('resTitle').textContent = 'Could not build the model: ' + (e.message || e);
  }
}

let viewer = null;
async function showResult() {
  const m = meshArrays(result.shape);
  const ms = measurements(result.shape);
  const st = [['Face width', ms.faceWidth, 'cheek to cheek'], ['Face height', ms.faceHeight, 'forehead to chin'], ['Forehead-side width', ms.foreheadWidth, 'face landmarks'], ['Temple width', ms.templeWidth, 'face landmarks'], ['Jaw width', ms.jawWidth, 'face landmarks'], ['Pupil distance', ms.pupils, 'centre to centre'], ['Face depth', ms.noseDepth, 'nose tip to side of face']];
  $('stats').innerHTML = st.map(([k, v, s]) => `<div><span>${k}</span><b>${(v / 10).toFixed(1)} cm</b><span>${s}</span></div>`).join('');
  $('thumbs').innerHTML = '';
  captures.forEach(c => { const i = new Image(); i.alt = c.target; i.src = URL.createObjectURL(c.blob); $('thumbs').append(i); });
  $('share').hidden = !(navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(4)], 'x.glb', { type: 'model/gltf-binary' })] }));
  if (!viewer) viewer = await makeViewer($('view'));
  viewer.set(m, result.tex);
}

async function makeViewer(canvas) {
  const THREE = await import('./vendor/three.module.js');
  const { OrbitControls } = await import('./vendor/OrbitControls.js');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 10);
  cam.position.set(0.12, 0.03, 0.42);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.4); key.position.set(0.5, 0.6, 1); scene.add(key);
  const ctl = new OrbitControls(cam, canvas); ctl.enableDamping = true; ctl.minDistance = 0.15; ctl.maxDistance = 1.2;
  let mesh = null;
  const resize = () => { const w = canvas.clientWidth, h = canvas.clientHeight; renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); };
  new ResizeObserver(resize).observe(canvas); resize();
  renderer.setAnimationLoop(() => { ctl.update(); renderer.render(scene, cam); });
  return {
    set(m, texCanvas) {
      if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); mesh.material.map?.dispose(); mesh.material.dispose(); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(m.nrm, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
      g.setIndex(new THREE.BufferAttribute(m.idx, 1));
      g.computeBoundingSphere();
      const t = new THREE.CanvasTexture(texCanvas); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.anisotropy = 4;
      mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: t, roughness: 0.75, side: THREE.DoubleSide }));
      scene.add(mesh);
      ctl.target.copy(g.boundingSphere.center); ctl.update();
    },
  };
}

for (const id of ['iris', 'ipd']) $(id).addEventListener('change', async () => {
  if (!result) return;
  result.shape = buildShape(captures, scaleSetting());
  await showResult();
});

async function makeFiles() {
  const base = scanName();
  const m = meshArrays(result.shape);
  const glb = await toGLB(m, result.jpeg, base);
  const { obj, mtl } = toOBJ(m, base);
  const ms = measurements(result.shape), sc = scaleSetting();
  const measurementLabels = {
    faceWidth: 'Face width', faceHeight: 'Face height', foreheadWidth: 'Forehead-side width (estimated)',
    templeWidth: 'Temple width (estimated)', jawWidth: 'Jaw width (estimated)',
    pupils: 'Pupil distance', iris: 'Iris diameter', noseDepth: 'Face depth',
  };
  const info = [
    `Head Scanner (web) scan: ${base}`, `Made: ${new Date().toLocaleString()}`,
    `Scale from: ${sc.mode === 'ipd' ? 'measured pupil distance ' + sc.mm + ' mm' : 'iris diameter ' + sc.mm + ' mm'}`,
    ...Object.entries(ms).map(([k, v]) => `${measurementLabels[k] || k}: ${v.toFixed(1)} mm`),
    `Forehead-side, temple, and jaw widths are approximate face-landmark distances, not full-head measurements.`,
    `Units: metres. Y up, face looks toward +Z (glTF). Blender's importers convert to Z up.`,
    `Photos used: ${captures.length}. Reference photo: ${captures[referenceIndex(captures)].target}.`,
    `Geometry: detailed face only. No skull, ears, hair, or back of head.`].join('\n');
  const photos = await Promise.all(captures.map(async (c, i) => ({ name: `photos/${String(i + 1).padStart(2, '0')}_${c.target}.jpg`, data: c.blob })));
  const landmarks = JSON.stringify(captures.map(c => ({ target: c.target, width: c.W, height: c.H, yaw: c.yaw, pitch: c.dpitch, points_px: Array.from(c.P, v => +v.toFixed(2)) })));
  const zip = await toZip([
    { name: `${base}.glb`, data: glb }, { name: `${base}.obj`, data: obj }, { name: `${base}.mtl`, data: mtl },
    { name: `${base}_texture.jpg`, data: result.jpeg }, { name: 'scan_info.txt', data: info },
    { name: 'landmarks.json', data: landmarks }, ...photos]);
  return { base, glb, zip };
}

function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
$('dlGlb').addEventListener('click', async () => { const f = await makeFiles(); download(f.glb, f.base + '.glb'); });
$('dlZip').addEventListener('click', async () => { const f = await makeFiles(); download(f.zip, f.base + '_scan.zip'); });
$('share').addEventListener('click', async () => {
  const f = await makeFiles();
  try {
    await navigator.share({ files: [new File([f.zip], f.base + '_scan.zip', { type: 'application/zip' }), new File([f.glb], f.base + '.glb', { type: 'model/gltf-binary' })] });
  } catch (e) { if (e.name !== 'AbortError') status(e.message); }
});
$('again').addEventListener('click', () => { result = null; show('home'); });

// Test hook (used by automated checks; harmless for people).
window.__headScanner = { get captures() { return captures; }, get result() { return result; }, get dbg() { return dbg; }, makeFiles };
