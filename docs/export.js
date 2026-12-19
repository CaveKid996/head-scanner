// File writers: GLB (one file, texture inside), OBJ + MTL, and a plain ZIP. No libraries, no network.

const enc = new TextEncoder();
const pad4 = n => (n + 3) & ~3;

export async function toGLB(m, jpeg, name = 'Head') {
  const img = new Uint8Array(await jpeg.arrayBuffer());
  const parts = [m.pos, m.nrm, m.uv, m.idx, img];
  const views = []; let off = 0;
  for (const p of parts) { views.push({ buffer: 0, byteOffset: off, byteLength: p.byteLength }); off = pad4(off + p.byteLength); }
  const bin = new Uint8Array(off);
  parts.forEach((p, i) => bin.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), views[i].byteOffset));
  views[0].target = views[1].target = views[2].target = 34962; views[3].target = 34963;
  const min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9];
  for (let i = 0; i < m.pos.length; i++) { const k = i % 3; min[k] = Math.min(min[k], m.pos[i]); max[k] = Math.max(max[k], m.pos[i]); }
  const nv = m.pos.length / 3;
  const json = {
    asset: { version: '2.0', generator: 'Head Scanner (web)' },
    scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: name + '_skin', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.75 }, doubleSided: true }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }],
    images: [{ bufferView: 4, mimeType: 'image/jpeg', name: name + '_texture' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: nv, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: nv, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: nv, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: m.idx.length, type: 'SCALAR' }],
    bufferViews: views,
    buffers: [{ byteLength: bin.byteLength }],
  };
  let js = enc.encode(JSON.stringify(json));
  const jl = pad4(js.length), jsp = new Uint8Array(jl).fill(0x20); jsp.set(js);
  const total = 12 + 8 + jl + 8 + bin.byteLength;
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jl, true); dv.setUint32(16, 0x4E4F534A, true); out.set(jsp, 20);
  dv.setUint32(20 + jl, bin.byteLength, true); dv.setUint32(24 + jl, 0x004E4942, true); out.set(bin, 28 + jl);
  return new Blob([out], { type: 'model/gltf-binary' });
}

export function toOBJ(m, base = 'head') {
  const f = n => n.toFixed(6);
  const L = [`# Head Scanner (web). Units: metres. Y up, face looks toward +Z.`, `mtllib ${base}.mtl`, `o ${base}`];
  for (let i = 0; i < m.pos.length; i += 3) L.push(`v ${f(m.pos[i])} ${f(m.pos[i + 1])} ${f(m.pos[i + 2])}`);
  for (let i = 0; i < m.uv.length; i += 2) L.push(`vt ${f(m.uv[i])} ${f(1 - m.uv[i + 1])}`);
  for (let i = 0; i < m.nrm.length; i += 3) L.push(`vn ${f(m.nrm[i])} ${f(m.nrm[i + 1])} ${f(m.nrm[i + 2])}`);
  L.push(`usemtl ${base}_skin`, 's 1');
  for (let t = 0; t < m.idx.length; t += 3) {
    const [a, b, c] = [m.idx[t] + 1, m.idx[t + 1] + 1, m.idx[t + 2] + 1];
    L.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
  }
  const mtl = `newmtl ${base}_skin\nKa 0 0 0\nKd 1 1 1\nKs 0.05 0.05 0.05\nNs 20\nd 1\nillum 2\nmap_Kd ${base}_texture.jpg\n`;
  return { obj: L.join('\n') + '\n', mtl };
}

// Minimal "stored" (uncompressed) ZIP. JPEGs and GLB don't shrink much anyway.
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

export async function toZip(files) {   // files: [{name, data: Blob|string|Uint8Array}]
  const chunks = [], central = []; let off = 0;
  const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data instanceof Blob ? new Uint8Array(await f.data.arrayBuffer()) : f.data;
    const name = enc.encode(f.name), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    chunks.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true);
    c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), name);
    off += 30 + name.length + data.length;
  }
  const csize = central.reduce((s, x) => s + x.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...chunks, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}
