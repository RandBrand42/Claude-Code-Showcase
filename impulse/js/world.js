/* IMPULSE - world.js : bodies, contacts and the simulation step.
   One fixed-timestep step does:
     1  narrowphase on every contact whose bodies are not both asleep (manifolds keep their impulses through feature ids)
     2  wake sleeping bodies that are touched by an awake one
     3  islands (union-find over contacts and joints), velocity integration (gravity, damping, forces)
     4  sequential impulses: warm start, N velocity iterations (joints, then per contact: friction, then normal; 2-point manifolds
        use the 2x2 block solver), restitution pass (velocity threshold), pseudo-velocity position correction ("split impulse")
        or Baumgarte bias, position integration, NGS position iterations for joints
     5  continuous collision: fast bodies are swept against static geometry (bullets against everything) by conservative advancement
     6  sleeping per island, broadphase update, new / ended pairs
   Everything is a function of the previous state: contacts are processed sorted by shape-id pair, bodies by id; no Math.random,
   no clock in the step, so the same inputs give a bit-identical world hash. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'), require('./shapes.js'), require('./tree.js'), require('./collide.js'), require('./gjk.js'), require('./joints.js'), require('./geometry.js'));
  else { const I = root.Impulse = root.Impulse || {}; I.World = factory(I.Util, I.Shapes, I.Tree, I.Collide, I.GJK, I.Joints, I.Geometry); }
})(typeof self !== 'undefined' ? self : this, function (U, S, T, C, GJK, J, G) {
  'use strict';

  const STATIC = 0, KINEMATIC = 1, DYNAMIC = 2;
  const SLOP = U.LINEAR_SLOP;
  const KEY_SHIFT = 67108864;
  const now = (typeof performance !== 'undefined' && performance.now) ? () => performance.now() : () => 0;

  // ================================================================== Body
  class Body {
    constructor(world, def) {
      def = def || {};
      this.world = world; this.id = world.nextBodyId++;
      this.type = def.type === 'static' || def.type === STATIC ? STATIC : def.type === 'kinematic' || def.type === KINEMATIC ? KINEMATIC : DYNAMIC;
      this.x = def.x || 0; this.y = def.y || 0; this.a = def.angle || 0;
      this.vx = def.vx || 0; this.vy = def.vy || 0; this.w = def.w || 0;
      this.linearDamping = def.linearDamping || 0; this.angularDamping = def.angularDamping || 0; this.gravityScale = def.gravityScale === undefined ? 1 : def.gravityScale;
      this.fixedRotation = !!def.fixedRotation; this.bullet = !!def.bullet; this.allowSleep = def.allowSleep !== false;
      this.awake = def.awake !== false; this.sleepTime = 0;
      this.shapes = []; this.joints = []; this.contacts = [];
      this.mass = 0; this.invMass = 0; this.I = 0; this.invI = 0; this.lcx = 0; this.lcy = 0; this.cx = 0; this.cy = 0;
      this.inertiaOverride = null; this.rmax = 0; this.minExtent = 0.1;
      this.fx = 0; this.fy = 0; this.torque = 0;
      this.pcx = 0; this.pcy = 0; this.pa = 0; this.pvx = 0; this.pvy = 0; this.pw = 0;
      this.idx = -1; this.island = -1;
      this.xf = { x: 0, y: 0, c: 1, s: 0 };
      this.userData = def.userData || null; this.hue = def.hue === undefined ? -1 : def.hue; this.label = def.label || '';
      this.inWorld = true;
      this.syncXf();
    }
    syncXf() {
      const c = Math.cos(this.a), s = Math.sin(this.a), xf = this.xf;
      xf.x = this.x; xf.y = this.y; xf.c = c; xf.s = s;
      this.cx = this.x + c * this.lcx - s * this.lcy; this.cy = this.y + s * this.lcx + c * this.lcy;
    }
    /** Attach a shape with optional fixture properties { density, friction, restitution, sensor, category, mask, group }. */
    attach(shape, props) {
      if (props) {
        if (props.density !== undefined) shape.density = props.density;
        if (props.friction !== undefined) shape.friction = props.friction;
        if (props.restitution !== undefined) shape.restitution = props.restitution;
        if (props.sensor !== undefined) shape.isSensor = !!props.sensor;
        if (props.category !== undefined) shape.category = props.category;
        if (props.mask !== undefined) shape.mask = props.mask;
        if (props.group !== undefined) shape.group = props.group;
        if (props.hue !== undefined) shape.hue = props.hue;
      }
      const w = this.world;
      shape.body = this; shape.id = w.nextShapeId++; w.registry.shapes.set(shape.id, shape);
      this.shapes.push(shape);
      this.resetMass();
      if (this.inWorld) w._createProxy(shape);
      return shape;
    }
    resetMass() {
      this.mass = 0; this.invMass = 0; this.I = 0; this.invI = 0;
      let mx = 0, my = 0, I0 = 0, rmax = 0, minExtent = Infinity;
      if (this.type === DYNAMIC) {
        for (const sh of this.shapes) {
          if (sh.density === 0) continue;
          const md = sh.computeMass(); this.mass += md.mass; mx += md.mass * md.cx; my += md.mass * md.cy; I0 += md.I;
        }
        if (this.mass > 0) { this.invMass = 1 / this.mass; this.lcx = mx / this.mass; this.lcy = my / this.mass; }
        else { this.mass = 1; this.invMass = 1; this.lcx = this.lcy = 0; }
        if (I0 > 0 && !this.fixedRotation) { this.I = I0 - this.mass * (this.lcx * this.lcx + this.lcy * this.lcy); if (this.I > 0) this.invI = 1 / this.I; else this.I = 0; }
        if (this.inertiaOverride !== null && !this.fixedRotation) { this.I = this.inertiaOverride; this.invI = this.I > 0 ? 1 / this.I : 0; }
      } else { this.lcx = this.lcy = 0; }
      for (const sh of this.shapes) {
        for (let i = 0; i < sh.n; i++) rmax = Math.max(rmax, Math.hypot(sh.x[i] - this.lcx, sh.y[i] - this.lcy));   // core points only: the radius does not rotate
        let ext = sh.r;
        if (sh.kind === S.POLY && sh.n >= 3) {
          let gx = 0, gy = 0; for (let i = 0; i < sh.n; i++) { gx += sh.x[i]; gy += sh.y[i]; } gx /= sh.n; gy /= sh.n;
          let m = Infinity; for (let i = 0; i < sh.n; i++) m = Math.min(m, sh.nx[i] * (gx - sh.x[i]) + sh.ny[i] * (gy - sh.y[i]));
          ext = sh.r - m;
        }
        minExtent = Math.min(minExtent, Math.max(ext, 0.02));
      }
      this.rmax = rmax; this.minExtent = isFinite(minExtent) ? minExtent : 0.1;
      this.syncXf();
    }
    setTransform(x, y, a) {
      this.x = x; this.y = y; this.a = a; this.syncXf();
      if (this.inWorld) { for (const sh of this.shapes) this.world._refreshProxy(sh); }
    }
    setType(t) {
      this.type = t === 'static' ? STATIC : t === 'kinematic' ? KINEMATIC : DYNAMIC;
      if (this.type === STATIC) { this.vx = this.vy = this.w = 0; }
      this.resetMass(); this.wake();
      if (this.inWorld) { this.world._flagRefilter(this); for (const sh of this.shapes) this.world._refreshProxy(sh); }
    }
    /** Set total mass by scaling the density of every shape (inertia follows the geometry). */
    setMass(m) {
      if (this.type !== DYNAMIC || m <= 0 || this.mass <= 0) return;
      const k = m / this.mass; for (const sh of this.shapes) sh.density *= k;
      this.inertiaOverride = this.inertiaOverride === null ? null : this.inertiaOverride * k; this.resetMass();
    }
    setInertia(I) { this.inertiaOverride = I > 0 ? I : null; this.resetMass(); }
    wake() { if (this.type !== STATIC) { this.awake = true; this.sleepTime = 0; } }
    applyForce(fx, fy, px, py) { if (this.type !== DYNAMIC) return; this.wake(); this.fx += fx; this.fy += fy; if (px !== undefined) this.torque += (px - this.cx) * fy - (py - this.cy) * fx; }
    applyTorque(t) { if (this.type !== DYNAMIC) return; this.wake(); this.torque += t; }
    applyImpulse(ix, iy, px, py) {
      if (this.type !== DYNAMIC) return; this.wake();
      this.vx += this.invMass * ix; this.vy += this.invMass * iy; if (px !== undefined) this.w += this.invI * ((px - this.cx) * iy - (py - this.cy) * ix);
    }
    getLocalPoint(wx, wy) { const dx = wx - this.x, dy = wy - this.y, c = Math.cos(this.a), s = Math.sin(this.a); return { x: c * dx + s * dy, y: -s * dx + c * dy }; }
    getLocalVector(wx, wy) { const c = Math.cos(this.a), s = Math.sin(this.a); return { x: c * wx + s * wy, y: -s * wx + c * wy }; }
    getWorldPoint(lx, ly) { const c = Math.cos(this.a), s = Math.sin(this.a); return { x: this.x + c * lx - s * ly, y: this.y + s * lx + c * ly }; }
    velocityAt(wx, wy) { return { x: this.vx - this.w * (wy - this.cy), y: this.vy + this.w * (wx - this.cx) }; }
    get kineticEnergy() { return 0.5 * this.mass * (this.vx * this.vx + this.vy * this.vy) + 0.5 * this.I * this.w * this.w; }
    get isDynamic() { return this.type === DYNAMIC; }
    get isStatic() { return this.type === STATIC; }
  }

  // ================================================================== Contact
  class Contact {
    constructor(sA, sB) {
      this.shapeA = sA; this.shapeB = sB; this.bodyA = sA.body; this.bodyB = sB.body;
      this.key = sA.id * KEY_SHIFT + sB.id; this.bpKey = 0;
      this.m = new C.Manifold(); this.fresh = new C.Manifold();
      this.touching = false; this.sensor = sA.isSensor || sB.isSensor;
      this.friction = 0; this.restitution = 0;
      this.mA = 0; this.mB = 0; this.iA = 0; this.iB = 0; this.tx = 0; this.ty = 0; this.useBlock = false;
      this.k11 = 0; this.k12 = 0; this.k22 = 0; this.i11 = 0; this.i12 = 0; this.i22 = 0;
    }
  }

  // ================================================================== World
  class World {
    constructor(opts) {
      opts = opts || {};
      this.gravity = { x: 0, y: -10 };
      if (opts.gravity) { this.gravity.x = opts.gravity.x || 0; this.gravity.y = opts.gravity.y === undefined ? -10 : opts.gravity.y; }
      this.settings = Object.assign({
        velocityIterations: 10, positionIterations: 4, jointPositionIterations: 8, warmStarting: true,
        positionCorrection: 'split',       // 'split' (pseudo-velocity split impulse), 'baumgarte' (bias velocity) or 'none'
        baumgarte: 0.2, maxCorrection: 0.2, restitutionThreshold: 1, blockSolver: true,
        ccd: true, sleeping: true, timeToSleep: 0.5, linearSleepTolerance: 0.01, angularSleepTolerance: 2 / 180 * Math.PI,
        narrowphase: 'sat',                // 'sat' (SAT + clipping) or 'gjk' (GJK / EPA normal, then clipping)
        speculativeMargin: U.SPECULATIVE_MARGIN, maxSpeed: 4000, maxRotation: 0.5 * Math.PI, substeps: 1,
      }, opts.settings || {});
      this.nextBodyId = 1; this.nextShapeId = 1; this.nextJointId = 1;
      this.bodies = []; this.joints = [];
      this.registry = { bodies: new Map(), shapes: new Map(), joints: new Map() };
      this.bp = new T.BroadPhase((a, b) => this._shouldCollide(a, b));
      this.contactMap = new Map(); this.contactList = []; this._listDirty = false;
      this.time = 0; this.stepCount = 0; this.wokeCount = 0; this._lastWoke = 0;
      this.fluids = [];
      this.onBegin = null; this.onEnd = null;
      this.stats = { bodies: 0, awake: 0, contacts: 0, touching: 0, pairs: 0, islands: 0, stepMs: 0, narrowMs: 0, solveMs: 0, ccdHits: 0, residual: 0, maxPenetration: 0, treeHeight: 0 };
      this.collectStats = false;
      this.islandCount = 0;
      this.lastCcd = [];                 // [{x, y, t}] points where CCD stopped a body this step (for the overlay)
      this.ground = this.createBody({ type: 'static' }); this.ground.label = 'ground';
      this._aabb = [0, 0, 0, 0]; this._sweepAabb = [0, 0, 0, 0];
    }

    // ------------------------------------------------------------ creation / destruction
    createBody(def) {
      const b = new Body(this, def);
      this.bodies.push(b); this.registry.bodies.set(b.id, b);
      return b;
    }
    /** Convenience: body plus shapes. shapes = [shape | { shape, density, friction, ... }]. */
    createBodyWith(def, shapes) {
      const b = this.createBody(def);
      for (const s of shapes) { if (s instanceof S.Shape) b.attach(s); else b.attach(s.shape, s); }
      return b;
    }
    destroyBody(b) {
      if (!b.inWorld) return;
      for (const j of b.joints.slice()) this.destroyJoint(j);
      for (const sh of b.shapes) this._destroyProxy(sh);
      b.inWorld = false;
      const i = this.bodies.indexOf(b); if (i >= 0) this.bodies.splice(i, 1);
      b.contacts.length = 0;
    }
    createJoint(type, bodyA, bodyB, def) {
      const A = bodyA || this.ground, B = bodyB || this.ground;
      const j = J.create(type, A, B, def || {});
      j.id = this.nextJointId++; j.world = this;
      this.joints.push(j); A.joints.push(j); if (B !== A) B.joints.push(j);
      this.registry.joints.set(j.id, j);
      // a joint may stop two bodies from colliding: drop an existing contact between them
      if (!j.collideConnected) this._dropContactsBetween(A, B);
      A.wake(); B.wake();
      return j;
    }
    destroyJoint(j) {
      const i = this.joints.indexOf(j); if (i < 0) return;
      this.joints.splice(i, 1);
      for (const b of [j.bodyA, j.bodyB]) { const k = b.joints.indexOf(j); if (k >= 0) b.joints.splice(k, 1); b.wake(); }
      j.detached = true;
    }
    _dropContactsBetween(A, B) {
      for (const c of A.contacts.slice()) if ((c.bodyA === A && c.bodyB === B) || (c.bodyA === B && c.bodyB === A)) this._removeContact(c, true);
    }
    _flagRefilter(body) {
      // after a type or filter change: re-test pairs by touching every proxy of the body
      for (const sh of body.shapes) if (sh.proxy >= 0) this.bp.touchProxy(sh.proxy);
    }

    // ------------------------------------------------------------ broadphase plumbing
    _shouldCollide(a, b) {
      const A = a.body, B = b.body;
      if (A === B) return false;
      if (A.type !== DYNAMIC && B.type !== DYNAMIC) return false;
      if (a.group === b.group && a.group !== 0) return a.group > 0;
      if ((a.mask & b.category) === 0 || (b.mask & a.category) === 0) return false;
      const js = A.joints.length < B.joints.length ? A.joints : B.joints;
      for (let i = 0; i < js.length; i++) { const j = js[i]; if (!j.collideConnected && ((j.bodyA === A && j.bodyB === B) || (j.bodyA === B && j.bodyB === A))) return false; }
      return true;
    }
    _createProxy(sh) {
      sh.computeAABB(sh.body.xf, this._aabb);
      sh.proxy = this.bp.createProxy(this._aabb, sh);
    }
    _destroyProxy(sh) {
      if (sh.proxy < 0) return;
      this.bp.destroyProxy(sh.proxy, (a, b, k) => this._pairRemoved(a, b, k));
      sh.proxy = -1;
    }
    _refreshProxy(sh) {
      if (sh.proxy < 0) return;
      sh.computeAABB(sh.body.xf, this._aabb);
      const t = this.bp.tree, m = this.bp.margin;
      t.moveProxy(sh.proxy, this._aabb[0] - m, this._aabb[1] - m, this._aabb[2] + m, this._aabb[3] + m);
      this.bp.touchProxy(sh.proxy);
    }
    _pairAdded(a, b, bpKey) {
      const sA = a.id < b.id ? a : b, sB = a.id < b.id ? b : a;
      const c = new Contact(sA, sB); c.bpKey = bpKey;
      this.contactMap.set(bpKey, c); this._listDirty = true;
      sA.body.contacts.push(c); sB.body.contacts.push(c);
    }
    _pairRemoved(a, b, bpKey) {
      const c = this.contactMap.get(bpKey); if (c) this._removeContact(c, false);
    }
    _removeContact(c, alsoPair) {
      if (this.contactMap.get(c.bpKey) !== c) return;
      this.contactMap.delete(c.bpKey); this._listDirty = true;
      if (c.touching && c.sensor) this._sensorEvent(c, false);
      for (const b of [c.bodyA, c.bodyB]) { const i = b.contacts.indexOf(c); if (i >= 0) { b.contacts[i] = b.contacts[b.contacts.length - 1]; b.contacts.pop(); } }
      if (alsoPair) { const pr = this.bp.pairs.get(c.bpKey); if (pr) { this.bp.pairs.delete(c.bpKey); this.bp.partners.get(pr[0]).delete(pr[1]); this.bp.partners.get(pr[1]).delete(pr[0]); } }
    }
    _sensorEvent(c, begin) {
      const sensor = c.shapeA.isSensor ? c.shapeA : c.shapeB, other = sensor === c.shapeA ? c.shapeB : c.shapeA;
      if (c.shapeA.isSensor && c.shapeB.isSensor) return;
      sensor.sensorCount += begin ? 1 : -1;
      if (begin && this.onBegin) this.onBegin(sensor, other); else if (!begin && this.onEnd) this.onEnd(sensor, other);
    }
    _flushPairs() { this.bp.updatePairs((a, b, k) => this._pairAdded(a, b, k), (a, b, k) => this._pairRemoved(a, b, k)); }
    _sortContacts() {
      if (!this._listDirty) return;
      this.contactList = Array.from(this.contactMap.values()); this.contactList.sort((p, q) => p.key - q.key); this._listDirty = false;
    }

    // ------------------------------------------------------------ waking
    wakeBody(b) {
      if (b.type === STATIC || b.awake) { if (b.awake) b.sleepTime = 0; return; }
      this.wokeCount++;
      const st = [b]; b.awake = true; b.sleepTime = 0;
      while (st.length) {
        const x = st.pop();
        for (const c of x.contacts) {
          if (c.m.n === 0 || c.sensor) continue;
          const o = c.bodyA === x ? c.bodyB : c.bodyA;
          if (o.type !== STATIC && !o.awake) { o.awake = true; o.sleepTime = 0; st.push(o); }
        }
        for (const j of x.joints) {
          const o = j.bodyA === x ? j.bodyB : j.bodyA;
          if (o.type !== STATIC && !o.awake) { o.awake = true; o.sleepTime = 0; st.push(o); }
        }
      }
    }

    // ------------------------------------------------------------ narrowphase
    _updateContacts() {
      this._sortContacts();
      const list = this.contactList;
      let skipped = this._skipped || (this._skipped = []);
      skipped.length = 0;
      for (let ci = 0; ci < list.length; ci++) { const c = list[ci]; if (!this._updateContact(c)) skipped.push(c); }
      // a body woken by a later contact may own contacts that were skipped as inactive earlier in the pass: update those too, until nothing wakes
      let woke = this.wokeCount;
      while (skipped.length && woke !== this._lastWoke) {
        this._lastWoke = woke;
        const rest = []; for (const c of skipped) if (!this._updateContact(c)) rest.push(c);
        skipped = rest; woke = this.wokeCount;
      }
      this._lastWoke = this.wokeCount;
    }
    /** Narrowphase for one contact. Returns false when both bodies are asleep / static (nothing was computed). */
    _updateContact(c) {
      const S_ = this.settings, A = c.bodyA, B = c.bodyB;
      const aAct = A.type !== STATIC && A.awake, bAct = B.type !== STATIC && B.awake;
      if (!aAct && !bAct) return false;
      const sA = c.shapeA, sB = c.shapeB, fresh = c.fresh, old = c.m;
      C.collide(sA, A.xf, sB, B.xf, fresh, S_.speculativeMargin, S_.narrowphase === 'gjk');
      // carry accumulated impulses across by feature id
      for (let i = 0; i < fresh.n; i++) {
        const p = fresh.pts[i]; p.nI = 0; p.tI = 0;
        for (let k = 0; k < old.n; k++) { const q = old.pts[k]; if (q.id === p.id) { p.nI = q.nI; p.tI = q.tI; break; } }
      }
      c.fresh = old; c.m = fresh;
      c.friction = Math.sqrt(sA.friction * sB.friction); c.restitution = Math.max(sA.restitution, sB.restitution);
      c.sensor = sA.isSensor || sB.isSensor;
      const touching = fresh.n > 0 && fresh.minSep() < 0;
      if (c.sensor) { if (touching !== c.touching) { c.touching = touching; this._sensorEvent(c, touching); } }
      else if (touching !== c.touching) c.touching = touching;
      if (fresh.n > 0 && !c.sensor && aAct !== bAct) { const sl = aAct ? B : A; if (sl.type === DYNAMIC) this.wakeBody(sl); }
      return true;
    }

    // ------------------------------------------------------------ the step
    /** Advance by dt. With settings.substeps = n the step is n solver passes of dt / n (more accurate joints, n times the cost). */
    step(dt) {
      if (!(dt > 0)) return;
      const t0 = now(), n = Math.max(1, this.settings.substeps | 0);
      let narrow = 0, solve = 0;
      for (let k = 0; k < n; k++) {
        const h = dt / n, a0 = now();
        this._flushPairs();
        this._updateContacts();
        const a1 = now();
        this._solve(h);
        const a2 = now();
        this._syncBroadphase();
        this.time += h;
        narrow += a1 - a0; solve += a2 - a1;
      }
      this.stepCount++;
      const st = this.stats; st.stepMs = now() - t0; st.narrowMs = narrow; st.solveMs = solve;
    }

    _solve(dt) {
      const S_ = this.settings, g = this.gravity, invDt = 1 / dt, warm = S_.warmStarting;
      // ---- awake bodies
      const bodies = this.awakeList || (this.awakeList = []); bodies.length = 0;
      for (let i = 0; i < this.bodies.length; i++) { const b = this.bodies[i]; b.idx = -1; if (b.type !== STATIC && b.awake) { b.idx = bodies.length; bodies.push(b); } }
      const nb = bodies.length;
      for (const b of this.bodies) { if (b.type === STATIC) { b.cx = b.x + b.xf.c * b.lcx - b.xf.s * b.lcy; b.cy = b.y + b.xf.s * b.lcx + b.xf.c * b.lcy; b.vx = b.vy = b.w = 0; b.island = -1; } }
      // ---- constraint lists
      const cons = this.solverContacts || (this.solverContacts = []); cons.length = 0;
      for (const c of this.contactList) {
        if (c.m.n === 0 || c.sensor) continue;
        if (c.bodyA.idx < 0 && c.bodyB.idx < 0) continue;
        cons.push(c);
      }
      const joints = this.solverJoints || (this.solverJoints = []); joints.length = 0;
      for (const j of this.joints) if (j.bodyA.idx >= 0 || j.bodyB.idx >= 0) joints.push(j);
      // ---- islands (union-find over body indices)
      const par = this._uf && this._uf.length >= nb ? this._uf : (this._uf = new Int32Array(Math.max(64, nb * 2)));
      for (let i = 0; i < nb; i++) par[i] = i;
      const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
      const union = (a, b) => { a = find(a); b = find(b); if (a !== b) { if (a < b) par[b] = a; else par[a] = b; } };
      for (const c of cons) { const a = c.bodyA.idx, b = c.bodyB.idx; if (a >= 0 && b >= 0) union(a, b); }
      for (const j of joints) { const a = j.bodyA.idx, b = j.bodyB.idx; if (a >= 0 && b >= 0) union(a, b); }
      let nIsl = 0;
      const islId = this._islId && this._islId.length >= nb ? this._islId : (this._islId = new Int32Array(Math.max(64, nb * 2)));
      for (let i = 0; i < nb; i++) { const r = find(i); if (r === i) islId[i] = nIsl++; }
      for (let i = 0; i < nb; i++) bodies[i].island = islId[find(i)];
      this.islandCount = nIsl;
      // ---- integrate velocities
      const maxSp2 = S_.maxSpeed * S_.maxSpeed, maxRot = S_.maxRotation * invDt;
      for (let i = 0; i < nb; i++) {
        const b = bodies[i];
        b.cx = b.x + b.xf.c * b.lcx - b.xf.s * b.lcy; b.cy = b.y + b.xf.s * b.lcx + b.xf.c * b.lcy;
        b.pcx = b.cx; b.pcy = b.cy; b.pa = b.a; b.pvx = b.pvy = b.pw = 0;
        if (b.type === DYNAMIC) {
          b.vx += dt * (g.x * b.gravityScale + b.invMass * b.fx); b.vy += dt * (g.y * b.gravityScale + b.invMass * b.fy); b.w += dt * b.invI * b.torque;
          const dl = 1 / (1 + dt * b.linearDamping), da = 1 / (1 + dt * b.angularDamping);
          b.vx *= dl; b.vy *= dl; b.w *= da;
        }
        b.fx = b.fy = b.torque = 0;
      }
      if (this.fluids.length) this._applyFluids(bodies, dt);
      // ---- constraints
      const t0 = now();
      for (let i = 0; i < joints.length; i++) joints[i].init(dt, warm);
      for (let i = 0; i < cons.length; i++) this._initContact(cons[i], invDt, warm, S_);
      for (let i = 0; i < joints.length; i++) if (joints[i].type === 'mouse') joints[i].bodyB.sleepTime = 0;
      const vi = S_.velocityIterations;
      for (let it = 0; it < vi; it++) {
        for (let i = 0; i < joints.length; i++) joints[i].solveVelocity(dt);
        for (let i = 0; i < cons.length; i++) this._solveContact(cons[i]);
      }
      if (this.collectStats) this._measureResidual(cons);
      // restitution
      for (let pass = 0; pass < 2; pass++) for (let i = 0; i < cons.length; i++) { const c = cons[i]; if (c.restitution > 0) this._restitution(c, S_.restitutionThreshold); }
      // clamp velocities, integrate positions
      const mode = S_.positionCorrection;
      if (mode === 'split') for (let it = 0; it < S_.positionIterations; it++) for (let i = 0; i < cons.length; i++) this._solvePseudo(cons[i], invDt, S_);
      for (let i = 0; i < nb; i++) {
        const b = bodies[i];
        let vx = b.vx, vy = b.vy, w = b.w;
        const v2 = vx * vx + vy * vy; if (v2 > maxSp2) { const k = S_.maxSpeed / Math.sqrt(v2); vx *= k; vy *= k; b.vx = vx; b.vy = vy; }
        if (w > maxRot) { w = maxRot; b.w = w; } else if (w < -maxRot) { w = -maxRot; b.w = w; }
        b.cx += (vx + b.pvx) * dt; b.cy += (vy + b.pvy) * dt; b.a += (w + b.pw) * dt;
      }
      for (let it = 0; it < S_.jointPositionIterations; it++) {
        let ok = true;
        for (let i = 0; i < joints.length; i++) if (!joints[i].solvePosition()) ok = false;
        if (ok) break;
      }
      // ---- continuous collision
      this.lastCcd.length = 0;
      if (S_.ccd) this._ccd(bodies, dt);
      // ---- commit transforms
      for (let i = 0; i < nb; i++) {
        const b = bodies[i], c = Math.cos(b.a), s = Math.sin(b.a), xf = b.xf;
        xf.c = c; xf.s = s; b.x = b.cx - (c * b.lcx - s * b.lcy); b.y = b.cy - (s * b.lcx + c * b.lcy); xf.x = b.x; xf.y = b.y;
      }
      // ---- sleeping
      if (S_.sleeping) {
        const lin2 = S_.linearSleepTolerance * S_.linearSleepTolerance, ang2 = S_.angularSleepTolerance * S_.angularSleepTolerance;
        const minT = this._minT && this._minT.length >= nIsl ? this._minT : (this._minT = new Float64Array(Math.max(64, nIsl * 2)));
        for (let i = 0; i < nIsl; i++) minT[i] = Infinity;
        for (let i = 0; i < nb; i++) {
          const b = bodies[i];
          if (!b.allowSleep || b.w * b.w > ang2 || b.vx * b.vx + b.vy * b.vy > lin2) b.sleepTime = 0; else b.sleepTime += dt;
          if (b.sleepTime < minT[b.island]) minT[b.island] = b.sleepTime;
        }
        for (let i = 0; i < nb; i++) { const b = bodies[i]; if (minT[b.island] >= S_.timeToSleep) { b.awake = false; b.vx = b.vy = b.w = 0; } }
      }
      const st = this.stats; st.bodies = this.bodies.length; st.awake = nb; st.contacts = this.contactList.length; st.pairs = this.bp.pairCount(); st.islands = nIsl;
      st.treeHeight = this.bp.tree.getHeight(); st.constraintMs = now() - t0;
    }

    // ------------------------------------------------------------ contact constraints
    _initContact(c, invDt, warm, S_) {
      const A = c.bodyA, B = c.bodyB, m = c.m, n = m.n, nx = m.nx, ny = m.ny, tx = ny, ty = -nx;
      const mA = A.invMass, mB = B.invMass, iA = A.invI, iB = B.invI;
      c.mA = mA; c.mB = mB; c.iA = iA; c.iB = iB; c.tx = tx; c.ty = ty;
      const bg = S_.positionCorrection === 'baumgarte';
      for (let k = 0; k < n; k++) {
        const p = m.pts[k];
        p.rAx = p.x - A.cx; p.rAy = p.y - A.cy; p.rBx = p.x - B.cx; p.rBy = p.y - B.cy;
        const rnA = p.rAx * ny - p.rAy * nx, rnB = p.rBx * ny - p.rBy * nx, kN = mA + mB + iA * rnA * rnA + iB * rnB * rnB;
        p.nMass = kN > 0 ? 1 / kN : 0;
        const rtA = p.rAx * ty - p.rAy * tx, rtB = p.rBx * ty - p.rBy * tx, kT = mA + mB + iA * rtA * rtA + iB * rtB * rtB;
        p.tMass = kT > 0 ? 1 / kT : 0;
        const dvx = B.vx - B.w * p.rBy - A.vx + A.w * p.rAy, dvy = B.vy + B.w * p.rBx - A.vy - A.w * p.rAx;
        p.relVel = dvx * nx + dvy * ny;
        p.bias = 0; p.rI = 0; p.pI = 0;
        if (p.sep > 0) p.bias = -p.sep * invDt;
        else if (bg) p.bias = Math.min(S_.baumgarte * invDt * Math.max(0, -p.sep - SLOP), S_.maxCorrection * invDt);
        if (!warm) { p.nI = 0; p.tI = 0; }
      }
      c.useBlock = false;
      if (n === 2 && S_.blockSolver) {
        const p1 = m.pts[0], p2 = m.pts[1];
        const rn1A = p1.rAx * ny - p1.rAy * nx, rn1B = p1.rBx * ny - p1.rBy * nx, rn2A = p2.rAx * ny - p2.rAy * nx, rn2B = p2.rBx * ny - p2.rBy * nx;
        const k11 = mA + mB + iA * rn1A * rn1A + iB * rn1B * rn1B, k22 = mA + mB + iA * rn2A * rn2A + iB * rn2B * rn2B, k12 = mA + mB + iA * rn1A * rn2A + iB * rn1B * rn2B;
        if (k11 * k11 < 1000 * (k11 * k22 - k12 * k12)) {
          c.useBlock = true; c.k11 = k11; c.k12 = k12; c.k22 = k22;
          const det = k11 * k22 - k12 * k12, id = 1 / det; c.i11 = k22 * id; c.i12 = -k12 * id; c.i22 = k11 * id;
        }
      }
      if (warm) {
        for (let k = 0; k < n; k++) {
          const p = m.pts[k], Px = p.nI * nx + p.tI * tx, Py = p.nI * ny + p.tI * ty;
          A.vx -= mA * Px; A.vy -= mA * Py; A.w -= iA * (p.rAx * Py - p.rAy * Px);
          B.vx += mB * Px; B.vy += mB * Py; B.w += iB * (p.rBx * Py - p.rBy * Px);
        }
      }
    }
    _solveContact(c) {
      const A = c.bodyA, B = c.bodyB, m = c.m, n = m.n, nx = m.nx, ny = m.ny, tx = c.tx, ty = c.ty;
      const mA = c.mA, mB = c.mB, iA = c.iA, iB = c.iB, fr = c.friction;
      let vAx = A.vx, vAy = A.vy, wA = A.w, vBx = B.vx, vBy = B.vy, wB = B.w;
      // friction
      for (let k = 0; k < n; k++) {
        const p = m.pts[k];
        const dvx = vBx - wB * p.rBy - vAx + wA * p.rAy, dvy = vBy + wB * p.rBx - vAy - wA * p.rAx;
        let lam = -p.tMass * (dvx * tx + dvy * ty);
        const maxF = fr * p.nI, nacc = Math.max(-maxF, Math.min(maxF, p.tI + lam)); lam = nacc - p.tI; p.tI = nacc;
        const Px = lam * tx, Py = lam * ty;
        vAx -= mA * Px; vAy -= mA * Py; wA -= iA * (p.rAx * Py - p.rAy * Px);
        vBx += mB * Px; vBy += mB * Py; wB += iB * (p.rBx * Py - p.rBy * Px);
      }
      if (!c.useBlock) {
        for (let k = 0; k < n; k++) {
          const p = m.pts[k];
          const dvx = vBx - wB * p.rBy - vAx + wA * p.rAy, dvy = vBy + wB * p.rBx - vAy - wA * p.rAx;
          let lam = -p.nMass * (dvx * nx + dvy * ny - p.bias);
          const nacc = Math.max(p.nI + lam, 0); lam = nacc - p.nI; p.nI = nacc;
          const Px = lam * nx, Py = lam * ny;
          vAx -= mA * Px; vAy -= mA * Py; wA -= iA * (p.rAx * Py - p.rAy * Px);
          vBx += mB * Px; vBy += mB * Py; wB += iB * (p.rBx * Py - p.rBy * Px);
        }
        A.vx = vAx; A.vy = vAy; A.w = wA; B.vx = vBx; B.vy = vBy; B.w = wB;
      } else {
        A.vx = vAx; A.vy = vAy; A.w = wA; B.vx = vBx; B.vy = vBy; B.w = wB;
        this._block(c, false);
      }
    }
    /**
     * 2x2 block solve for a two-point manifold (Catto): find non-negative accumulated impulses (x1, x2) satisfying the complementarity
     * conditions of both points at once by trying "both active", "only 1", "only 2", "neither". restitution = true solves for the
     * bounce target (-e * pre-impact normal velocity) into the separate accumulator rI instead of the contact impulse nI.
     */
    _block(c, restitution) {
      const A = c.bodyA, B = c.bodyB, m = c.m, nx = m.nx, ny = m.ny, mA = c.mA, mB = c.mB, iA = c.iA, iB = c.iB, p1 = m.pts[0], p2 = m.pts[1];
      const a1 = restitution ? p1.rI : p1.nI, a2 = restitution ? p2.rI : p2.nI;
      const t1 = restitution ? -c.restitution * p1.relVel : p1.bias, t2 = restitution ? -c.restitution * p2.relVel : p2.bias;
      const dv1x = B.vx - B.w * p1.rBy - A.vx + A.w * p1.rAy, dv1y = B.vy + B.w * p1.rBx - A.vy - A.w * p1.rAx;
      const dv2x = B.vx - B.w * p2.rBy - A.vx + A.w * p2.rAy, dv2y = B.vy + B.w * p2.rBx - A.vy - A.w * p2.rAx;
      const b1 = dv1x * nx + dv1y * ny - t1 - (c.k11 * a1 + c.k12 * a2), b2 = dv2x * nx + dv2y * ny - t2 - (c.k12 * a1 + c.k22 * a2);
      let x1 = -(c.i11 * b1 + c.i12 * b2), x2 = -(c.i12 * b1 + c.i22 * b2), ok = x1 >= 0 && x2 >= 0;
      if (!ok) { x1 = -p1.nMass * b1; x2 = 0; ok = x1 >= 0 && c.k12 * x1 + b2 >= 0; }
      if (!ok) { x1 = 0; x2 = -p2.nMass * b2; ok = x2 >= 0 && c.k12 * x2 + b1 >= 0; }
      if (!ok && b1 >= 0 && b2 >= 0) { x1 = 0; x2 = 0; ok = true; }
      if (!ok) return;
      const d1 = x1 - a1, d2 = x2 - a2, P1x = d1 * nx, P1y = d1 * ny, P2x = d2 * nx, P2y = d2 * ny;
      A.vx -= mA * (P1x + P2x); A.vy -= mA * (P1y + P2y); A.w -= iA * (p1.rAx * P1y - p1.rAy * P1x + p2.rAx * P2y - p2.rAy * P2x);
      B.vx += mB * (P1x + P2x); B.vy += mB * (P1y + P2y); B.w += iB * (p1.rBx * P1y - p1.rBy * P1x + p2.rBx * P2y - p2.rBy * P2x);
      if (restitution) { p1.rI = x1; p2.rI = x2; } else { p1.nI = x1; p2.nI = x2; }
    }
    _restitution(c, threshold) {
      const A = c.bodyA, B = c.bodyB, m = c.m, nx = m.nx, ny = m.ny, e = c.restitution;
      if (c.useBlock && m.pts[0].relVel <= -threshold && m.pts[1].relVel <= -threshold && m.pts[0].nI > 0 && m.pts[1].nI > 0) { this._block(c, true); return; }
      for (let k = 0; k < m.n; k++) {
        const p = m.pts[k];
        if (p.relVel > -threshold || p.nI === 0) continue;
        const dvx = B.vx - B.w * p.rBy - A.vx + A.w * p.rAy, dvy = B.vy + B.w * p.rBx - A.vy - A.w * p.rAx, vn = dvx * nx + dvy * ny;
        let lam = -p.nMass * (vn + e * p.relVel);
        const nacc = Math.max(p.rI + lam, 0); lam = nacc - p.rI; p.rI = nacc;
        const Px = lam * nx, Py = lam * ny;
        A.vx -= c.mA * Px; A.vy -= c.mA * Py; A.w -= c.iA * (p.rAx * Py - p.rAy * Px);
        B.vx += c.mB * Px; B.vy += c.mB * Py; B.w += c.iB * (p.rBx * Py - p.rBy * Px);
      }
    }
    /** Split impulse: push penetrating points apart with pseudo velocities that are integrated into positions only. */
    _solvePseudo(c, invDt, S_) {
      const A = c.bodyA, B = c.bodyB, m = c.m, nx = m.nx, ny = m.ny, mA = c.mA, mB = c.mB, iA = c.iA, iB = c.iB;
      for (let k = 0; k < m.n; k++) {
        const p = m.pts[k];
        if (p.sep >= -SLOP) continue;
        const target = Math.min(S_.baumgarte * invDt * (-p.sep - SLOP), S_.maxCorrection * invDt);
        const dvx = B.pvx - B.pw * p.rBy - A.pvx + A.pw * p.rAy, dvy = B.pvy + B.pw * p.rBx - A.pvy - A.pw * p.rAx, vn = dvx * nx + dvy * ny;
        let lam = p.nMass * (target - vn);
        const nacc = Math.max(p.pI + lam, 0); lam = nacc - p.pI; p.pI = nacc;
        const Px = lam * nx, Py = lam * ny;
        A.pvx -= mA * Px; A.pvy -= mA * Py; A.pw -= iA * (p.rAx * Py - p.rAy * Px);
        B.pvx += mB * Px; B.pvy += mB * Py; B.pw += iB * (p.rBx * Py - p.rBy * Px);
      }
    }
    /** Largest remaining violation of the normal constraints after the velocity iterations (m/s); debug statistic. */
    _measureResidual(cons) {
      let worst = 0;
      for (const c of cons) {
        const A = c.bodyA, B = c.bodyB, m = c.m;
        for (let k = 0; k < m.n; k++) {
          const p = m.pts[k], dvx = B.vx - B.w * p.rBy - A.vx + A.w * p.rAy, dvy = B.vy + B.w * p.rBx - A.vy - A.w * p.rAx;
          const v = dvx * m.nx + dvy * m.ny - p.bias; if (-v > worst) worst = -v;
        }
      }
      this.stats.residual = worst;
    }

    // ------------------------------------------------------------ continuous collision
    _ccd(bodies, dt) {
      const t = this.bp.tree, aabb = this._aabb, sw = this._sweepAabb, hit = {};
      for (let bi = 0; bi < bodies.length; bi++) {
        const b = bodies[bi];
        if (b.type !== DYNAMIC) continue;
        const dx = b.cx - b.pcx, dy = b.cy - b.pcy, travel = Math.sqrt(dx * dx + dy * dy) + Math.abs(b.a - b.pa) * b.rmax;
        if (!b.bullet && travel < 0.5 * b.minExtent) continue;
        if (travel < 1e-9) continue;
        const swB = GJK.makeSweep(b.pcx, b.pcy, b.pa, b.cx, b.cy, b.a, b.lcx, b.lcy, b.rmax);
        let tmin = 1, px = 0, py = 0;
        const nc = Math.cos(b.a), ns = Math.sin(b.a), nxf = { x: b.cx - (nc * b.lcx - ns * b.lcy), y: b.cy - (ns * b.lcx + nc * b.lcy), c: nc, s: ns };
        for (const sh of b.shapes) {
          if (sh.isSensor) continue;
          sh.computeAABB(b.xf, aabb); sw[0] = aabb[0]; sw[1] = aabb[1]; sw[2] = aabb[2]; sw[3] = aabb[3];   // b.xf still holds the pre-step transform
          sh.computeAABB(nxf, aabb);
          sw[0] = Math.min(sw[0], aabb[0]); sw[1] = Math.min(sw[1], aabb[1]); sw[2] = Math.max(sw[2], aabb[2]); sw[3] = Math.max(sw[3], aabb[3]);
          t.query(sw[0], sw[1], sw[2], sw[3], (q) => {
            const o = t.data[q]; if (!o || o.body === b || o.isSensor) return true;
            const O = o.body;
            if (O.type === DYNAMIC && !b.bullet) return true;
            if (O.type !== STATIC && O.bullet) return true;
            if (!this._shouldCollide(sh, o)) return true;
            let swO;
            if (O.type === STATIC || !O.awake || O.idx < 0) swO = GJK.makeSweep(O.cx, O.cy, O.a, O.cx, O.cy, O.a, O.lcx, O.lcy, O.rmax);
            else swO = GJK.makeSweep(O.pcx, O.pcy, O.pa, O.cx, O.cy, O.a, O.lcx, O.lcy, O.rmax);
            if (O.type === STATIC) { O.syncXf(); swO.c0x = swO.c1x = O.cx; swO.c0y = swO.c1y = O.cy; }
            GJK.timeOfImpact(sh, swB, o, swO, SLOP, tmin, hit);
            if (hit.state === 'hit' && hit.t < tmin) { tmin = hit.t; px = hit.px; py = hit.py; }
            return true;
          });
        }
        if (tmin < 1) {
          b.cx = b.pcx + (b.cx - b.pcx) * tmin; b.cy = b.pcy + (b.cy - b.pcy) * tmin; b.a = b.pa + (b.a - b.pa) * tmin;
          this.lastCcd.push({ x: px, y: py, t: tmin, id: b.id }); this.stats.ccdHits++;
        }
      }
    }

    // ------------------------------------------------------------ broadphase sync
    _syncBroadphase() {
      const bodies = this.awakeList, aabb = this._aabb;
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i], dx = b.cx - b.pcx, dy = b.cy - b.pcy;
        for (const sh of b.shapes) { sh.computeAABB(b.xf, aabb); this.bp.moveProxy(sh.proxy, aabb, dx, dy); }
      }
      this._flushPairs();
    }

    // ------------------------------------------------------------ fluids (buoyancy)
    /** Add a water region: { x0, x1, y (surface), depth, density, drag, angularDrag }. */
    addFluid(f) { const fl = Object.assign({ x0: -1e9, x1: 1e9, y: 0, depth: 1e9, density: 1, drag: 1, angularDrag: 0.5 }, f); this.fluids.push(fl); return fl; }
    _applyFluids(bodies, dt) {
      const gx = this.gravity.x, gy = this.gravity.y;
      for (const f of this.fluids) {
        for (const b of bodies) {
          if (b.type !== DYNAMIC) continue;
          let area = 0, mx = 0, my = 0, tot = 0;
          for (const sh of b.shapes) {
            if (sh.isSensor) continue;
            const r = this._submerged(sh, b, f);
            area += r.area * 1; mx += r.cx * r.area; my += r.cy * r.area; tot += r.total;
          }
          if (area <= 1e-9) continue;
          mx /= area; my /= area;
          const fr = f.density * area, Fx = -gx * fr, Fy = -gy * fr;    // buoyancy: weight of the displaced fluid, opposing gravity
          b.vx += dt * b.invMass * Fx; b.vy += dt * b.invMass * Fy; b.w += dt * b.invI * ((mx - b.cx) * Fy - (my - b.cy) * Fx);
          const frac = tot > 0 ? Math.min(1, area / tot) : 1, ld = 1 / (1 + dt * f.drag * frac), ad = 1 / (1 + dt * f.angularDrag * frac);
          b.vx *= ld; b.vy *= ld; b.w *= ad;
        }
      }
    }
    _submerged(sh, b, f) {
      // polygon approximation of the shape in world space, clipped below the surface line y = f.y
      let pts;
      if (sh.kind === S.CIRCLE) {
        pts = []; const w = b.getWorldPoint(sh.x[0], sh.y[0]); for (let i = 0; i < 24; i++) { const a = i / 24 * U.TWO_PI; pts.push({ x: w.x + sh.r * Math.cos(a), y: w.y + sh.r * Math.sin(a) }); }
      } else if (sh.r > 0 || sh.n === 2) {
        const w = []; for (let i = 0; i < sh.n; i++) w.push(b.getWorldPoint(sh.x[i], sh.y[i]));
        pts = [];
        if (sh.n === 2) {
          const dx = w[1].x - w[0].x, dy = w[1].y - w[0].y, L = Math.hypot(dx, dy), a0 = Math.atan2(dy, dx);
          for (let i = 0; i <= 8; i++) { const a = a0 - Math.PI / 2 + i / 8 * Math.PI; pts.push({ x: w[1].x + sh.r * Math.cos(a), y: w[1].y + sh.r * Math.sin(a) }); }
          for (let i = 0; i <= 8; i++) { const a = a0 + Math.PI / 2 + i / 8 * Math.PI; pts.push({ x: w[0].x + sh.r * Math.cos(a), y: w[0].y + sh.r * Math.sin(a) }); }
          void L;
        } else { for (let i = 0; i < sh.n; i++) { const p = w[i]; const ang = [Math.atan2(sh.ny[(i + sh.n - 1) % sh.n], sh.nx[(i + sh.n - 1) % sh.n]), Math.atan2(sh.ny[i], sh.nx[i])]; for (let k = 0; k <= 3; k++) { const a = ang[0] + (((ang[1] - ang[0] + 3 * Math.PI) % U.TWO_PI) - Math.PI) * k / 3 + b.a; pts.push({ x: p.x + sh.r * Math.cos(a), y: p.y + sh.r * Math.sin(a) }); } } }
      } else { pts = []; for (let i = 0; i < sh.n; i++) pts.push(b.getWorldPoint(sh.x[i], sh.y[i])); }
      const total = Math.abs(G.signedArea(pts));
      // Sutherland-Hodgman against y <= surface, also clipped to x range of the region
      let poly = pts;
      const clip = (poly, inside, inter) => {
        const out = [];
        for (let i = 0; i < poly.length; i++) {
          const p = poly[i], q = poly[(i + 1) % poly.length], pi = inside(p), qi = inside(q);
          if (pi) out.push(p);
          if (pi !== qi) out.push(inter(p, q));
        }
        return out;
      };
      poly = clip(poly, (p) => p.y <= f.y, (p, q) => { const t = (f.y - p.y) / (q.y - p.y); return { x: p.x + t * (q.x - p.x), y: f.y }; });
      if (poly.length >= 3) poly = clip(poly, (p) => p.y >= f.y - f.depth, (p, q) => { const t = (f.y - f.depth - p.y) / (q.y - p.y); return { x: p.x + t * (q.x - p.x), y: f.y - f.depth }; });
      if (poly.length >= 3) poly = clip(poly, (p) => p.x >= f.x0, (p, q) => { const t = (f.x0 - p.x) / (q.x - p.x); return { x: f.x0, y: p.y + t * (q.y - p.y) }; });
      if (poly.length >= 3) poly = clip(poly, (p) => p.x <= f.x1, (p, q) => { const t = (f.x1 - p.x) / (q.x - p.x); return { x: f.x1, y: p.y + t * (q.y - p.y) }; });
      if (poly.length < 3) return { area: 0, cx: 0, cy: 0, total };
      const area = Math.abs(G.signedArea(poly)), c = G.centroid(poly);
      return { area, cx: c.x, cy: c.y, total };
    }

    // ------------------------------------------------------------ queries
    /** Visit shapes whose tight AABB overlaps the box. cb(shape) returns false to stop. */
    queryAABB(minx, miny, maxx, maxy, cb) {
      const t = this.bp.tree, a = [0, 0, 0, 0];
      t.query(minx, miny, maxx, maxy, (q) => {
        const sh = t.data[q]; if (!sh) return true;
        sh.computeAABB(sh.body.xf, a);
        if (a[0] > maxx || a[2] < minx || a[1] > maxy || a[3] < miny) return true;
        return cb(sh) !== false;
      });
    }
    /** Shapes containing the world point (topmost = last created first). */
    queryPoint(x, y) {
      const out = []; this.queryAABB(x - 1e-6, y - 1e-6, x + 1e-6, y + 1e-6, (sh) => { if (sh.testPoint(sh.body.xf, x, y)) out.push(sh); });
      out.sort((a, b) => b.id - a.id); return out;
    }
    /** Closest ray hit { shape, fraction, x, y, nx, ny } or null. filter(shape) may veto shapes. */
    rayCast(x1, y1, x2, y2, filter) {
      const t = this.bp.tree, h = {}; let best = null;
      t.rayCast(x1, y1, x2, y2, 1, (q, maxF) => {
        const sh = t.data[q]; if (!sh || (filter && !filter(sh))) return -1;
        if (sh.rayCast(sh.body.xf, x1, y1, x2, y2, maxF, h)) {
          best = { shape: sh, fraction: h.fraction, x: x1 + h.fraction * (x2 - x1), y: y1 + h.fraction * (y2 - y1), nx: h.nx, ny: h.ny };
          return h.fraction;
        }
        return -1;
      });
      return best;
    }
    /** Every ray hit, nearest first. */
    rayCastAll(x1, y1, x2, y2, filter) {
      const t = this.bp.tree, h = {}, out = [];
      t.rayCast(x1, y1, x2, y2, 1, (q) => {
        const sh = t.data[q]; if (!sh || (filter && !filter(sh))) return -1;
        if (sh.rayCast(sh.body.xf, x1, y1, x2, y2, 1, h)) out.push({ shape: sh, fraction: h.fraction, x: x1 + h.fraction * (x2 - x1), y: y1 + h.fraction * (y2 - y1), nx: h.nx, ny: h.ny });
        return -1;
      });
      out.sort((a, b) => a.fraction - b.fraction || a.shape.id - b.shape.id); return out;
    }
    /**
     * Sweep a free shape (transform xf, translation tx, ty) through the world; returns the first hit
     * { shape, fraction, x, y, nx, ny, overlap } or null. Uses conservative advancement (touching distance 0).
     */
    shapeCast(shape, xf, tx, ty, filter) {
      const t = this.bp.tree, a = [0, 0, 0, 0], b = [0, 0, 0, 0], hit = {};
      const ang = Math.atan2(xf.s, xf.c);
      let rmax = 0; for (let i = 0; i < shape.n; i++) rmax = Math.max(rmax, Math.hypot(shape.x[i], shape.y[i]) + shape.r);
      const swA = GJK.makeSweep(xf.x, xf.y, ang, xf.x + tx, xf.y + ty, ang, 0, 0, rmax);
      shape.computeAABB(xf, a); shape.computeAABB({ x: xf.x + tx, y: xf.y + ty, c: xf.c, s: xf.s }, b);
      let best = null, tmin = 1;
      t.query(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3]), (q) => {
        const o = t.data[q]; if (!o || (filter && !filter(o))) return true;
        const O = o.body, swO = GJK.makeSweep(O.cx, O.cy, O.a, O.cx, O.cy, O.a, O.lcx, O.lcy, O.rmax);
        GJK.timeOfImpact(shape, swA, o, swO, 0, tmin, hit);
        if (hit.state === 'none') return true;
        const f = hit.state === 'overlap' ? 0 : hit.t;
        if (f < tmin || (f === tmin && best && o.id < best.shape.id) || !best) { if (f <= tmin) { tmin = f; best = { shape: o, fraction: f, x: hit.px, y: hit.py, nx: hit.nx, ny: hit.ny, overlap: hit.state === 'overlap' }; } }
        return true;
      });
      return best;
    }

    // ------------------------------------------------------------ measurements
    /** Energies and momenta of the dynamic bodies. */
    measure() {
      let ke = 0, pe = 0, px = 0, py = 0, L = 0;
      const g = this.gravity;
      for (const b of this.bodies) {
        if (b.type !== DYNAMIC) continue;
        ke += 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy) + 0.5 * b.I * b.w * b.w;
        pe -= b.mass * b.gravityScale * (g.x * b.cx + g.y * b.cy);
        px += b.mass * b.vx; py += b.mass * b.vy; L += b.mass * (b.cx * b.vy - b.cy * b.vx) + b.I * b.w;
      }
      return { ke, pe, e: ke + pe, px, py, L };
    }
    /**
     * Solver convergence experiment on the current state: for each velocity-iteration count k, restore the state, wake everything, run a short
     * rollout and record the deepest penetration reached and the remaining constraint violation after the last iterations, once with warm
     * starting and once cold-started every step. Restores the world afterwards. Returns { iters, warm: [{k, pen, residual}], cold: [...] }.
     */
    measureConvergence(iters, steps) {
      iters = iters || [1, 2, 3, 4, 6, 8, 12, 16, 24, 32]; steps = steps || (this.bodies.length > 400 ? 6 : 15);
      const snap = this.saveState(), S_ = this.settings, keep = { vi: S_.velocityIterations, warm: S_.warmStarting, sl: S_.sleeping, collect: this.collectStats, sub: S_.substeps };
      const res = { iters, warm: [], cold: [] };
      try {
        for (const mode of ['warm', 'cold']) {
          for (const k of iters) {
            this.loadState(snap);
            S_.velocityIterations = k; S_.warmStarting = mode === 'warm'; S_.sleeping = false; S_.substeps = 1; this.collectStats = true;
            for (const b of this.bodies) b.wake();
            let pen = 0, residual = 0;
            for (let i = 0; i < steps; i++) { this.step(1 / 60); this._updateContacts(); pen = Math.max(pen, this.maxPenetration()); residual = Math.max(residual, this.stats.residual); }
            res[mode].push({ k, pen, residual });
          }
        }
      } finally {
        S_.velocityIterations = keep.vi; S_.warmStarting = keep.warm; S_.sleeping = keep.sl; this.collectStats = keep.collect; S_.substeps = keep.sub;
        this.loadState(snap);
      }
      return res;
    }
    /** Recompute manifolds for the current state (after loadState the contact geometry is not saved). Idempotent; used by the UI for the overlays. */
    refreshContacts() { this._flushPairs(); this._updateContacts(); }
    /** Deepest current penetration (m) over the manifolds computed by the last narrowphase pass. */
    maxPenetration() { let d = 0; for (const c of this.contactList) { if (c.sensor) continue; const s = c.m.minSep(); if (s < 0 && -s > d) d = -s; } return d; }
    /** Bit-exact fingerprint of the dynamic state (bodies, joints, contact impulses). */
    hash() {
      this._flushPairs();
      const h = new U.Hasher();
      for (const b of this.bodies) { h.num(b.x).num(b.y).num(b.a).num(b.vx).num(b.vy).num(b.w).int(b.awake ? 1 : 0).num(b.sleepTime); }
      const tmp = new Float64Array(8);
      for (const j of this.joints) { j.saveState(tmp, 0); for (let i = 0; i < 8; i++) h.num(tmp[i]); }
      this._sortContacts();
      for (const c of this.contactList) { h.num(c.key).int(c.m.n); for (let i = 0; i < c.m.n; i++) { const p = c.m.pts[i]; h.int(p.id).num(p.nI).num(p.tI); } }
      return h.hex();
    }

    // ------------------------------------------------------------ snapshots (rewind)
    saveState() {
      this._flushPairs();
      this._sortContacts();
      const bodies = this.bodies, nb = bodies.length, joints = this.joints, nj = joints.length, cl = this.contactList;
      const s = {
        time: this.time, step: this.stepCount, nextBodyId: this.nextBodyId,
        bodyIds: new Int32Array(nb), body: new Float64Array(nb * 8), jointIds: new Int32Array(nj), joint: new Float64Array(nj * 8),
        fat: null, contact: new Float64Array(cl.length * 8),
      };
      let ns = 0; for (const b of bodies) ns += b.shapes.length;
      s.fat = new Float64Array(ns * 4);
      const t = this.bp.tree; let si = 0;
      for (let i = 0; i < nb; i++) {
        const b = bodies[i], o = i * 8;
        s.bodyIds[i] = b.id; s.body[o] = b.awake ? 1 : 0; s.body[o + 1] = b.sleepTime; s.body[o + 2] = b.x; s.body[o + 3] = b.y; s.body[o + 4] = b.a; s.body[o + 5] = b.vx; s.body[o + 6] = b.vy; s.body[o + 7] = b.w;
        for (const sh of b.shapes) { const p = sh.proxy, q = si++ * 4; s.fat[q] = t.minX[p]; s.fat[q + 1] = t.minY[p]; s.fat[q + 2] = t.maxX[p]; s.fat[q + 3] = t.maxY[p]; }
      }
      for (let i = 0; i < nj; i++) { s.jointIds[i] = joints[i].id; joints[i].saveState(s.joint, i * 8); }
      for (let i = 0; i < cl.length; i++) {
        const c = cl[i], o = i * 8, m = c.m; s.contact[o] = c.key; s.contact[o + 1] = m.n + (c.touching ? 4 : 0);
        for (let k = 0; k < m.n; k++) { const p = m.pts[k]; s.contact[o + 2 + k * 3] = p.id; s.contact[o + 3 + k * 3] = p.nI; s.contact[o + 4 + k * 3] = p.tI; }
      }
      s.bytes = s.bodyIds.byteLength + s.body.byteLength + s.jointIds.byteLength + s.joint.byteLength + s.fat.byteLength + s.contact.byteLength;
      return s;
    }
    loadState(s) {
      const keepB = new Set(s.bodyIds), keepJ = new Set(s.jointIds), reg = this.registry;
      // structure: bodies and joints that exist now but not in the snapshot are detached; missing ones are re-attached
      for (const b of this.bodies.slice()) if (!keepB.has(b.id)) { b.inWorld = false; for (const sh of b.shapes) sh.proxy = -1; }
      this.bodies = []; for (let i = 0; i < s.bodyIds.length; i++) { const b = reg.bodies.get(s.bodyIds[i]); if (!b) throw new Error('loadState: unknown body ' + s.bodyIds[i]); b.inWorld = true; this.bodies.push(b); b.contacts.length = 0; }
      for (const j of this.joints) if (!keepJ.has(j.id)) { j.detached = true; }
      for (const b of this.bodies) b.joints.length = 0;
      this.joints = [];
      for (let i = 0; i < s.jointIds.length; i++) { const j = reg.joints.get(s.jointIds[i]); j.detached = false; this.joints.push(j); j.bodyA.joints.push(j); if (j.bodyB !== j.bodyA) j.bodyB.joints.push(j); }
      // body state
      for (let i = 0; i < this.bodies.length; i++) {
        const b = this.bodies[i], o = i * 8;
        b.awake = s.body[o] === 1; b.sleepTime = s.body[o + 1]; b.x = s.body[o + 2]; b.y = s.body[o + 3]; b.a = s.body[o + 4]; b.vx = s.body[o + 5]; b.vy = s.body[o + 6]; b.w = s.body[o + 7];
        b.fx = b.fy = b.torque = 0; b.syncXf();
      }
      // broadphase rebuilt from the saved fat AABBs; pairs follow from them
      this.bp.clear(); this.contactMap.clear(); this.contactList = []; this._listDirty = true;
      let si = 0; const fat = [0, 0, 0, 0];
      for (const b of this.bodies) for (const sh of b.shapes) { const q = si++ * 4; fat[0] = s.fat[q]; fat[1] = s.fat[q + 1]; fat[2] = s.fat[q + 2]; fat[3] = s.fat[q + 3]; sh.proxy = this.bp.createProxyFat(fat, sh); }
      this._flushPairs(); this._sortContacts();
      const byKey = new Map(); for (const c of this.contactList) byKey.set(c.key, c);
      for (let i = 0; i < s.contact.length / 8; i++) {
        const o = i * 8, c = byKey.get(s.contact[o]); if (!c) continue;
        const f = s.contact[o + 1], n = f & 3; c.touching = (f & 4) !== 0; c.sensor = c.shapeA.isSensor || c.shapeB.isSensor;
        c.m.n = n; for (let k = 0; k < n; k++) { const p = c.m.pts[k]; p.id = s.contact[o + 2 + k * 3]; p.nI = s.contact[o + 3 + k * 3]; p.tI = s.contact[o + 4 + k * 3]; }
      }
      for (let i = 0; i < this.joints.length; i++) this.joints[i].loadState(s.joint, i * 8);
      this.time = s.time; this.stepCount = s.step;
      for (const sh of reg.shapes.values()) sh.sensorCount = 0;
      for (const c of this.contactList) if (c.sensor && c.touching && !(c.shapeA.isSensor && c.shapeB.isSensor)) (c.shapeA.isSensor ? c.shapeA : c.shapeB).sensorCount++;
    }
    /** Forget bodies, shapes and joints that are no longer in the world nor needed by any snapshot (call after clearing the history). */
    pruneRegistry() {
      const r = this.registry;
      for (const [id, b] of r.bodies) if (!b.inWorld) { r.bodies.delete(id); for (const sh of b.shapes) r.shapes.delete(sh.id); }
      for (const [id, j] of r.joints) if (j.detached) r.joints.delete(id);
    }
  }

  return { World, Body, Contact, STATIC, KINEMATIC, DYNAMIC };
});
