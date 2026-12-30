// Monkey Canopy: the game itself, on top of engine/ and gorilla-locomotion/.
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Engine } from '../engine/Engine.js';
import { Net, cleanName, cleanCode } from '../engine/Net.js';
import { Player, Vec3 } from '../gorilla-locomotion/index.js';
import { buildMap, SPAWN, BOARD, SUN } from './MapData.js';
import { mapView, textPanel } from './MapView.js';
import { MonkeyFactory, fingertip, GRIP_TO_HAND } from './Monkey.js';
import { Computer } from './Computer.js';
import { ComputerOS, snapDegrees } from './ComputerOS.js';
import { Others } from './Others.js';
import { Voice } from '../engine/Voice.js';
import { TagRules, reach } from './TagRules.js';

const query = new URLSearchParams(location.search);
const STORE = 'monkey-canopy';
const THUD = { grass: [320, .5], leaf: [900, .35], bark: [520, .7], plank: [430, .8], rock: [1500, .5], ice: [2600, .4], metal: [1900, .5] };
const FORWARD_GRIP = { // flat-screen hands: fingers forward, palms down
  left: new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), Math.PI / 2).multiply(GRIP_TO_HAND.left.clone().invert()),
  right: new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), -Math.PI / 2).multiply(GRIP_TO_HAND.right.clone().invert()),
};

function loadSettings() {
  let s = {}; try { s = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* private browsing */ }
  const digit = v => Number.isInteger(v) && v >= 0 && v <= 9;
  return {
    name: s.name ? cleanName(s.name) : 'MONKEY' + Math.floor(100 + Math.random() * 900),
    color: Array.isArray(s.color) && s.color.length === 3 && s.color.every(digit) ? s.color : [0, 0, 0].map(() => Math.floor(Math.random() * 10)),
    mode: s.mode === 'tag' ? 'tag' : 'casual',
    turn: ['SNAP', 'SMOOTH', 'OFF'].includes(s.turn) ? s.turn : 'SNAP', turnAmount: digit(s.turnAmount) && s.turnAmount ? s.turnAmount : 4,
  };
}

export class Game {
  async load(engine) {
    this.engine = engine; const { scene } = engine;
    const [gltf, light] = await Promise.all([new GLTFLoader().loadAsync('assets/Monkey.glb'), fetch('assets/map-light.bin').then(r => r.ok ? r.arrayBuffer() : null)]);
    const map = buildMap(); map.world.build();
    const view = mapView(map, light && new Uint8Array(light)); scene.add(view.group); scene.fog = view.fog;
    const sun = new T.DirectionalLight('#ffd9a0', 2.6); sun.position.set(SUN.x, SUN.y, SUN.z); scene.add(sun, new T.HemisphereLight('#a9bce8', '#8a7a50', 1.9));

    this.settings = loadSettings();
    // ?broker=9000 points at a PeerJS server on this machine, for development
    const port = +query.get('broker');
    const broker = port ? { host: 'localhost', port, path: '/' } : {};
    this.net = new Net(window.Peer, { broker });
    this.voice = new Voice(window.Peer, this.net, engine.sound, { broker });
    this._setupTag();
    this.player = new Player(map.world);
    const factory = new MonkeyFactory(gltf);
    this.body = factory.create({ firstPerson: true }); this.body.root.visible = false; scene.add(this.body.root);
    this.others = new Others(scene, factory, this.net);
    this.os = new ComputerOS({ net: this.net, voice: this.voice, settings: this.settings, save: () => this.save() });
    this.computer = new Computer(this.os, side => { engine.sound.tone(660, .05, .06); engine.input.pulse(side, .5, 25); });
    scene.add(this.computer.group);
    this._board(scene); this.save();
    this.head = { position: new T.Vector3(), quaternion: new T.Quaternion() };
    this.hands = { left: { position: new T.Vector3(), quaternion: new T.Quaternion() }, right: { position: new T.Vector3(), quaternion: new T.Quaternion() } };
    this.menuTime = 0; this.view = { yaw: 0, pitch: 0, bob: 0 }; this.active = false;
  }

