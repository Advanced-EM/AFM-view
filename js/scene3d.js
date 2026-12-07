// 3D cutaway tip-scanning AFM: granite base on an air table, bridge and Z stage, the scan head (laser, cantilever,
// tilt mirror, quadrant photodetector, piezo scanner, probe holder), optical microscope, chuck and stage, hood, controller.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { fbOf, LIFT } from './modes.js';
import { clamp, lerp } from './physics.js';

// heights (world units, head engaged): the specimen surface is at Y.spec, the optical path lies in the plane z = 0
export const Y = { floor: -2.8, table: -1.2, granite: -0.5, chuck: 0.07, spec: 0.1, holder: 1.25, scanner: 1.95, mirror: 3.45, laser: 3.9, headTop: 4.4, bridge: 5.0, cam: 5.3 };
const TAU = Math.PI * 2, DEG = Math.PI / 180;
const SC = 0.4;                // half-width of the (magnified) scan patch the tip rasters over
const WD = 0.4;                // how far the Z stage lifts the head when the tip is withdrawn
// the probe, drawn some hundreds of times larger than life: lever length, width, thickness, tip height, mount angle, tip position
const LV = { L: 0.85, w: 0.12, t: 0.016, tip: 0.2, a: 11 * DEG, at: 0.81 };
const CA = Math.cos(LV.a), SA = Math.sin(LV.a), TY = LV.tip + LV.t / 2;
const RX = -(LV.at * CA - TY * SA), RY = LV.at * SA + TY * CA; // lever root in the scan group, so the resting apex is its origin
const bend = (s) => s * s * (1.5 - 0.5 * s);                    // shape of an end-loaded beam (1 at the free end)
const ST = LV.at / LV.L, BT = bend(ST);
const ELEC = ['cafm', 'scm', 'ssrm', 'pfm', 'efm', 'kpfm'], AMPMOD = ['cafm', 'scm', 'ssrm', 'pfm'];
// laser diode, tilt mirror and photodetector (head coordinates)
const L0 = new THREE.Vector3(-0.42, Y.laser, 0), M0 = new THREE.Vector3(0.5, Y.mirror, 0), PD = new THREE.Vector3(0.5, Y.mirror, -0.82);
const UP = new THREE.Vector3(0, 1, 0), _p = new THREE.Vector3(), _e = new THREE.Vector3(), _m = new THREE.Vector3(), _q = new THREE.Vector3(), _s = new THREE.Vector3(), _t = new THREE.Vector3(), _d = new THREE.Vector3();

function makeMaterials() {
  const iron = new THREE.MeshStandardMaterial({ color: 0x272c33, metalness: 0.85, roughness: 0.4, side: THREE.DoubleSide, envMapIntensity: 0.45 });
  const cut = new THREE.MeshStandardMaterial({ color: 0x6f7883, metalness: 0.7, roughness: 0.48, side: THREE.DoubleSide, envMapIntensity: 0.4 });
  const copper = new THREE.MeshStandardMaterial({ color: 0xb36d3a, metalness: 0.9, roughness: 0.34, side: THREE.DoubleSide, envMapIntensity: 0.55 });
  const plat = new THREE.MeshStandardMaterial({ color: 0xa9aeb5, metalness: 1, roughness: 0.28, side: THREE.DoubleSide, envMapIntensity: 0.5 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x14171c, metalness: 0.5, roughness: 0.6, side: THREE.DoubleSide });
  const wall = new THREE.MeshStandardMaterial({ color: 0x1a1e24, metalness: 0.6, roughness: 0.55, side: THREE.DoubleSide, envMapIntensity: 0.3 });
  const ceramic = new THREE.MeshStandardMaterial({ color: 0xbdb7ab, metalness: 0, roughness: 0.6, side: THREE.DoubleSide, envMapIntensity: 0.35 });
  const piezo = new THREE.MeshStandardMaterial({ color: 0xa8853c, metalness: 0.5, roughness: 0.55, side: THREE.DoubleSide, envMapIntensity: 0.3 });
  const sil = new THREE.MeshStandardMaterial({ color: 0x8792a0, metalness: 0.9, roughness: 0.45, envMapIntensity: 0.7 });
  const wafer = new THREE.MeshStandardMaterial({ color: 0x2c333e, metalness: 0.9, roughness: 0.5, envMapIntensity: 0.6 });
  const mirror = new THREE.MeshStandardMaterial({ color: 0x6d7682, metalness: 1, roughness: 0.42, envMapIntensity: 0.6 });
  const pzt = new THREE.MeshStandardMaterial({ color: 0x7d786f, metalness: 0.1, roughness: 0.6, side: THREE.DoubleSide, envMapIntensity: 0.35 });
  // granite: a speckled dark stone
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d'); x.fillStyle = '#4a4e55'; x.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 1400; i++) { x.fillStyle = ['#2b2e33', '#6b7078', '#3a3d43', '#888d95'][i % 4]; x.fillRect(Math.random() * 128, Math.random() * 128, 1 + Math.random() * 2, 1 + Math.random() * 2); }
  const gt = new THREE.CanvasTexture(c); gt.colorSpace = THREE.SRGBColorSpace; gt.wrapS = gt.wrapT = THREE.RepeatWrapping; gt.repeat.set(3, 2);
  const granite = new THREE.MeshStandardMaterial({ color: 0x8d9299, map: gt, metalness: 0.15, roughness: 0.5, envMapIntensity: 0.35 });
  const glass = new THREE.MeshBasicMaterial({ color: 0x9fdcff, transparent: true, opacity: 0.022, depthWrite: false, side: THREE.DoubleSide });
  const lens = new THREE.MeshBasicMaterial({ color: 0x9fdcff, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide });
  return { iron, cut, copper, plat, dark, wall, ceramic, piezo, sil, wafer, mirror, pzt, granite, glass, lens };
}
function halfSolid(pts, mat, capMat, seg = 56) {
  const g = new THREE.Group(), v = pts.map((p) => new THREE.Vector2(p[0], p[1]));
  v.push(v[0].clone());
  g.add(new THREE.Mesh(new THREE.LatheGeometry(v, seg, Math.PI / 2, Math.PI), mat));
  const cg = new THREE.ShapeGeometry(new THREE.Shape(pts.map((p) => new THREE.Vector2(p[0], p[1]))));
  const c1 = new THREE.Mesh(cg, capMat), c2 = new THREE.Mesh(cg, capMat);
  c2.scale.x = -1;
  g.add(c1, c2);
  return g;
}
const rectPts = (r0, r1, y0, y1) => [[r0, y0], [r1, y0], [r1, y1], [r0, y1]];
const box = (parent, w, h, d, x, y, z, mat) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); parent.add(m); return m; };
const cyl = (parent, rt, rb, h, x, y, z, mat, seg = 24) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat); m.position.set(x, y, z); parent.add(m); return m; };
// stretch a unit cylinder (axis y) from a to b with radius r
function span(mesh, a, b, r) {
  _d.subVectors(b, a);
  const len = _d.length() || 1e-6;
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(UP, _d.divideScalar(len));
  mesh.scale.set(r, len, r);
}

