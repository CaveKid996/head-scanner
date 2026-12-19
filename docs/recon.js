// Turns captured face landmarks + photos into a textured, roughly real-scale face mesh.
// Everything here runs on the phone. Nothing is uploaded.
import { CANON_POS, CANON_UV, CANON_TRI } from './canon.js';

export const NV = 468;          // mesh vertices (iris points 468-477 are used for scale only)
const IRIS = [[469, 471], [470, 472], [474, 476], [475, 477]];
const L = (P, i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const dist = (P, i, j) => len(sub(L(P, i), L(P, j)));

// MediaPipe landmarks -> pixel-space 3D points (x right, y down, z away from camera).
export function toPixels(lm, W, H) {
  const P = new Float64Array(lm.length * 3);
  lm.forEach((p, i) => { P[i * 3] = p.x * W; P[i * 3 + 1] = p.y * H; P[i * 3 + 2] = p.z * W; });
  return P;
}

export const irisDiameter = P => IRIS.reduce((s, [a, b]) => s + dist(P, a, b), 0) / IRIS.length;
export const pupilDistance = P => dist(P, 468, 473);

// Head pose in degrees. yaw > 0: face turned toward image right. pitch > 0: chin down (top of head toward camera).
export function pose(P) {
  const a = L(P, 234), b = L(P, 454);
  const sx = Math.sign(b[0] - a[0]) || 1;
  const yaw = Math.atan2((b[2] - a[2]) * sx, Math.abs(b[0] - a[0])) * 180 / Math.PI;
  const t = L(P, 10), c = L(P, 152);
  const pitch = Math.atan2(c[2] - t[2], c[1] - t[1]) * 180 / Math.PI;
  return { yaw, pitch, width: Math.abs(b[0] - a[0]) };
}

// Weighted similarity transform (Horn, quaternions) taking points A onto B. Returns {R,s,t}.
function align(A, B, n, w, withScale = true) {
  let W = 0; const ca = [0, 0, 0], cb = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { ca[k] += w[i] * A[i * 3 + k]; cb[k] += w[i] * B[i * 3 + k]; }
  for (let i = 0; i < n; i++) W += w[i];
  for (let k = 0; k < 3; k++) { ca[k] /= W; cb[k] /= W; }
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; let aa = 0;
  for (let i = 0; i < n; i++) {
    const a = [A[i * 3] - ca[0], A[i * 3 + 1] - ca[1], A[i * 3 + 2] - ca[2]];
    const b = [B[i * 3] - cb[0], B[i * 3 + 1] - cb[1], B[i * 3 + 2] - cb[2]];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r][c] += w[i] * a[r] * b[c];
    aa += w[i] * dot(a, a);
  }
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S;
  const N = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz]];
  const q = topEigenvector(N);
  const [q0, q1, q2, q3] = q;
  const R = [
    [q0 * q0 + q1 * q1 - q2 * q2 - q3 * q3, 2 * (q1 * q2 - q0 * q3), 2 * (q1 * q3 + q0 * q2)],
    [2 * (q2 * q1 + q0 * q3), q0 * q0 - q1 * q1 + q2 * q2 - q3 * q3, 2 * (q2 * q3 - q0 * q1)],
    [2 * (q3 * q1 - q0 * q2), 2 * (q3 * q2 + q0 * q1), q0 * q0 - q1 * q1 - q2 * q2 + q3 * q3]];
  let s = 1;
  if (withScale) {
    let num = 0;
    for (let i = 0; i < n; i++) {
      const a = [A[i * 3] - ca[0], A[i * 3 + 1] - ca[1], A[i * 3 + 2] - ca[2]];
      const b = [B[i * 3] - cb[0], B[i * 3 + 1] - cb[1], B[i * 3 + 2] - cb[2]];
      num += w[i] * dot(b, mul(R, a));
    }
    s = num / aa;
  }
  const rc = mul(R, ca);
  return { R, s, t: [cb[0] - s * rc[0], cb[1] - s * rc[1], cb[2] - s * rc[2]] };
}
const mul = (R, v) => [dot(R[0], v), dot(R[1], v), dot(R[2], v)];
function apply(T, P) {
  const out = new Float64Array(P.length);
  for (let i = 0; i < P.length / 3; i++) {
    const v = mul(T.R, [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
    for (let k = 0; k < 3; k++) out[i * 3 + k] = T.s * v[k] + T.t[k];
  }
  return out;
}

// Largest eigenvector of a symmetric 4x4 matrix (Jacobi rotations).
function topEigenvector(M) {
  const a = M.map(r => r.slice()), v = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += a[p][q] * a[p][q];
    if (off < 1e-18) break;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) {
      if (Math.abs(a[p][q]) < 1e-30) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 4; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
      for (let k = 0; k < 4; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
      for (let k = 0; k < 4; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
    }
  }
  let best = 0;
  for (let i = 1; i < 4; i++) if (a[i][i] > a[best][best]) best = i;
  return [v[0][best], v[1][best], v[2][best], v[3][best]];
}

// Average all captures into one face shape, in millimetres, upright (x right, y up, z toward viewer).
// scale: {mode:'iris', mm:11.7} or {mode:'ipd', mm:48}
export function buildShape(captures, scale) {
  const ref = captures[referenceIndex(captures)];
  const n = 478, w = new Float64Array(NV).fill(1);
  const acc = new Float64Array(n * 3); let wsum = 0;
  for (const c of captures) {
    const T = align(c.P, ref.P, NV, w, true);
    const A = apply(T, c.P);
    const angleWeight = Math.cos(c.yaw * Math.PI / 180) ** 2 * Math.cos(c.dpitch * Math.PI / 180) ** 2;
    const quality = Number.isFinite(c.quality) ? c.quality : 1;
    const wt = angleWeight * quality;
    for (let i = 0; i < n * 3; i++) acc[i] += wt * A[i];
    wsum += wt;
  }
  for (let i = 0; i < n * 3; i++) acc[i] /= wsum;
  // Scale to millimetres from the iris (about 11.7 mm across in almost everyone over 2) or a measured pupil distance.
  const k = scale.mode === 'ipd' ? scale.mm / pupilDistance(acc) : scale.mm / irisDiameter(acc);
  for (let i = 0; i < acc.length; i++) acc[i] *= k;
  // Rotate (no scaling) onto MediaPipe's canonical face so the result stands upright and faces +Z.
  const canon = new Float64Array(NV * 3);
  for (let i = 0; i < NV * 3; i++) canon[i] = CANON_POS[i] * 10;
  const T = align(acc, canon, NV, w, false);
  return apply(T, acc);
}

export function referenceIndex(captures) {
  let best = 0;
  captures.forEach((c, i) => {
    const s = Math.abs(c.yaw) + Math.abs(c.dpitch), b = captures[best];
    if (s < Math.abs(b.yaw) + Math.abs(b.dpitch)) best = i;
  });
  return best;
}

export function measurements(S) {
  return {
    faceWidth: dist(S, 234, 454),
    faceHeight: dist(S, 10, 152),
    pupils: pupilDistance(S),
    iris: irisDiameter(S),
    noseDepth: S[1 * 3 + 2] - (S[234 * 3 + 2] + S[454 * 3 + 2]) / 2,
  };
}

// Builds the texture by copying each triangle from the photo that sees it most squarely.
export async function buildTexture(captures, size = 2048) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const refI = referenceIndex(captures);
  const imgs = await Promise.all(captures.map(c => c.bitmap ? c.bitmap : createImageBitmap(c.blob)));
  // Fill with an average skin tone so gaps and seams don't show as black.
  g.fillStyle = skinTone(imgs[refI], captures[refI].P); g.fillRect(0, 0, size, size);
  // Which way do front-facing triangles point in pixel space? Decide from the reference photo.
  const facing = (P, t) => {
    const a = L(P, CANON_TRI[t]), b = L(P, CANON_TRI[t + 1]), c = L(P, CANON_TRI[t + 2]);
    const nrm = cross(sub(b, a), sub(c, a)); return -nrm[2] / (len(nrm) || 1);
  };
  let sgn = 0;
  for (let t = 0; t < CANON_TRI.length; t += 3) sgn += Math.sign(facing(captures[refI].P, t));
  sgn = sgn >= 0 ? 1 : -1;
  for (let t = 0; t < CANON_TRI.length; t += 3) {
    let best = refI, bs = -9;
    captures.forEach((c, i) => {
      const quality = Number.isFinite(c.quality) ? c.quality : 1;
      const f = (sgn * facing(c.P, t) + (i === refI ? 0.12 : 0)) * (0.5 + quality * 0.5);
      if (f > bs) { bs = f; best = i; }
    });
    const P = captures[best].P;
    const src = [0, 1, 2].map(k => L(P, CANON_TRI[t + k]));
    const dst = [0, 1, 2].map(k => { const v = CANON_TRI[t + k]; return [CANON_UV[v * 2] * size, (1 - CANON_UV[v * 2 + 1]) * size]; });
    drawTriangle(g, imgs[best], src, dst);
  }
  return cv;
}

function drawTriangle(g, img, s, d) {
  // Grow the destination triangle a little so neighbours overlap and leave no hairline gaps.
  const cx = (d[0][0] + d[1][0] + d[2][0]) / 3, cy = (d[0][1] + d[1][1] + d[2][1]) / 3;
  const grow = p => { const dx = p[0] - cx, dy = p[1] - cy, l = Math.hypot(dx, dy) || 1; return [p[0] + dx / l * 1.5, p[1] + dy / l * 1.5]; };
  const D = d.map(grow);
  // Affine map from source pixels to destination pixels.
  const [x0, y0] = s[0], [x1, y1] = s[1], [x2, y2] = s[2];
  const [u0, v0] = d[0], [u1, v1] = d[1], [u2, v2] = d[2];
  const den = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (Math.abs(den) < 1e-6) return;
  const a = ((u1 - u0) * (y2 - y0) - (u2 - u0) * (y1 - y0)) / den;
  const b = ((v1 - v0) * (y2 - y0) - (v2 - v0) * (y1 - y0)) / den;
  const c = ((u2 - u0) * (x1 - x0) - (u1 - u0) * (x2 - x0)) / den;
  const dd = ((v2 - v0) * (x1 - x0) - (v1 - v0) * (x2 - x0)) / den;
  const e = u0 - a * x0 - c * y0, f = v0 - b * x0 - dd * y0;
  g.save();
  g.beginPath(); g.moveTo(D[0][0], D[0][1]); g.lineTo(D[1][0], D[1][1]); g.lineTo(D[2][0], D[2][1]); g.closePath(); g.clip();
  g.setTransform(a, b, c, dd, e, f);
  g.drawImage(img, 0, 0);
  g.restore();
}

function skinTone(img, P) {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  let r = 0, gg = 0, b = 0, n = 0;
  for (const i of [50, 280, 101, 330, 205, 425, 151, 9]) {   // cheeks, forehead
    const px = g.getImageData(Math.round(P[i * 3]), Math.round(P[i * 3 + 1]), 1, 1).data;
    r += px[0]; gg += px[1]; b += px[2]; n++;
  }
  return `rgb(${r / n | 0},${gg / n | 0},${b / n | 0})`;
}

// Mesh arrays in metres, ready for the viewer and the exporters.
export function meshArrays(S) {
  const facePos = new Float32Array(NV * 3);
  for (let i = 0; i < NV * 3; i++) facePos[i] = S[i] / 1000;
  const faceIdx = Uint16Array.from(CANON_TRI);
  let faceNrm = vertexNormals(facePos, faceIdx);
  // Make sure triangles wind outward (normals point away from the head's centre).
  let out = 0; const cz = -0.05;
  for (let i = 0; i < NV; i++) out += faceNrm[i * 3] * facePos[i * 3] + faceNrm[i * 3 + 1] * facePos[i * 3 + 1] + faceNrm[i * 3 + 2] * (facePos[i * 3 + 2] - cz);
  if (out < 0) {
    for (let t = 0; t < faceIdx.length; t += 3) { const x = faceIdx[t + 1]; faceIdx[t + 1] = faceIdx[t + 2]; faceIdx[t + 2] = x; }
    for (let i = 0; i < faceNrm.length; i++) faceNrm[i] = -faceNrm[i];
  }
  const { pos: addedPos, idx: addedIdx } = estimatedHead(S);
  const pos = Float32Array.from([...facePos, ...addedPos]);
  const idx = Uint16Array.from([...faceIdx, ...addedIdx]);
  const nrm = vertexNormals(pos, idx);
  const uv = new Float32Array(pos.length / 3 * 2);
  for (let i = 0; i < NV; i++) { uv[i * 2] = CANON_UV[i * 2]; uv[i * 2 + 1] = 1 - CANON_UV[i * 2 + 1]; } // top-left origin (glTF)
  for (let i = NV; i < pos.length / 3; i++) { uv[i * 2] = 0.002; uv[i * 2 + 1] = 0.998; }
  return { pos, nrm, uv, idx };
}

function estimatedHead(S) {
  const top = S[10 * 3 + 1], chin = S[152 * 3 + 1];
  const cheekZ = (S[234 * 3 + 2] + S[454 * 3 + 2]) / 2;
  const faceHeight = Math.max(1, top - chin), faceWidth = Math.max(1, dist(S, 234, 454));
  const centerY = top - faceHeight * 0.1, centerZ = cheekZ - faceWidth * 0.48;
  const rx = faceWidth * 0.58, ry = faceHeight * 0.45, rz = faceWidth * 0.53;
  const points = [], triangles = [];
  const addPoint = (x, y, z) => { points.push(x / 1000, y / 1000, z / 1000); return NV + points.length / 3 - 1; };
  const addTriangle = (a, b, c, center) => {
    const ax = points[(a - NV) * 3] * 1000, ay = points[(a - NV) * 3 + 1] * 1000, az = points[(a - NV) * 3 + 2] * 1000;
    const bx = points[(b - NV) * 3] * 1000, by = points[(b - NV) * 3 + 1] * 1000, bz = points[(b - NV) * 3 + 2] * 1000;
    const cx = points[(c - NV) * 3] * 1000, cy = points[(c - NV) * 3 + 1] * 1000, cz = points[(c - NV) * 3 + 2] * 1000;
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const mx = (ax + bx + cx) / 3 - center[0], my = (ay + by + cy) / 3 - center[1], mz = (az + bz + cz) / 3 - center[2];
    if (nx * mx + ny * my + nz * mz < 0) triangles.push(a, c, b);
    else triangles.push(a, b, c);
  };

  // The face tracker has no skull or ear landmarks; this smooth cap is an estimate.
  const rows = 16, columns = 49, start = Math.PI / 3, span = Math.PI * 4 / 3;
  const shell = [];
  for (let r = 0; r <= rows; r++) {
    const phi = 0.08 + (Math.PI - 0.16) * r / rows;
    for (let c = 0; c <= columns; c++) {
      const theta = start + span * c / columns;
      shell.push(addPoint(rx * Math.sin(phi) * Math.sin(theta),
        centerY + ry * Math.cos(phi), centerZ + rz * Math.sin(phi) * Math.cos(theta)));
    }
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
    const a = shell[r * (columns + 1) + c], b = shell[(r + 1) * (columns + 1) + c];
    const d = shell[r * (columns + 1) + c + 1], e = shell[(r + 1) * (columns + 1) + c + 1];
    addTriangle(a, b, d, [0, centerY, centerZ]);
    addTriangle(b, e, d, [0, centerY, centerZ]);
  }

  // Approximate ear volumes, placed from face proportions rather than detected ear points.
  const earY = (S[159 * 3 + 1] + S[386 * 3 + 1]) / 2;
  for (const side of [-1, 1]) {
    const center = [side * faceWidth * 0.59, earY, cheekZ - faceWidth * 0.08];
    const earCenter = center;
    const earRows = 10, earCols = 20;
    const ear = [];
    for (let r = 0; r <= earRows; r++) {
      const phi = Math.PI * r / earRows;
      for (let c = 0; c <= earCols; c++) {
        const theta = 2 * Math.PI * c / earCols;
        ear.push(addPoint(center[0] + faceWidth * 0.105 * Math.sin(phi) * Math.cos(theta),
          center[1] + faceHeight * 0.16 * Math.cos(phi),
          center[2] + faceWidth * 0.07 * Math.sin(phi) * Math.sin(theta)));
      }
    }
    for (let r = 0; r < earRows; r++) for (let c = 0; c < earCols; c++) {
      const a = ear[r * (earCols + 1) + c], b = ear[(r + 1) * (earCols + 1) + c];
      const d = ear[r * (earCols + 1) + c + 1], e = ear[(r + 1) * (earCols + 1) + c + 1];
      addTriangle(a, b, d, earCenter);
      addTriangle(b, e, d, earCenter);
    }
  }
  return { pos: new Float32Array(points), idx: new Uint16Array(triangles) };
}

function vertexNormals(pos, idx) {
  const n = new Float32Array(pos.length);
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
    const pa = [pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]];
    const f = cross(sub([pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]], pa), sub([pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2]], pa));
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) n[v * 3 + k] += f[k];
  }
  for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
  return n;
}