  save() {
    this.net.wanted = this.settings.mode; this.net.setProfile(this.settings); this.body.setColor(this.settings.color);
    try { localStorage.setItem(STORE, JSON.stringify(this.settings)); } catch { /* not remembered */ }
  }

  start(mode) {
    this.mode = mode; this.active = true; this.spawned = false; this.body.root.visible = true; this.body.bodyYaw = null;
    this.engine.camera.position.set(0, 0, 0); this.engine.camera.rotation.set(0, 0, 0);
    this.voice.start();
    if (this.net.state === 'offline') { const code = cleanCode(query.get('room')); code ? this.net.join(code) : this.net.joinPublic(); }
  }
  stop() { this.active = false; this.voice.setMic(false); this.banner.visible = false; this.body.root.visible = false; this.net.setPose(null); this.net.leave(); this.onstop?.(); }

  _spawn() {
    const p = SPAWN.position; this.spawned = true; this.turnReady = true;
    // face the forest whichever way the headset happens to point
    const f = new T.Vector3(0, 0, -1).applyQuaternion(this.engine.input.head.quaternion);
    this.player.teleport(new Vec3(p.x + (Math.random() - .5) * 2, p.y, p.z + (Math.random() - .5)), this.mode === 'vr' ? SPAWN.yaw - Math.atan2(-f.x, -f.z) : 0);
    this.view.yaw = SPAWN.yaw; this.view.pitch = 0;
  }

  update(dt, input) {
    const { engine } = this;
    if (!this.active) this._menuCamera(dt);
    else if (this.mode === 'vr') { if (input.ready) this._vr(dt, input); }
    else this._screen(dt, input);
    if (this.active && this.spawned) this._shared(dt, input);
    this.others.update(dt, uid => this.voice.level(uid)); this._tag(dt); this.voice.update(this.head, uid => this.others.headOf(uid)); this.computer.update(dt);
    engine.input.clicked = false;
  }

  _menuCamera(dt) {
    const { rig, camera } = this.engine, a = (this.menuTime += dt) * .05 + 2.6;
    rig.position.set(Math.sin(a) * 15, 6.2, Math.cos(a) * 15); rig.rotation.set(0, 0, 0); camera.position.set(0, 0, 0); camera.lookAt(0, 3.4, 0);
  }

  _vr(dt, input) {
    const p = this.player, { left, right } = input.hands;
    p.setTracking(input.head, left, right);
    if (!this.spawned) this._spawn();
    const x = right.stick.x, s = this.settings;
    if (s.turn === 'SMOOTH' && Math.abs(x) > .15) p.turn(x * s.turnAmount * 30 * dt);
    if (s.turn === 'SNAP') { if (Math.abs(x) > .7 && this.turnReady) { p.turn(Math.sign(x) * snapDegrees(s)); this.turnReady = false; } else if (Math.abs(x) < .4) this.turnReady = true; }
    const was = { left: p.wasLeftHandTouching, right: p.wasRightHandTouching };
    p.update(dt);
    engineRig(this.engine.rig, p);
    this._read(this.head, p.headPosition, input.head.quaternion);
    for (const side of ['left', 'right']) {
      const h = this.hands[side], old = h.position.clone(), now = side === 'left' ? p.leftHandFollower : p.rightHandFollower;
      this._read(h, now, input.hands[side].quaternion);
      const touching = p.isHandTouching(side === 'left');
      if (touching && !was[side]) this._land(side, (side === 'left' ? p.leftHandHit : p.rightHandHit)?.collider, old.distanceTo(h.position) / dt);
      this.computer.touch(side, fingertip(h.position, h.quaternion));
    }
  }
  _read(node, position, localQuat) { node.position.set(position.x, position.y, position.z); node.quaternion.setFromAxisAngle(new T.Vector3(0, 1, 0), this.player.yaw).multiply(localQuat); }