// ------------------------------------------------------------------ laser beam shader (a soft-edged glowing rod)
const BEAM_VS = `varying vec3 vN; varying vec3 vV; varying float vS;
void main(){ vec4 mv=modelViewMatrix*vec4(position,1.0); vN=normalize(normalMatrix*normal); vV=normalize(-mv.xyz); vS=(modelMatrix*vec4(position,1.0)).y; gl_Position=projectionMatrix*mv; }`;
const BEAM_FS = `uniform vec3 uColor; uniform float uOpacity; uniform float uTime; varying vec3 vN; varying vec3 vV; varying float vS;
void main(){ float f=abs(dot(normalize(vN),normalize(vV))); float a=uOpacity*(0.08+0.92*pow(f,2.2)); a*=0.86+0.14*sin(vS*40.0+uTime*8.0); gl_FragColor=vec4(uColor,a); }`;
const beamMat = () => new THREE.ShaderMaterial({ vertexShader: BEAM_VS, fragmentShader: BEAM_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uColor: { value: new THREE.Color(0xff3524) }, uOpacity: { value: 0.5 }, uTime: { value: 0 } } });

export class Scene3D {
  constructor(canvas, labelLayer) {
    this.canvas = canvas; this.labelLayer = labelLayer; this.onLabel = null;
    const R = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }));
    R.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = 0.95;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x050608);
    this.camera = new THREE.PerspectiveCamera(34, 1, 0.1, 200);
    this.home = { pos: new THREE.Vector3(11.2, 6.5, 19.8), target: new THREE.Vector3(0.5, 1.8, 0) };
    this.camera.position.copy(this.home.pos);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.copy(this.home.target);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.07; this.controls.minDistance = 1.2; this.controls.maxDistance = 45; this.controls.autoRotateSpeed = 0.6;
    const pm = new THREE.PMREMGenerator(R);
    this.scene.environment = pm.fromScene(new RoomEnvironment(R), 0.04).texture;
    this.scene.add(new THREE.AmbientLight(0x8899aa, 0.3));
    const key = new THREE.DirectionalLight(0xffffff, 1.0); key.position.set(6, 9, 8); this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x6fd6ff, 0.6); rim.position.set(-6, 2, -5); this.scene.add(rim);
    this.spotLight = new THREE.PointLight(0xff3a2a, 0.8, 2.2, 2); this.scene.add(this.spotLight);
    this.composer = new EffectComposer(R);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.8, 0.5, 0.5);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.M = makeMaterials();
    // sw sweep phase (cycles), ph oscillation phase, ps force-curve phase; sx/sz scan offset, sy probe height, hs surface height,
    // g gap of the unbent tip above the surface, amp flexural and tw torsional amplitude, th static twist, bn force-curve stroke, hy head lift
    this.anim = { sw: 0, ph: 0, ps: 0, sx: 0, sz: 0, sy: Y.spec + 0.12, hs: 0, g: 0.12, amp: 0, tw: 0, th: 0, bn: 0, lift: 0, hy: WD, d: 0 };
    this.build();
    this.buildLabels();
    this.time = 0; this.tour = null; this.W = 1; this.H = 1; this._v = new THREE.Vector3();
    canvas.addEventListener('pointerdown', () => { if (this.tour) this.stopTour(); });
  }

  build() {
    const M = this.M, S = this.scene, col = new THREE.Group(), head = (this.head = new THREE.Group()), scan = (this.scan = new THREE.Group());
    S.add(col); col.add(head); head.add(scan);
    // vibration isolation: a steel frame on four pneumatic legs (air springs) carrying the table top, and the granite block on it
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      cyl(col, 0.34, 0.38, 1.0, sx * 2.95, Y.floor + 0.5, sz * 1.95, M.iron);
      cyl(col, 0.4, 0.4, 0.14, sx * 2.95, Y.floor + 1.07, sz * 1.95, M.dark);  // air-spring diaphragm
      cyl(col, 0.26, 0.26, 0.12, sx * 2.95, Y.floor + 1.2, sz * 1.95, M.plat); // its piston
    }
    for (const s of [-1, 1]) { box(col, 5.9, 0.14, 0.14, 0, Y.floor + 0.35, s * 1.95, M.dark); box(col, 0.14, 0.14, 3.9, s * 2.95, Y.floor + 0.35, 0, M.dark); }
    box(col, 7.0, 0.34, 5.0, 0, Y.table - 0.17, 0, M.iron);
    box(col, 6.0, Y.granite - Y.table, 4.2, 0, (Y.granite + Y.table) / 2, 0, M.granite);
    // bridge over the stage, with the Z slide (rail plate, guide rails, motor) on its front
    for (const s of [-1, 1]) box(col, 0.7, 5.0, 0.9, s * 2.45, Y.granite + 2.5, -1.6, M.iron);
    box(col, 5.6, 1.0, 0.9, 0, Y.bridge, -1.6, M.iron);
    box(col, 1.7, 3.6, 0.1, 0, 3.7, -1.25, M.plat); box(col, 1.7, 1.0, 0.12, 0, Y.bridge, -1.2, M.plat);
    for (const s of [-1, 1]) box(col, 0.1, 3.6, 0.08, s * 0.6, 3.7, -1.17, M.cut);
    cyl(col, 0.17, 0.17, 0.5, 0, 5.75, -1.25, M.dark);
    // motorised XY stage, vacuum chuck and the wafer on it
    box(col, 3.6, 0.2, 3.4, 0, Y.granite + 0.1, 0, M.iron);
    box(col, 3.0, 0.2, 3.0, 0, Y.granite + 0.3, 0, M.wall);
    cyl(col, 0.13, 0.13, 0.6, 2.1, Y.granite + 0.1, 1.2, M.dark, 16).rotation.z = Math.PI / 2;
    cyl(col, 0.13, 0.13, 0.6, 1.0, Y.granite + 0.3, 1.8, M.dark, 16).rotation.x = Math.PI / 2;
    cyl(col, 1.3, 1.3, 0.17, 0, Y.chuck - 0.085, 0, M.cut, 56);
    cyl(col, 1.2, 1.2, Y.spec - Y.chuck, 0, (Y.spec + Y.chuck) / 2, 0, M.wafer, 64);
    // the scanned area, magnified: a square patch carrying the live image, its outline and the current scan line
    const pc = document.createElement('canvas'); pc.width = pc.height = 64;
    const px = pc.getContext('2d'); px.fillStyle = '#1b2530'; px.fillRect(0, 0, 64, 64); px.strokeStyle = '#33485a';
    for (let i = 0; i <= 64; i += 8) { px.beginPath(); px.moveTo(i, 0); px.lineTo(i, 64); px.moveTo(0, i); px.lineTo(64, i); px.stroke(); }
    this.specTex = new THREE.CanvasTexture(pc); this.specTex.colorSpace = THREE.SRGBColorSpace;
    this.specPatch = new THREE.Mesh(new THREE.PlaneGeometry(2 * SC, 2 * SC), new THREE.MeshBasicMaterial({ map: this.specTex, color: 0x999999, toneMapped: false }));
    this.specPatch.rotation.x = -Math.PI / 2; this.specPatch.position.y = Y.spec + 0.004; col.add(this.specPatch);
    const frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(2 * SC + 0.05, 2 * SC + 0.05)), new THREE.LineBasicMaterial({ color: 0x6fd6ff, transparent: true, opacity: 0.6 }));
    frame.rotation.x = -Math.PI / 2; frame.position.y = Y.spec + 0.006; col.add(frame);
    this.scanLine = new THREE.Mesh(new THREE.PlaneGeometry(2 * SC, 0.012), new THREE.MeshBasicMaterial({ color: 0x6fd6ff, transparent: true, opacity: 0.7, depthWrite: false }));
    this.scanLine.rotation.x = -Math.PI / 2; this.scanLine.position.y = Y.spec + 0.008; col.add(this.scanLine);

    // ---- scan head, hanging from the Z stage: back wall, left wall, a stub of the right wall and the top (front and right cut away)
    const wallCut = [M.wall, M.wall, M.wall, M.wall, M.cut, M.wall];
    box(head, 2.08, 2.8, 0.08, 0, 3.0, -0.9, M.wall);
    box(head, 0.08, 2.8, 0.9, -1.0, 3.0, -0.45, wallCut); box(head, 0.08, 2.8, 0.3, 1.0, 3.0, -0.75, wallCut);
    box(head, 2.08, 0.08, 0.94, 0, Y.headTop, -0.45, wallCut);
    box(head, 1.5, 1.5, 0.3, 0, 3.3, -1.07, M.iron); // Z-stage carriage
    // XY scanner: a flexure frame with its piezo stacks; the beams and the microscope look through its bore
    head.add(halfSolid([[0.6, 1.6], [0.9, 1.6], [0.9, 2.3], [0.6, 2.3], [0.6, 2.2], [0.82, 2.2], [0.82, 1.7], [0.6, 1.7]], M.iron, M.cut));
    head.add(halfSolid(rectPts(0.63, 0.8, 1.73, 2.17), M.piezo, M.piezo));
    // laser diode (top rear, above the chip end of the lever), aimed at the back of the cantilever
    const ld = new THREE.Group(); ld.position.copy(L0); ld.rotation.z = 0.082; head.add(ld);
    cyl(ld, 0.09, 0.09, 0.34, 0, 0.2, 0, M.plat, 20); cyl(ld, 0.05, 0.075, 0.06, 0, 0.01, 0, M.copper, 16);
    box(head, 0.3, 0.1, 0.3, -0.45, Y.headTop - 0.09, 0, M.iron);
    this.ldGlow = this.sprite(0xff4030, 0.2); this.ldGlow.position.copy(L0); head.add(this.ldGlow);
    // on-axis optical microscope: objective, tube and camera
    head.add(halfSolid(rectPts(0.1, 0.18, 3.2, 5.05), M.dark, M.cut, 32));
    head.add(halfSolid([[0.06, 2.95], [0.11, 2.95], [0.2, 3.2], [0.06, 3.2]], M.iron, M.cut, 32));
    const ol = new THREE.Mesh(new THREE.CircleGeometry(0.06, 24), M.lens); ol.rotation.x = -Math.PI / 2; ol.position.y = 2.97; head.add(ol);
    box(head, 0.56, 0.46, 0.5, 0, Y.cam, -0.1, M.iron);
    // tilt mirror: turns the reflected beam towards the photodetector on the back wall
    const mir = box(head, 0.28, 0.02, 0.28, M0.x, M0.y, M0.z, M.mirror); mir.quaternion.setFromUnitVectors(UP, _d.set(-0.193, -0.981, -1).normalize());
    box(head, 0.04, 0.82, 0.04, 0.7, 3.96, -0.06, M.dark);
    // four-quadrant photodetector facing the viewer, with the laser spot on it
    const pd = (this.pd = new THREE.Group()); pd.position.copy(PD); head.add(pd);
    box(pd, 0.6, 0.6, 0.05, 0, 0, -0.03, M.dark);
    this.pdQ = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([qx, qy]) => {
      const mat = new THREE.MeshStandardMaterial({ color: 0x2c3440, metalness: 0.6, roughness: 0.35, emissive: 0xff3a2a, emissiveIntensity: 0 });
      const q = new THREE.Mesh(new THREE.PlaneGeometry(0.23, 0.23), mat); q.position.set(qx * 0.122, qy * 0.122, 0); pd.add(q);
      return { mat, qx, qy };
    });
    this.pdSpot = this.sprite(0xff5a48, 0.2); this.pdSpot.position.z = 0.02; pd.add(this.pdSpot);
    // application module (current amplifier / capacitance sensor) for the electrical modes, with its bias and sense leads
    const am = (this.appMod = new THREE.Group()); am.position.set(1.22, 2.15, -0.7); head.add(am);
    box(am, 0.36, 0.5, 0.4, 0, 0, 0, M.iron); box(am, 0.2, 0.06, 0.2, 0, -0.28, 0, M.copper);
    this.wireMat = new THREE.MeshBasicMaterial({ color: 0xffb45e });
    const al = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), this.wireMat); al.position.set(0.1, 0.17, 0.21); am.add(al);
    const wc = new THREE.CatmullRomCurve3([[1.3, -0.02, 0.2], [1.75, 0.15, 0.1], [1.7, 1.0, -0.4], [1.3, 1.9, -0.7]].map((p) => new THREE.Vector3(...p)));
    this.wire = new THREE.Mesh(new THREE.TubeGeometry(wc, 32, 0.01, 6, false), this.wireMat); col.add(this.wire);
    this.sense = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 6, 1, true), this.wireMat); this.sense.frustumCulled = false; head.add(this.sense);
    this.tipGlow = this.sprite(0xffb45e, 0.22); head.add(this.tipGlow);

    // ---- what the scanner moves: Z piezo tube, probe holder, dither piezo, chip, cantilever and tip (origin = the resting apex)
    scan.add(halfSolid(rectPts(0.46, 0.54, 1.25, 1.8), M.pzt, M.pzt, 40));
    for (const y of [1.36, 1.6]) scan.add(halfSolid(rectPts(0.54, 0.552, y, y + 0.12), M.copper, M.copper, 40)); // electrodes
    scan.add(halfSolid(rectPts(0.46, 0.8, 1.1, 1.25), M.iron, M.cut, 40));
    box(scan, 0.75, 0.15, 0.5, -0.85, 1.175, 0, M.iron);
    box(scan, 0.34, 0.5, 0.42, -1.0, 0.86, 0, M.iron);
    const lg = new THREE.Group(); lg.position.set(RX, RY, 0); lg.rotation.z = -LV.a; scan.add(lg); // the lever's frame: x along it, root at 0
    box(lg, 0.5, 0.26, 0.42, -0.32, 0.3, 0, M.iron);                 // holder wedge (sets the mount angle)
    box(lg, 0.4, 0.05, 0.3, -0.32, 0.145, 0, M.piezo);               // dither piezo
    box(lg, 0.6, 0.12, 0.38, -0.28, 0.06 - LV.t / 2, 0, M.sil);      // probe chip
    const geo = new THREE.BoxGeometry(LV.L, LV.t, LV.w, 16, 1, 1); geo.translate(LV.L / 2, 0, 0);
    this.lever = new THREE.Mesh(geo, M.sil); this.lever.frustumCulled = false; lg.add(this.lever);
    this.lev0 = geo.attributes.position.array.slice();
    this.tipG = new THREE.Group(); lg.add(this.tipG);
    this.tipMat = new THREE.MeshStandardMaterial({ color: 0x8792a0, metalness: 0.9, roughness: 0.25, emissive: 0x5f7dff, emissiveIntensity: 0, envMapIntensity: 0.8 });
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.055, LV.tip, 4), this.tipMat); tip.rotation.x = Math.PI; tip.position.y = -LV.t / 2 - LV.tip / 2; this.tipG.add(tip);

    // ---- optical lever: diode -> lever, lever -> mirror, mirror -> photodetector
    this.beams = new THREE.Group(); head.add(this.beams);
    this.beamIn = beamMat(); this.beamOut = beamMat();
    const seg = (rt, rb, mat) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, 1, 18, 1, true), mat); m.frustumCulled = false; this.beams.add(m); return m; };
    this.bIn = seg(1.7, 0.6, this.beamIn); this.bOut = seg(1.3, 0.6, this.beamOut); this.bPd = seg(1.3, 1.3, this.beamOut);
    this.levSpot = this.sprite(0xff5a48, 0.16); this.beams.add(this.levSpot);

    // ---- acoustic hood: a glass-like enclosure standing on the table
    this.hood = new THREE.Group(); this.hood.position.y = Y.table + 3.75; col.add(this.hood);
    const hg = new THREE.BoxGeometry(6.6, 7.5, 4.7);
    this.hood.add(new THREE.Mesh(hg, M.glass), new THREE.LineSegments(new THREE.EdgesGeometry(hg), new THREE.LineBasicMaterial({ color: 0x6fd6ff, transparent: true, opacity: 0.22 })));
    // ---- controller beside the table, with status LEDs (power, scan, warning) and its cable
    const ctl = (this.ctl = new THREE.Group()); ctl.position.set(4.5, Y.floor + 1.1, -0.4); col.add(ctl);
    box(ctl, 1.3, 2.2, 2.0, 0, 0, 0, M.wall); box(ctl, 1.1, 0.5, 0.04, 0, 0.65, 1.01, M.dark);
    for (let i = 0; i < 5; i++) box(ctl, 1.0, 0.03, 0.03, 0, -0.1 - i * 0.14, 1.01, M.dark);
    this.leds = [0x3d9bff, 0x10221a, 0x2a2010].map((c, i) => { const l = new THREE.Mesh(new THREE.CircleGeometry(0.05, 16), new THREE.MeshBasicMaterial({ color: c })); l.position.set(-0.36 + i * 0.2, 0.65, 1.035); ctl.add(l); return l.material; });
    const cc = new THREE.CatmullRomCurve3([[4.05, -2.1, -1.4], [3.6, -2.65, -1.5], [3.1, -2.5, -1.6], [2.8, -1.6, -1.7]].map((p) => new THREE.Vector3(...p)));
    col.add(new THREE.Mesh(new THREE.TubeGeometry(cc, 24, 0.05, 8, false), M.dark));
    this.floorDisk = new THREE.Mesh(new THREE.CircleGeometry(14, 64), new THREE.MeshStandardMaterial({ color: 0x07080a, metalness: 0.4, roughness: 0.75 }));
    this.floorDisk.rotation.x = -Math.PI / 2; this.floorDisk.position.y = Y.floor - 0.01; S.add(this.floorDisk);
  }
  sprite(color, scale) {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.25, 'rgba(255,255,255,0.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, 64, 64);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    s.scale.setScalar(scale);
    return s;
  }
  buildLabels() {
    // [text (= the component key), position written into v, side, modes it shows in, extra condition]
    const A = this.anim;
    const L = [
      ['Laser diode', (v) => v.set(L0.x - 0.1, L0.y + 0.25 + A.hy, 0), 'left'],
      ['Photodetector', (v) => v.set(PD.x + 0.3, PD.y + 0.12 + A.hy, PD.z)],
      ['Optical microscope', (v) => v.set(0.28, Y.cam + A.hy, 0.15)],
      ['Piezo scanner', (v) => v.set(-0.9, Y.scanner + A.hy, 0), 'left'],
      ['Probe holder', (v) => v.set(A.sx - 1.22, A.sy + A.hy + 1.15, A.sz + 0.25), 'left'],
      ['Cantilever & tip', (v) => v.set(A.sx - 0.3, A.sy + A.hy + 0.27, A.sz + 0.06), 'left'],
      ['Application module', (v) => v.set(1.4, 2.25 + A.hy, -0.5), null, AMPMOD],
      ['Specimen', (v) => v.set(0.75, Y.spec, 0.85)],
      ['Sample chuck & stage', (v) => v.set(1.5, Y.granite + 0.4, 1.5)],
      ['Z stage & bridge', (v) => v.set(-0.85, Y.bridge + 0.2, -1.15), 'left'],
      ['Vibration isolation', (v) => v.set(-2.95, Y.floor + 1.1, 2.35), 'left'],
      ['Acoustic hood', (v) => v.set(3.3, 3.2, 2.35), null, null, (S) => S.showHood],
      ['Controller', (v) => v.set(4.75, Y.floor + 2.2, 0.6)],
    ];
    this.labels = L.map(([text, pos, side, modes, when]) => {
      const el = document.createElement('div');
      el.className = 'lbl' + (side === 'left' ? ' left' : '');
      el.innerHTML = `<i></i><span role="button" tabindex="0">${text}</span>`;
      const open = (e) => { e.stopPropagation(); this.onLabel?.(text, el); };
      el.querySelector('span').addEventListener('click', open);
      el.querySelector('span').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); });
      this.labelLayer.appendChild(el);
      return { el, pos, modes, when };
    });
  }
  resize(w, h, off = {}) {
    this.W = w; this.H = h;
    this.renderer.setSize(w, h, false); this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.setViewOffset(w, h, -((off.left ?? 0) - (off.right ?? 0)) / 2, -((off.top ?? 0) - (off.bottom ?? 0)) / 2, w, h);
    this.camera.updateProjectionMatrix();
  }

  update(dt, S, sim) {
    this.time += dt;
    const A = this.anim, k = Math.min(1, dt * 3), kq = Math.min(1, dt * 12), kx = Math.min(1, dt * 40), m = S.mode, edu = S.clarity !== 'real';
    const sp = S.paused ? 0 : S.speed ?? 1, fl = sim.flags ?? {};
    const eng = m !== 'setup' && fl.engaged !== false, fam = eng ? fbOf(S) : null, elec = ELEC.includes(m);
    // clocks: the raster sweep (a visual rate, not real time), the lever's oscillation and the slow force-curve cycle
    if (eng) A.sw += dt * sp * clamp(1.1 * Math.pow(S.rate || 1, 0.35), 0.4, 3);
    A.ph += dt * sp * TAU * 9; A.ps += dt * sp * TAU * (fam === 'fv' ? 0.7 : 1.5);
    const c = A.sw % 1, trace = c < 0.5, lifted = eng && LIFT.includes(m) && (Math.floor(A.sw) & 1) === 1; // lift modes: every second pass is flown above the surface
    let u = trace ? 2 * c : 2 - 2 * c, v = sim.raster ?? 0.5;
    if (fam === 'fv' && sim.fvAt) { const N = S.fvN || 32; u = (sim.fvAt[0] + 0.5) / N; v = (sim.fvAt[1] + 0.5) / N; }
    if (m === 'setup') u = v = 0.5;
    // surface height under the tip, from the last scanned line (normalised to a small visual range)
    let hs = 0;
    const sc = sim.scope, ha = sc?.h?.[trace ? 0 : 1] ?? sc?.h?.[0];
    if (eng && fam !== 'fv' && ha?.length) {
      if (sc !== this._sc) { this._sc = sc; let lo = Infinity, hi = -Infinity; for (let i = 0; i < ha.length; i++) { const h = ha[i]; if (h < lo) lo = h; if (h > hi) hi = h; } this._lo = lo; this._hi = hi; }
      const h = ha[Math.min(ha.length - 1, Math.round(clamp(u, 0, 1) * (ha.length - 1)))], rng = Math.max(this._hi - this._lo, 4);
      if (h === h && rng < Infinity) hs = clamp((h - (this._lo + this._hi) / 2) / rng, -0.5, 0.5) * 0.07;
    }
    // what the lever does in this mode: gap of the unbent tip (negative = pressed on), flexural amplitude, twist, force-curve stroke
    let g0 = 0.12, amp = 0, tw = 0, th0 = 0, bn = 0;
    if (fam === 'contact') { g0 = -(0.03 + 0.012 * clamp((S.setF ?? 2) / 4, 0, 2)); if (m === 'lfm') th0 = trace ? 0.2 : -0.2; }
    else if (fam === 'tap') { amp = (0.018 + 0.05 * clamp((S.a0 ?? 50) / 100, 0, 1.2)) * (edu ? 1 : 0.6) * (lifted ? 0.5 : 1); g0 = amp * 0.85; if (m === 'harmonix') tw = 0.14; }
    else if (fam === 'pft' || fam === 'fv') { bn = 0.1; g0 = 0.065; }
    else if (fam === 'tr') { g0 = 0.012; tw = 0.28; }
    A.g = lerp(A.g, g0, k); A.amp = lerp(A.amp, amp, k); A.tw = lerp(A.tw, tw, k); A.bn = lerp(A.bn, bn, k); A.th = lerp(A.th, th0, kq);
    A.lift = lerp(A.lift, lifted ? clamp(0.05 + 0.0012 * (S.lift ?? 50), 0.05, 0.16) : 0, kq);
    A.hs = lerp(A.hs, hs, kq); A.hy = lerp(A.hy, eng ? 0 : WD, k);
    A.sx = lerp(A.sx, (u - 0.5) * 2 * SC, fam === 'fv' || !eng ? kq : kx); A.sz = lerp(A.sz, (v - 0.5) * 2 * SC, kq);
    const g = A.g + A.lift + A.bn * Math.cos(A.ps);
    let d = Math.max(A.amp * Math.sin(A.ph), -g / CA);                              // apex deflection: the surface stops the tip
    if (A.bn > 0.01 && g > 0 && g < 0.035 && Math.sin(A.ps) < 0) d = -g / CA;        // adhesion holds it on the way up, then it snaps off
    const th = A.th + A.tw * Math.sin(A.ph * (m === 'harmonix' ? 3 : 1)), de = d / BT;
    A.d = d; A.sy = Y.spec + A.hs + g;
    this.head.position.y = A.hy;
    this.scan.position.set(A.sx, A.sy, A.sz);
    // bend and twist the cantilever; the tip rides on its end
    const pa = this.lever.geometry.attributes.position, p = pa.array, p0 = this.lev0;
    for (let i = 0; i < p.length; i += 3) { const s = p0[i] / LV.L; p[i + 1] = p0[i + 1] + de * bend(s) + p0[i + 2] * th * s; }
    pa.needsUpdate = true;
    this.tipG.position.set(LV.at, d, 0); this.tipG.rotation.set(-th * ST, 0, (de * (3 * ST - 1.5 * ST * ST)) / LV.L);
    const mag = m === 'mfm' || sim.probe?.coat === 'CoCr';
    this.tipMat.emissiveIntensity = lerp(this.tipMat.emissiveIntensity, mag ? 0.9 : 0, k);

    // optical lever (head coordinates): where the laser lands on the lever, the mirror, the spot on the photodetector
    const op = sim.optics, laser = S.laserOn !== false && !(lifted && S.darkLift), show = laser && S.showLaser !== false;
    const sum = laser ? clamp(op?.sum ?? 1, 0, 1) : 0;
    const sl = clamp(0.86 + 0.22 * (op?.lx ?? 0), 0.3, 1.25), zo = 0.14 * (op?.ly ?? 0), on = sl <= 1 && Math.abs(zo) <= LV.w / 2;
    const lx = sl * LV.L, ly = de * bend(Math.min(1, sl)) + LV.t / 2;
    _p.set(A.sx + RX + lx * CA + ly * SA, A.sy + RY - lx * SA + ly * CA, A.sz + zo);
    if (on) _e.copy(_p); else _e.subVectors(_p, L0).multiplyScalar((Y.spec - A.hy - L0.y) / (_p.y - L0.y)).add(L0); // missed the lever: on to the sample
    const pu = clamp((op?.horz ?? 0) * 0.02 + th * 0.35, -0.26, 0.26), pv = clamp((op?.vert ?? 0) * 0.02 + d * 2.2, -0.26, 0.26);
    _m.set(M0.x + d * 0.7, M0.y - d * 0.14, 0); _q.set(PD.x + pu, PD.y + pv, PD.z + 0.03);
    const rb = edu ? 0.022 : 0.016, bo = edu ? 0.6 : 0.42, back = on && sum > 0.03;
    this.beams.visible = show;
    this.bOut.visible = this.bPd.visible = back;
    span(this.bIn, _e, L0, rb);
    if (back) { span(this.bOut, _p, _m, rb); span(this.bPd, _m, _q, rb); }
    this.beamIn.uniforms.uOpacity.value = bo; this.beamOut.uniforms.uOpacity.value = bo * (0.15 + 0.85 * sum);
    this.beamIn.uniforms.uTime.value = this.beamOut.uniforms.uTime.value = S.paused ? 0 : this.time;
    this.levSpot.position.copy(_e);
    this.ldGlow.visible = laser;
    this.pdSpot.visible = sum > 0.03; this.pdSpot.position.set(pu, pv, 0.02); this.pdSpot.material.opacity = 0.25 + 0.75 * sum;
    for (const Q of this.pdQ) Q.mat.emissiveIntensity = 0.03 + 1.6 * sum * clamp(0.5 + (Q.qx * pu) / 0.1, 0, 1) * clamp(0.5 + (Q.qy * pv) / 0.1, 0, 1);
    this.spotLight.position.set(_e.x, _e.y + A.hy + 0.08, _e.z); this.spotLight.intensity = show ? 0.8 : 0;

    // electrical modes: application module, bias lead from the chuck, sense lead to the probe holder, a glow at the apex
    this.appMod.visible = this.wire.visible = this.sense.visible = this.tipGlow.visible = elec;
    if (elec) {
      const pulse = S.paused ? 0.6 : 0.75 + 0.25 * Math.sin(this.time * 6);
      this.wireMat.color.setRGB(pulse, 0.55 * pulse, 0.18 * pulse);
      this.wire.scale.y = 1 + A.hy / 1.9;
      span(this.sense, _s.set(1.22, 1.87, -0.7), _t.set(A.sx + 0.78, A.sy + 1.18, A.sz - 0.1), 0.009);
      this.tipGlow.position.set(A.sx, A.sy + d * CA + 0.01, A.sz); this.tipGlow.material.opacity = eng ? 0.3 + 0.5 * pulse : 0.15;
    }
    // specimen patch, scan line, hood, controller LEDs (power, scanning, warning)
    this.specPatch.material.color.setScalar(m === 'setup' ? 0.5 : 1.05);
    this.scanLine.visible = eng && fam !== 'fv'; this.scanLine.position.z = A.sz;
    this.hood.visible = !!S.showHood;
    const blink = S.paused ? 0.2 : 0.75 + 0.25 * Math.sin(this.time * 9);
    this.leds[0].color.setHex(0x3d9bff).multiplyScalar(S.paused ? 0.4 : 1);
    this.leds[1].color.setHex(eng ? 0x5fe38a : 0x1b3a26).multiplyScalar(eng ? blink : 1);
    this.leds[2].color.setHex(sim.warn ? 0xffb45e : 0x2a2010).multiplyScalar(sim.warn ? blink : 1);

    this.updateLabels(S);
    if (this.tour) this.stepTour(dt);
    this.controls.autoRotate = !!S.autoRotate && !this.tour;
    this.controls.update();
    this.bloom.strength = edu ? 0.8 : 0.6;
    this.composer.render();
  }

  updateLabels(S) {
    const v = this._v;
    for (const L of this.labels) {
      const on = S.showLabels && (!L.modes || L.modes.includes(S.mode)) && (!L.when || L.when(S));
      if (!on) { L.el.style.opacity = 0; L.el.classList.add('off'); continue; }
      L.pos(v); v.project(this.camera);
      if (v.z > 1) { L.el.style.opacity = 0; L.el.classList.add('off'); continue; }
      L.el.classList.remove('off');
      L.el.style.opacity = 1;
      L.el.style.transform = `translate(${(v.x * 0.5 + 0.5) * this.W}px, ${(-v.y * 0.5 + 0.5) * this.H}px)`;
    }
  }
  startTour(stops, onStop) { this.tour = { stops, i: -1, t: 0, onStop }; this.nextStop(); }
  nextStop() {
    const T = this.tour;
    T.i++;
    if (T.i >= T.stops.length) { this.stopTour(); return; }
    const s = T.stops[T.i];
    T.from = { pos: this.camera.position.clone(), target: this.controls.target.clone() };
    T.to = { pos: new THREE.Vector3(...s.pos), target: new THREE.Vector3(...(s.target ?? [0, s.y, 0])) };
    T.t = 0;
    T.onStop?.(s, T.i, T.stops.length);
  }
  stepTour(dt) {
    const T = this.tour, s = T.stops[T.i];
    T.t += dt;
    const f = Math.min(1, T.t / 1.6), e = f < 0.5 ? 4 * f * f * f : 1 - Math.pow(-2 * f + 2, 3) / 2;
    this.camera.position.lerpVectors(T.from.pos, T.to.pos, e);
    this.controls.target.lerpVectors(T.from.target, T.to.target, e);
    if (T.t > (s.dur ?? 5.5)) this.nextStop();
  }
  stopTour() { const cb = this.tour?.onStop; this.tour = null; cb?.(null); }
  resetView() { this.stopTour(); this.camera.position.copy(this.home.pos); this.controls.target.copy(this.home.target); }
}