  _land(side, collider, speed) {
    const k = Math.min(1, .25 + speed * .15), [f, v] = THUD[collider?.material] ?? THUD.plank;
    this.engine.sound.thud(f, v * k, .12, side === 'left' ? -.4 : .4); this.engine.input.pulse(side, .3 + k * .5, 30);
  }

  /** Mouse and keyboard: walk and jump with the same body physics, hands just swing along. */
  _screen(dt, input) {
    const p = this.player, v = this.view, { keys, look } = input;
    if (!this.spawned) { p.setTracking({ position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } }); this._spawn(); }
    v.yaw -= look.x * .0023; v.pitch = T.MathUtils.clamp(v.pitch - look.y * .0023, -1.5, 1.5); look.x = look.y = 0;
    const on = (...k) => k.some(c => keys.has(c)) ? 1 : 0, x = on('KeyD', 'ArrowRight') - on('KeyA', 'ArrowLeft'), z = on('KeyS', 'ArrowDown') - on('KeyW', 'ArrowUp');
    p.yaw = v.yaw; const head = p.headPosition, ground = p.world.sphereCast(head, .1, new Vec3(0, -1, 0), .5);
    const wish = new Vec3(x, 0, z).normalized.rotateY(v.yaw).mul(4.6), grip = Math.min(1, dt * (ground ? 14 : 2.5));
    let vy = p.velocity.y; if (ground && ground.normal.y > .5 && vy < 1 && keys.has('Space')) { vy = 5.6; this._land('right', ground.collider, 2); }
    p.velocity = new Vec3(p.velocity.x + (wish.x - p.velocity.x) * grip, vy, p.velocity.z + (wish.z - p.velocity.z) * grip);
    p.friction = 0; p.stepBody(dt); p.friction = .6;
    engineRig(this.engine.rig, p); this.engine.camera.rotation.set(v.pitch, 0, 0, 'YXZ');
    if (input.clicked) this.computer.click(this.engine.camera.updateWorldMatrix(true, false) ?? this.engine.camera);
    this.engine.camera.getWorldQuaternion(this.head.quaternion); const h = p.headPosition; this.head.position.set(h.x, h.y, h.z);
    const speed = Math.hypot(p.velocity.x, p.velocity.z); if (ground) v.bob += speed * dt * 2.6;
    const yaw = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), v.yaw), swing = Math.min(1, speed / 4);
    for (const [side, sx] of [['left', -1], ['right', 1]]) {
      const s = Math.sin(v.bob + (sx > 0 ? Math.PI : 0)) * swing, c = Math.max(0, Math.cos(v.bob + (sx > 0 ? Math.PI : 0))) * swing;
      this.hands[side].position.set(sx * .24, -.36 + c * .16, -.3 + s * .22).applyQuaternion(yaw).add(this.head.position);
      this.hands[side].quaternion.copy(yaw).multiply(FORWARD_GRIP[side]);
    }
  }

  _shared(dt, input) {
    const y = this.head.position.y;
    if (!(y > -12) || Math.hypot(this.head.position.x, this.head.position.z) > 40) this._spawn();
    const { left, right } = this.hands, L = input.hands.left.curl, R = input.hands.right.curl, H = this.head;
    this.body.pose(H, left, right, { left: L, right: R }, dt);
    this.net.setPose([...[H, left, right].flatMap(n => n.position.toArray()), ...[H, left, right].flatMap(n => n.quaternion.toArray()), L.index, L.middle, L.thumb, R.index, R.middle, R.thumb]);
  }

  // ---------------------------------------------------------------- tag
  _setupTag() {
    this.rules = new TagRules(); this.wasIt = false; this.lastRule = ''; this.asked = new Map(); this.bannerTime = 0;
    this.banner = textPanel(.9, .16, 700, () => {}); Object.assign(this.banner.material, { transparent: true, depthTest: false, fog: false });
    this.banner.renderOrder = 10; this.banner.position.set(0, .16, -1.1); this.banner.visible = false; this.engine.camera.add(this.banner);
    // The host runs the rules, on a timer so that a hidden tab keeps the game going.
    setInterval(() => {
      const n = this.net;
      if (!n.isHost || n.state !== 'online' || n.mode !== 'tag') { this.hosting = false; return; }
      if (!this.hosting) { this.hosting = true; this.rules = new TagRules(); this.rules.adopt(n.game); }
      if (this.rules.update([n.me.uid, ...n.players.keys()], Date.now()) || !n.game) n.setGame(this.rules.state);
    }, 250);
    this.net.addEventListener('act', ({ detail: { uid, data } }) => {
      const target = data?.tag; if (!this.hosting || typeof target !== 'string') return;
      const at = u => u === this.net.me.uid ? this.net._pose : this.net.players.get(u)?.pose, a = at(uid), b = at(target);
      // the tagger's own view decides, within what network delay can explain
      if (!a || !b || Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 3.5) return;
      if (this.rules.tag(uid, target, Date.now())) { this.rules.update([this.net.me.uid, ...this.net.players.keys()], Date.now()); this.net.setGame(this.rules.state); }
    });
  }

  _tag(dt) {
    const { net, player, engine } = this, game = net.mode === 'tag' && this.active ? net.game : null, it = !!game?.it.includes(net.me.uid);
    this.body.setTagged(it);
    for (const uid of this.others.map.keys()) this.others.setTagged(uid, !!game?.it.includes(uid));
    player.maxJumpSpeed = it ? 7.5 : 6.5; player.jumpMultiplier = it ? 1.2 : 1.1; // whoever is it moves a little faster
    const rule = game?.rule ?? '';
    if (rule === 'over' && this.lastRule !== 'over') this._say('EVERYONE IS TAGGED', [523, 659, 784]);
    else if (it && (!this.wasIt || this.lastRule === 'over') && rule !== 'over') { this._say(rule === 'infection' ? 'YOU ARE INFECTED' : 'YOU ARE IT', [392, 294]); for (const s of ['left', 'right']) engine.input.pulse(s, 1, 250); }
    else if (!it && this.wasIt && rule && rule !== 'wait') this._say(this.lastRule === 'over' ? 'NEW ROUND. RUN' : 'TAGGED', [523, 784]);
    if (it !== this.wasIt || rule !== this.lastRule) { this.wasIt = it; this.lastRule = rule; this.onhud?.(); }
    if (this.banner.visible && (this.bannerTime -= dt) <= 0) this.banner.visible = false;
    if (!it || !this.spawned || (rule !== 'tag' && rule !== 'infection')) return;
    const now = performance.now(), range = this.mode === 'vr' ? .3 : .85; // flat-screen hands cannot reach out, so they get some help
    for (const uid of this.others.map.keys()) {
      const head = this.others.headOf(uid); if (!head || game.it.includes(uid) || now < (this.asked.get(uid) || 0)) continue;
      const from = this.mode === 'vr' ? [this.hands.left.position, this.hands.right.position] : [this.head.position];
      if (from.some(h => reach(h, head) < range)) { this.asked.set(uid, now + 250); net.act({ tag: uid }); }
    }
  }
  _say(text, notes) {
    this.banner.redraw((g, W, H) => { g.clearRect(0, 0, W, H); g.fillStyle = '#2b2733'; g.fillRect(0, 0, W, H); g.fillStyle = '#ffd27a'; g.font = '700 54px ui-monospace, Consolas, "Roboto Mono", monospace'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, W / 2, H / 2 + 4, W - 30); });
    this.banner.visible = true; this.bannerTime = 2.5;
    notes.forEach((f, i) => setTimeout(() => this.engine.sound.tone(f, .07, .18), i * 130));
  }
  /** One line for the flat-screen HUD. */
  get tagStatus() { const g = this.net.mode === 'tag' && this.net.game; return !g ? '' : g.rule === 'wait' ? 'Waiting for players' : g.rule === 'over' ? 'Round over' : this.wasIt ? 'You are it' : 'Run'; }

  _board(scene) {
    const m = textPanel(2.3, 1.5, 420, (g, W, H) => {
      g.fillStyle = '#3a2c33'; g.fillRect(0, 0, W, H); g.fillStyle = '#ffd27a'; g.font = '700 74px ui-monospace, Consolas, "Roboto Mono", monospace'; g.fillText('HOW TO MOVE', 50, 104);
      g.fillStyle = '#fff6e0'; g.font = '600 41px ui-monospace, Consolas, "Roboto Mono", monospace';
      ['Your arms are your legs.', '', 'WALK   push the ground back', 'JUMP   swing both arms down fast', 'CLIMB  press on both sides, pull', 'TURN   right stick', '', 'Rooms, tag, voice, color:', 'use the computer across the room.'].forEach((t, i) => g.fillText(t, 50, 184 + i * 51));
    });
    m.position.copy(BOARD.position); m.rotation.y = BOARD.yaw; scene.add(m);
  }
}
function engineRig(rig, p) { rig.position.set(p.position.x, p.position.y, p.position.z); rig.rotation.set(0, p.yaw, 0); }

// ---------------------------------------------------------------- page
const $ = id => document.getElementById(id);
async function boot() {
  const engine = new Engine($('view')), game = new Game(); window.app = { engine, game };
  await engine.run(game);
  const vr = await Engine.vrSupported(), menu = $('menu'), status = $('status');
  $('vr').disabled = !vr; $('vr').textContent = vr ? 'Enter VR' : 'No VR headset found'; $('screen').disabled = false;
  if (!vr) $('hint').textContent = isSecureContext ? 'Open this page in your headset’s browser to play in VR.' : 'VR needs an https:// address.';
  $('vr').onclick = async () => { try { await engine.startVR(); menu.hidden = true; } catch (e) { $('hint').textContent = `VR could not start: ${e.message}`; } };
  $('screen').onclick = () => { engine.startScreen(); menu.hidden = true; $('hud').hidden = false; $('view').requestPointerLock?.()?.catch?.(() => {}); };
  $('exit').onclick = () => engine.stopScreen();
  game.onstop = () => { menu.hidden = false; for (const r of document.getElementsByName('mode')) r.checked = r.value === game.settings.mode; $('hud').hidden = true; };
  const showStatus = () => { const s = game.net; status.textContent = s.state === 'online' ? `Room ${s.code} · ${s.count}/10${game.tagStatus ? ' · ' + game.tagStatus : ''}` : s.message || (s.state === 'joining' ? `Joining ${s.code}…` : 'Not in a room'); };
  game.net.addEventListener('status', showStatus); game.onhud = showStatus;
  for (const r of document.getElementsByName('mode')) { r.checked = r.value === game.settings.mode; r.onchange = () => { game.settings.mode = r.value; game.save(); }; }
  const mics = [$('mic'), $('mic2')], showMic = () => { for (const b of mics) { b.textContent = game.voice.micOn ? 'Microphone on' : 'Turn on microphone'; b.setAttribute('aria-pressed', game.voice.micOn); } };
  for (const b of mics) b.onclick = async () => { await game.voice.setMic(!game.voice.micOn); showMic(); $('hint').textContent = game.voice.error ? 'The microphone is not available. Check the permission in your browser. You can still hear others.' : ''; };
  setInterval(showMic, 500); // the in-game computer can switch it too
  addEventListener('pagehide', () => { game.net.leave(); game.voice.dispose(); });
}
boot().catch(e => { console.error(e); $('hint').textContent = `The game could not load: ${e.message}`; });
