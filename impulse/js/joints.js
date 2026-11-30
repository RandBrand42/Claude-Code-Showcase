/* IMPULSE - joints.js : revolute (limit + motor), distance / spring (frequency + damping), rope, prismatic (limit + motor), weld,
   wheel (suspension spring + motor), pulley, gear and mouse joints. Sequential-impulse velocity constraints with warm starting;
   joint position error is removed afterwards by a few non-linear Gauss-Seidel position iterations (solvePosition), independent of
   the contact position-correction mode. Bodies are read through x/y of the centre of mass (cx, cy), angle a, velocity vx, vy, w. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.Impulse = root.Impulse || {}; root.Impulse.Joints = factory(root.Impulse.Util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';

  const LIN_SLOP = U.LINEAR_SLOP, ANG_SLOP = U.ANGULAR_SLOP, MAXLIN = U.MAX_LINEAR_CORRECTION, MAXANG = U.MAX_ANGULAR_CORRECTION;
  const clamp = U.clamp;
  let nextJointId = 1;

  /** Symmetric 3x3 solve by Cramer's rule; returns false when singular. */
  const _s3 = { x: 0, y: 0, z: 0 };
  function solve33(k11, k12, k13, k22, k23, k33, b1, b2, b3) {
    const det = k11 * (k22 * k33 - k23 * k23) - k12 * (k12 * k33 - k23 * k13) + k13 * (k12 * k23 - k22 * k13);
    if (det === 0) { _s3.x = _s3.y = _s3.z = 0; return _s3; }
    const id = 1 / det;
    _s3.x = id * (b1 * (k22 * k33 - k23 * k23) - k12 * (b2 * k33 - k23 * b3) + k13 * (b2 * k23 - k22 * b3));
    _s3.y = id * (k11 * (b2 * k33 - k23 * b3) - b1 * (k12 * k33 - k23 * k13) + k13 * (k12 * b3 - b2 * k13));
    _s3.z = id * (k11 * (k22 * b3 - k23 * b2) - k12 * (k12 * b3 - b2 * k13) + b1 * (k12 * k23 - k22 * k13));
    return _s3;
  }
  function solve22(k11, k12, k22, b1, b2) {
    let det = k11 * k22 - k12 * k12; if (det !== 0) det = 1 / det;
    _s3.x = det * (k22 * b1 - k12 * b2); _s3.y = det * (k11 * b2 - k12 * b1); _s3.z = 0; return _s3;
  }

  class Joint {
    constructor(type, bodyA, bodyB) {
      this.id = nextJointId++; this.type = type; this.bodyA = bodyA; this.bodyB = bodyB;
      this.collideConnected = false; this.userData = null;
    }
    static get stateKeys() { return []; }
    saveState(arr, o) { const k = this.constructor.stateKeys; for (let i = 0; i < 8; i++) arr[o + i] = i < k.length ? this[k[i]] : 0; }
    loadState(arr, o) { const k = this.constructor.stateKeys; for (let i = 0; i < k.length; i++) this[k[i]] = arr[o + i]; }
    anchorA() { const b = this.bodyA, c = Math.cos(b.a), s = Math.sin(b.a); return { x: b.x + c * this.localAnchorA.x - s * this.localAnchorA.y, y: b.y + s * this.localAnchorA.x + c * this.localAnchorA.y }; }
    anchorB() { const b = this.bodyB, c = Math.cos(b.a), s = Math.sin(b.a); return { x: b.x + c * this.localAnchorB.x - s * this.localAnchorB.y, y: b.y + s * this.localAnchorB.x + c * this.localAnchorB.y }; }
    reactionForce() { return { x: 0, y: 0 }; }
    reactionTorque() { return 0; }
    /** Linear / angular reaction as magnitudes for the overlay (impulse per step divided by dt). */
    reactionMagnitude(invDt) { const f = this.reactionForce(invDt); return Math.sqrt(f.x * f.x + f.y * f.y); }
  }
  function anchors(j, def) {
    const A = j.bodyA, B = j.bodyB;
    if (def.localAnchorA) { j.localAnchorA = { x: def.localAnchorA.x, y: def.localAnchorA.y }; j.localAnchorB = { x: def.localAnchorB.x, y: def.localAnchorB.y }; }
    else { const p = def.anchor; j.localAnchorA = A.getLocalPoint(p.x, p.y); j.localAnchorB = B.getLocalPoint(p.x, p.y); }
  }
  function lever(j) {
    const A = j.bodyA, B = j.bodyB, cA = Math.cos(A.a), sA = Math.sin(A.a), cB = Math.cos(B.a), sB = Math.sin(B.a);
    const ax = j.localAnchorA.x - A.lcx, ay = j.localAnchorA.y - A.lcy, bx = j.localAnchorB.x - B.lcx, by = j.localAnchorB.y - B.lcy;
    j.rAx = cA * ax - sA * ay; j.rAy = sA * ax + cA * ay; j.rBx = cB * bx - sB * by; j.rBy = sB * bx + cB * by;
  }

  // ======================================================================= revolute
  class RevoluteJoint extends Joint {
    static get stateKeys() { return ['impulseX', 'impulseY', 'motorImpulse', 'lowerImpulse', 'upperImpulse']; }
    constructor(bodyA, bodyB, def) {
      super('revolute', bodyA, bodyB); anchors(this, def);
      this.referenceAngle = def.referenceAngle !== undefined ? def.referenceAngle : bodyB.a - bodyA.a;
      this.enableLimit = !!def.enableLimit; this.lowerAngle = def.lowerAngle || 0; this.upperAngle = def.upperAngle || 0;
      this.enableMotor = !!def.enableMotor; this.motorSpeed = def.motorSpeed || 0; this.maxMotorTorque = def.maxMotorTorque || 0;
      this.impulseX = this.impulseY = this.motorImpulse = this.lowerImpulse = this.upperImpulse = 0;
      if (def.collideConnected) this.collideConnected = true;
    }
    get angle() { return this.bodyB.a - this.bodyA.a - this.referenceAngle; }
    init(dt, warm) {
      const A = this.bodyA, B = this.bodyB; lever(this);
      this.mA = A.invMass; this.mB = B.invMass; this.iA = A.invI; this.iB = B.invI;
      const rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy, mA = this.mA, mB = this.mB, iA = this.iA, iB = this.iB;
      this.k11 = mA + mB + rAy * rAy * iA + rBy * rBy * iB; this.k12 = -rAy * rAx * iA - rBy * rBx * iB; this.k22 = mA + mB + rAx * rAx * iA + rBx * rBx * iB;
      const ia = iA + iB; this.fixedRotation = ia === 0; this.axialMass = ia > 0 ? 1 / ia : 0;
      this.curAngle = B.a - A.a - this.referenceAngle;
      if (!this.enableLimit || this.fixedRotation) this.lowerImpulse = this.upperImpulse = 0;
      if (!this.enableMotor || this.fixedRotation) this.motorImpulse = 0;
      if (warm) {
        const ax = this.motorImpulse + this.lowerImpulse - this.upperImpulse, Px = this.impulseX, Py = this.impulseY;
        A.vx -= mA * Px; A.vy -= mA * Py; A.w -= iA * (rAx * Py - rAy * Px + ax);
        B.vx += mB * Px; B.vy += mB * Py; B.w += iB * (rBx * Py - rBy * Px + ax);
      } else this.impulseX = this.impulseY = this.motorImpulse = this.lowerImpulse = this.upperImpulse = 0;
    }
    solveVelocity(dt) {
      const A = this.bodyA, B = this.bodyB, mA = this.mA, mB = this.mB, iA = this.iA, iB = this.iB, invH = 1 / dt;
      let vAx = A.vx, vAy = A.vy, wA = A.w, vBx = B.vx, vBy = B.vy, wB = B.w;
      if (this.enableMotor && !this.fixedRotation) {
        const Cdot = wB - wA - this.motorSpeed; let imp = -this.axialMass * Cdot;
        const old = this.motorImpulse, maxI = dt * this.maxMotorTorque; this.motorImpulse = clamp(old + imp, -maxI, maxI); imp = this.motorImpulse - old;
        wA -= iA * imp; wB += iB * imp;
      }
      if (this.enableLimit && !this.fixedRotation) {
        { const C = this.curAngle - this.lowerAngle, Cdot = wB - wA; let imp = -this.axialMass * (Cdot + Math.max(C, 0) * invH);
          const old = this.lowerImpulse; this.lowerImpulse = Math.max(old + imp, 0); imp = this.lowerImpulse - old; wA -= iA * imp; wB += iB * imp; }
        { const C = this.upperAngle - this.curAngle, Cdot = wA - wB; let imp = -this.axialMass * (Cdot + Math.max(C, 0) * invH);
          const old = this.upperImpulse; this.upperImpulse = Math.max(old + imp, 0); imp = this.upperImpulse - old; wA += iA * imp; wB -= iB * imp; }
      }
      {
        const rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy;
        const cx = vBx - wB * rBy - vAx + wA * rAy, cy = vBy + wB * rBx - vAy - wA * rAx;
        const s = solve22(this.k11, this.k12, this.k22, -cx, -cy);
        const Px = s.x, Py = s.y; this.impulseX += Px; this.impulseY += Py;
        vAx -= mA * Px; vAy -= mA * Py; wA -= iA * (rAx * Py - rAy * Px);
        vBx += mB * Px; vBy += mB * Py; wB += iB * (rBx * Py - rBy * Px);
      }
      A.vx = vAx; A.vy = vAy; A.w = wA; B.vx = vBx; B.vy = vBy; B.w = wB;
    }
    solvePosition() {
      const A = this.bodyA, B = this.bodyB; let angularError = 0, positionError = 0;
      const mA = this.mA, mB = this.mB, iA = this.iA, iB = this.iB;
      if (this.enableLimit && !this.fixedRotation) {
        const angle = B.a - A.a - this.referenceAngle; let C = 0;
        if (Math.abs(this.upperAngle - this.lowerAngle) < 2 * ANG_SLOP) C = clamp(angle - this.lowerAngle, -MAXANG, MAXANG);
        else if (angle <= this.lowerAngle) C = clamp(angle - this.lowerAngle + ANG_SLOP, -MAXANG, 0);
        else if (angle >= this.upperAngle) C = clamp(angle - this.upperAngle - ANG_SLOP, 0, MAXANG);
        const li = -this.axialMass * C; A.a -= iA * li; B.a += iB * li; angularError = Math.abs(C);
      }
      lever(this);
      const rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy;
      const Cx = B.cx + rBx - A.cx - rAx, Cy = B.cy + rBy - A.cy - rAy; positionError = Math.sqrt(Cx * Cx + Cy * Cy);
      const k11 = mA + mB + rAy * rAy * iA + rBy * rBy * iB, k12 = -rAy * rAx * iA - rBy * rBx * iB, k22 = mA + mB + rAx * rAx * iA + rBx * rBx * iB;
      const s = solve22(k11, k12, k22, -Cx, -Cy), Px = s.x, Py = s.y;
      A.cx -= mA * Px; A.cy -= mA * Py; A.a -= iA * (rAx * Py - rAy * Px);
      B.cx += mB * Px; B.cy += mB * Py; B.a += iB * (rBx * Py - rBy * Px);
      return positionError <= LIN_SLOP && angularError <= ANG_SLOP;
    }
    reactionForce(invDt) { return { x: this.impulseX * invDt, y: this.impulseY * invDt }; }
    reactionTorque(invDt) { return (this.motorImpulse + this.lowerImpulse - this.upperImpulse) * invDt; }
  }

  // ======================================================================= distance (rigid or spring)
  class DistanceJoint extends Joint {
    static get stateKeys() { return ['impulse']; }
    constructor(bodyA, bodyB, def) {
      super('distance', bodyA, bodyB);
      if (def.anchorA) { this.localAnchorA = bodyA.getLocalPoint(def.anchorA.x, def.anchorA.y); this.localAnchorB = bodyB.getLocalPoint(def.anchorB.x, def.anchorB.y); }
      else anchors(this, def);
      const a = this.anchorA(), b = this.anchorB();
      this.length = def.length !== undefined ? def.length : Math.hypot(b.x - a.x, b.y - a.y);
      this.frequencyHz = def.frequencyHz || 0; this.dampingRatio = def.dampingRatio || 0;
      this.impulse = 0; this.gamma = 0; this.bias = 0; this.ux = 0; this.uy = 0;
      if (def.collideConnected) this.collideConnected = true;
    }
    init(dt, warm) {
      const A = this.bodyA, B = this.bodyB; lever(this);
      const mA = A.invMass, mB = B.invMass, iA = A.invI, iB = B.invI, rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy;
      let ux = B.cx + rBx - A.cx - rAx, uy = B.cy + rBy - A.cy - rAy;
      const len = Math.sqrt(ux * ux + uy * uy);
      if (len > LIN_SLOP) { ux /= len; uy /= len; } else { ux = uy = 0; }
      this.ux = ux; this.uy = uy;
      const crAu = rAx * uy - rAy * ux, crBu = rBx * uy - rBy * ux;
      let invMass = mA + mB + iA * crAu * crAu + iB * crBu * crBu;
      this.mass = invMass !== 0 ? 1 / invMass : 0;
      if (this.frequencyHz > 0) {
        const C = len - this.length, omega = U.TWO_PI * this.frequencyHz, d = 2 * this.mass * this.dampingRatio * omega, k = this.mass * omega * omega;
        let g = dt * (d + dt * k); this.gamma = g !== 0 ? 1 / g : 0; this.bias = C * dt * k * this.gamma;
        invMass += this.gamma; this.mass = invMass !== 0 ? 1 / invMass : 0;
      } else { this.gamma = 0; this.bias = 0; }
      this.mA = mA; this.mB = mB; this.iA = iA; this.iB = iB;
      if (warm) {
        const Px = this.impulse * ux, Py = this.impulse * uy;
        A.vx -= mA * Px; A.vy -= mA * Py; A.w -= iA * (rAx * Py - rAy * Px);
        B.vx += mB * Px; B.vy += mB * Py; B.w += iB * (rBx * Py - rBy * Px);
      } else this.impulse = 0;
    }
    solveVelocity() {
      const A = this.bodyA, B = this.bodyB, rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy, ux = this.ux, uy = this.uy;
      const vpAx = A.vx - A.w * rAy, vpAy = A.vy + A.w * rAx, vpBx = B.vx - B.w * rBy, vpBy = B.vy + B.w * rBx;
      const Cdot = ux * (vpBx - vpAx) + uy * (vpBy - vpAy);
      const imp = -this.mass * (Cdot + this.bias + this.gamma * this.impulse); this.impulse += imp;
      const Px = imp * ux, Py = imp * uy;
      A.vx -= this.mA * Px; A.vy -= this.mA * Py; A.w -= this.iA * (rAx * Py - rAy * Px);
      B.vx += this.mB * Px; B.vy += this.mB * Py; B.w += this.iB * (rBx * Py - rBy * Px);
    }
    solvePosition() {
      if (this.frequencyHz > 0) return true;
      const A = this.bodyA, B = this.bodyB; lever(this);
      const rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy;
      let ux = B.cx + rBx - A.cx - rAx, uy = B.cy + rBy - A.cy - rAy;
      const len = Math.sqrt(ux * ux + uy * uy); if (len < 1e-12) return true; ux /= len; uy /= len;
      const C = clamp(len - this.length, -MAXLIN, MAXLIN), imp = -this.mass * C, Px = imp * ux, Py = imp * uy;
      A.cx -= this.mA * Px; A.cy -= this.mA * Py; A.a -= this.iA * (rAx * Py - rAy * Px);
      B.cx += this.mB * Px; B.cy += this.mB * Py; B.a += this.iB * (rBx * Py - rBy * Px);
      return Math.abs(C) < LIN_SLOP;
    }
    reactionForce(invDt) { return { x: this.impulse * this.ux * invDt, y: this.impulse * this.uy * invDt }; }
  }

  // ======================================================================= rope (maximum length)
  class RopeJoint extends Joint {
    static get stateKeys() { return ['impulse']; }
    constructor(bodyA, bodyB, def) {
      super('rope', bodyA, bodyB);
      if (def.anchorA) { this.localAnchorA = bodyA.getLocalPoint(def.anchorA.x, def.anchorA.y); this.localAnchorB = bodyB.getLocalPoint(def.anchorB.x, def.anchorB.y); }
      else anchors(this, def);
      const a = this.anchorA(), b = this.anchorB();
      this.maxLength = def.maxLength !== undefined ? def.maxLength : Math.hypot(b.x - a.x, b.y - a.y);
      this.impulse = 0; this.ux = this.uy = 0; this.length = 0; this.collideConnected = def.collideConnected !== false;
    }
    init(dt, warm) {
      const A = this.bodyA, B = this.bodyB; lever(this);
      const mA = A.invMass, mB = B.invMass, iA = A.invI, iB = B.invI, rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy;
      let ux = B.cx + rBx - A.cx - rAx, uy = B.cy + rBy - A.cy - rAy;
      const len = Math.sqrt(ux * ux + uy * uy); this.length = len;
      if (len > LIN_SLOP) { ux /= len; uy /= len; } else { ux = uy = 0; }
      this.ux = ux; this.uy = uy;
      const crAu = rAx * uy - rAy * ux, crBu = rBx * uy - rBy * ux, invMass = mA + mB + iA * crAu * crAu + iB * crBu * crBu;
      this.mass = invMass !== 0 ? 1 / invMass : 0; this.mA = mA; this.mB = mB; this.iA = iA; this.iB = iB;
      if (warm) {
        const Px = this.impulse * ux, Py = this.impulse * uy;
        A.vx -= mA * Px; A.vy -= mA * Py; A.w -= iA * (rAx * Py - rAy * Px);
        B.vx += mB * Px; B.vy += mB * Py; B.w += iB * (rBx * Py - rBy * Px);
      } else this.impulse = 0;
    }
    solveVelocity(dt) {
      const A = this.bodyA, B = this.bodyB, rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy, ux = this.ux, uy = this.uy;
      const vpAx = A.vx - A.w * rAy, vpAy = A.vy + A.w * rAx, vpBx = B.vx - B.w * rBy, vpBy = B.vy + B.w * rBx;
      const C = this.length - this.maxLength; let Cdot = ux * (vpBx - vpAx) + uy * (vpBy - vpAy);
      if (C < 0) Cdot += C / dt;
      let imp = -this.mass * Cdot; const old = this.impulse; this.impulse = Math.min(0, old + imp); imp = this.impulse - old;
      const Px = imp * ux, Py = imp * uy;
      A.vx -= this.mA * Px; A.vy -= this.mA * Py; A.w -= this.iA * (rAx * Py - rAy * Px);
      B.vx += this.mB * Px; B.vy += this.mB * Py; B.w += this.iB * (rBx * Py - rBy * Px);
    }
    solvePosition() {
      const A = this.bodyA, B = this.bodyB; lever(this);
      const rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy;
      let ux = B.cx + rBx - A.cx - rAx, uy = B.cy + rBy - A.cy - rAy;
      const len = Math.sqrt(ux * ux + uy * uy); if (len < 1e-12) return true; ux /= len; uy /= len;
      const C = clamp(len - this.maxLength, 0, MAXLIN), imp = -this.mass * C, Px = imp * ux, Py = imp * uy;
      A.cx -= this.mA * Px; A.cy -= this.mA * Py; A.a -= this.iA * (rAx * Py - rAy * Px);
      B.cx += this.mB * Px; B.cy += this.mB * Py; B.a += this.iB * (rBx * Py - rBy * Px);
      return len - this.maxLength < LIN_SLOP;
    }
    reactionForce(invDt) { return { x: this.impulse * this.ux * invDt, y: this.impulse * this.uy * invDt }; }
  }

  // ======================================================================= prismatic
  class PrismaticJoint extends Joint {
    static get stateKeys() { return ['impulseX', 'impulseY', 'motorImpulse', 'lowerImpulse', 'upperImpulse']; }
    constructor(bodyA, bodyB, def) {
      super('prismatic', bodyA, bodyB); anchors(this, def);
      const ax = def.axis || { x: 1, y: 0 }, l = Math.hypot(ax.x, ax.y) || 1;
      this.localAxisA = bodyA.getLocalVector(ax.x / l, ax.y / l);
      this.referenceAngle = def.referenceAngle !== undefined ? def.referenceAngle : bodyB.a - bodyA.a;
      this.enableLimit = !!def.enableLimit; this.lowerTranslation = def.lowerTranslation || 0; this.upperTranslation = def.upperTranslation || 0;
      this.enableMotor = !!def.enableMotor; this.motorSpeed = def.motorSpeed || 0; this.maxMotorForce = def.maxMotorForce || 0;
      this.impulseX = this.impulseY = this.motorImpulse = this.lowerImpulse = this.upperImpulse = 0;
      if (def.collideConnected) this.collideConnected = true;
    }
    _geom() {
      const A = this.bodyA, B = this.bodyB, cA = Math.cos(A.a), sA = Math.sin(A.a); lever(this);
      const rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy;
      const dx = B.cx - A.cx + rBx - rAx, dy = B.cy - A.cy + rBy - rAy;
      const axx = cA * this.localAxisA.x - sA * this.localAxisA.y, axy = sA * this.localAxisA.x + cA * this.localAxisA.y;
      this.dx = dx; this.dy = dy; this.axx = axx; this.axy = axy;
      this.a1 = (dx + rAx) * axy - (dy + rAy) * axx; this.a2 = rBx * axy - rBy * axx;
      this.px = -axy; this.py = axx;
      this.s1 = (dx + rAx) * this.py - (dy + rAy) * this.px; this.s2 = rBx * this.py - rBy * this.px;
    }
    init(dt, warm) {
      const A = this.bodyA, B = this.bodyB; this._geom();
      const mA = A.invMass, mB = B.invMass, iA = A.invI, iB = B.invI; this.mA = mA; this.mB = mB; this.iA = iA; this.iB = iB;
      const am = mA + mB + iA * this.a1 * this.a1 + iB * this.a2 * this.a2; this.axialMass = am > 0 ? 1 / am : 0;
      this.k11 = mA + mB + iA * this.s1 * this.s1 + iB * this.s2 * this.s2; this.k12 = iA * this.s1 + iB * this.s2; this.k22 = iA + iB; if (this.k22 === 0) this.k22 = 1;
      this.translation = this.axx * this.dx + this.axy * this.dy;
      if (!this.enableLimit) this.lowerImpulse = this.upperImpulse = 0;
      if (!this.enableMotor) this.motorImpulse = 0;
      if (warm) {
        const axI = this.motorImpulse + this.lowerImpulse - this.upperImpulse;
        const Px = this.impulseX * this.px + axI * this.axx, Py = this.impulseX * this.py + axI * this.axy;
        const LA = this.impulseX * this.s1 + this.impulseY + axI * this.a1, LB = this.impulseX * this.s2 + this.impulseY + axI * this.a2;
        A.vx -= mA * Px; A.vy -= mA * Py; A.w -= iA * LA; B.vx += mB * Px; B.vy += mB * Py; B.w += iB * LB;
      } else this.impulseX = this.impulseY = this.motorImpulse = this.lowerImpulse = this.upperImpulse = 0;
    }
    solveVelocity(dt) {
      const A = this.bodyA, B = this.bodyB, mA = this.mA, mB = this.mB, iA = this.iA, iB = this.iB, invH = 1 / dt;
      const axx = this.axx, axy = this.axy, a1 = this.a1, a2 = this.a2;
      const apply = (imp, sign) => {   // +1: B pushed along +axis, -1: reverse
        const Px = imp * axx, Py = imp * axy;
        A.vx -= sign * mA * Px; A.vy -= sign * mA * Py; A.w -= sign * iA * imp * a1;
        B.vx += sign * mB * Px; B.vy += sign * mB * Py; B.w += sign * iB * imp * a2;
      };
      if (this.enableMotor) {
        const Cdot = axx * (B.vx - A.vx) + axy * (B.vy - A.vy) + a2 * B.w - a1 * A.w;
        let imp = this.axialMass * (this.motorSpeed - Cdot); const old = this.motorImpulse, maxI = dt * this.maxMotorForce;
        this.motorImpulse = clamp(old + imp, -maxI, maxI); imp = this.motorImpulse - old; apply(imp, 1);
      }
      if (this.enableLimit) {
        { const C = this.translation - this.lowerTranslation, Cdot = axx * (B.vx - A.vx) + axy * (B.vy - A.vy) + a2 * B.w - a1 * A.w;
          let imp = -this.axialMass * (Cdot + Math.max(C, 0) * invH); const old = this.lowerImpulse; this.lowerImpulse = Math.max(old + imp, 0); imp = this.lowerImpulse - old; apply(imp, 1); }
        { const C = this.upperTranslation - this.translation, Cdot = axx * (A.vx - B.vx) + axy * (A.vy - B.vy) + a1 * A.w - a2 * B.w;
          let imp = -this.axialMass * (Cdot + Math.max(C, 0) * invH); const old = this.upperImpulse; this.upperImpulse = Math.max(old + imp, 0); imp = this.upperImpulse - old; apply(imp, -1); }
      }
      {
        const px = this.px, py = this.py, s1 = this.s1, s2 = this.s2;
        const C1 = px * (B.vx - A.vx) + py * (B.vy - A.vy) + s2 * B.w - s1 * A.w, C2 = B.w - A.w;
        const s = solve22(this.k11, this.k12, this.k22, -C1, -C2), fx = s.x, fy = s.y;
        this.impulseX += fx; this.impulseY += fy;
        const Px = fx * px, Py = fx * py, LA = fx * s1 + fy, LB = fx * s2 + fy;
        A.vx -= mA * Px; A.vy -= mA * Py; A.w -= iA * LA; B.vx += mB * Px; B.vy += mB * Py; B.w += iB * LB;
      }
    }
    solvePosition() {
      const A = this.bodyA, B = this.bodyB, mA = this.mA, mB = this.mB, iA = this.iA, iB = this.iB;
      let linearError = 0;
      this._geom();
      if (this.enableLimit) {
        const t = this.axx * this.dx + this.axy * this.dy; let C2 = 0;
        if (Math.abs(this.upperTranslation - this.lowerTranslation) < 2 * LIN_SLOP) { C2 = clamp(t, -MAXLIN, MAXLIN); linearError = Math.abs(t); }
        else if (t <= this.lowerTranslation) { C2 = clamp(t - this.lowerTranslation + LIN_SLOP, -MAXLIN, 0); linearError = this.lowerTranslation - t; }
        else if (t >= this.upperTranslation) { C2 = clamp(t - this.upperTranslation - LIN_SLOP, 0, MAXLIN); linearError = t - this.upperTranslation; }
        if (C2 !== 0) {
          const am = mA + mB + iA * this.a1 * this.a1 + iB * this.a2 * this.a2, imp = am > 0 ? -C2 / am : 0, Px = imp * this.axx, Py = imp * this.axy;
          A.cx -= mA * Px; A.cy -= mA * Py; A.a -= iA * imp * this.a1; B.cx += mB * Px; B.cy += mB * Py; B.a += iB * imp * this.a2;
          this._geom();
        }
      }
      const C1x = this.px * this.dx + this.py * this.dy, C1y = B.a - A.a - this.referenceAngle;
      linearError = Math.max(linearError, Math.abs(C1x)); const angularError = Math.abs(C1y);
      const k11 = mA + mB + iA * this.s1 * this.s1 + iB * this.s2 * this.s2, k12 = iA * this.s1 + iB * this.s2; let k22 = iA + iB; if (k22 === 0) k22 = 1;
      const s = solve22(k11, k12, k22, -C1x, -C1y), fx = s.x, fy = s.y;
      const Px = fx * this.px, Py = fx * this.py, LA = fx * this.s1 + fy, LB = fx * this.s2 + fy;
      A.cx -= mA * Px; A.cy -= mA * Py; A.a -= iA * LA; B.cx += mB * Px; B.cy += mB * Py; B.a += iB * LB;
      return linearError <= LIN_SLOP && angularError <= ANG_SLOP;
    }
    get translationValue() { this._geom(); return this.axx * this.dx + this.axy * this.dy; }
    reactionForce(invDt) { const ai = this.motorImpulse + this.lowerImpulse - this.upperImpulse; return { x: (this.impulseX * this.px + ai * this.axx) * invDt, y: (this.impulseX * this.py + ai * this.axy) * invDt }; }
  }

  // ======================================================================= weld
  class WeldJoint extends Joint {
    static get stateKeys() { return ['impulseX', 'impulseY', 'impulseZ']; }
    constructor(bodyA, bodyB, def) {
      super('weld', bodyA, bodyB); anchors(this, def);
      this.referenceAngle = def.referenceAngle !== undefined ? def.referenceAngle : bodyB.a - bodyA.a;
      this.impulseX = this.impulseY = this.impulseZ = 0;
      if (def.collideConnected) this.collideConnected = true;
    }
    _K(rAx, rAy, rBx, rBy) {
      const mA = this.mA, mB = this.mB, iA = this.iA, iB = this.iB;
      this.k11 = mA + mB + rAy * rAy * iA + rBy * rBy * iB; this.k12 = -rAy * rAx * iA - rBy * rBx * iB; this.k13 = -rAy * iA - rBy * iB;
      this.k22 = mA + mB + rAx * rAx * iA + rBx * rBx * iB; this.k23 = rAx * iA + rBx * iB; this.k33 = iA + iB;
    }
    _solve(b1, b2, b3) { return this.k33 > 0 ? solve33(this.k11, this.k12, this.k13, this.k22, this.k23, this.k33, b1, b2, b3) : solve22(this.k11, this.k12, this.k22, b1, b2); }
    init(dt, warm) {
      const A = this.bodyA, B = this.bodyB; lever(this);
      this.mA = A.invMass; this.mB = B.invMass; this.iA = A.invI; this.iB = B.invI;
      this._K(this.rAx, this.rAy, this.rBx, this.rBy);
      if (warm) {
        const Px = this.impulseX, Py = this.impulseY, L = this.impulseZ;
        A.vx -= this.mA * Px; A.vy -= this.mA * Py; A.w -= this.iA * (this.rAx * Py - this.rAy * Px + L);
        B.vx += this.mB * Px; B.vy += this.mB * Py; B.w += this.iB * (this.rBx * Py - this.rBy * Px + L);
      } else this.impulseX = this.impulseY = this.impulseZ = 0;
    }
    solveVelocity() {
      const A = this.bodyA, B = this.bodyB, rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy;
      const C1 = B.w - A.w, C2x = B.vx - B.w * rBy - A.vx + A.w * rAy, C2y = B.vy + B.w * rBx - A.vy - A.w * rAx;
      const s = this._solve(-C2x, -C2y, -C1), Px = s.x, Py = s.y, L = s.z;
      this.impulseX += Px; this.impulseY += Py; this.impulseZ += L;
      A.vx -= this.mA * Px; A.vy -= this.mA * Py; A.w -= this.iA * (rAx * Py - rAy * Px + L);
      B.vx += this.mB * Px; B.vy += this.mB * Py; B.w += this.iB * (rBx * Py - rBy * Px + L);
    }
    solvePosition() {
      const A = this.bodyA, B = this.bodyB; lever(this);
      const rAx = this.rAx, rAy = this.rAy, rBx = this.rBx, rBy = this.rBy;
      this._K(rAx, rAy, rBx, rBy);
      const Cx = B.cx + rBx - A.cx - rAx, Cy = B.cy + rBy - A.cy - rAy, Ca = B.a - A.a - this.referenceAngle;
      const posErr = Math.sqrt(Cx * Cx + Cy * Cy), angErr = Math.abs(Ca);
      const s = this._solve(-Cx, -Cy, -Ca), Px = s.x, Py = s.y, L = s.z;
      A.cx -= this.mA * Px; A.cy -= this.mA * Py; A.a -= this.iA * (rAx * Py - rAy * Px + L);
      B.cx += this.mB * Px; B.cy += this.mB * Py; B.a += this.iB * (rBx * Py - rBy * Px + L);
      return posErr <= LIN_SLOP && angErr <= ANG_SLOP;
    }
    reactionForce(invDt) { return { x: this.impulseX * invDt, y: this.impulseY * invDt }; }
    reactionTorque(invDt) { return this.impulseZ * invDt; }
  }

  // ======================================================================= wheel (suspension)
  class WheelJoint extends Joint {
    static get stateKeys() { return ['impulse', 'motorImpulse', 'springImpulse']; }
    constructor(bodyA, bodyB, def) {
      super('wheel', bodyA, bodyB); anchors(this, def);
      const ax = def.axis || { x: 0, y: 1 }, l = Math.hypot(ax.x, ax.y) || 1;
      this.localAxisA = bodyA.getLocalVector(ax.x / l, ax.y / l);
      this.enableMotor = !!def.enableMotor; this.motorSpeed = def.motorSpeed || 0; this.maxMotorTorque = def.maxMotorTorque || 0;
      this.frequencyHz = def.frequencyHz !== undefined ? def.frequencyHz : 2; this.dampingRatio = def.dampingRatio !== undefined ? def.dampingRatio : 0.7;
      this.impulse = this.motorImpulse = this.springImpulse = 0; this.gamma = 0; this.bias = 0;
      if (def.collideConnected) this.collideConnected = true;
    }
    _geom() {
      const A = this.bodyA, B = this.bodyB, cA = Math.cos(A.a), sA = Math.sin(A.a); lever(this);
      const dx = B.cx - A.cx + this.rBx - this.rAx, dy = B.cy - A.cy + this.rBy - this.rAy;
      this.dx = dx; this.dy = dy;
      this.axx = cA * this.localAxisA.x - sA * this.localAxisA.y; this.axy = sA * this.localAxisA.x + cA * this.localAxisA.y;
      this.ayx = -this.axy; this.ayy = this.axx;
      this.sAx = (dx + this.rAx) * this.axy - (dy + this.rAy) * this.axx; this.sBx = this.rBx * this.axy - this.rBy * this.axx;
      this.sAy = (dx + this.rAx) * this.ayy - (dy + this.rAy) * this.ayx; this.sBy = this.rBx * this.ayy - this.rBy * this.ayx;
    }
    init(dt, warm) {
      const A = this.bodyA, B = this.bodyB; this._geom();
      const mA = A.invMass, mB = B.invMass, iA = A.invI, iB = B.invI; this.mA = mA; this.mB = mB; this.iA = iA; this.iB = iB;
      const invMass = mA + mB + iA * this.sAx * this.sAx + iB * this.sBx * this.sBx;
      this.axialMass = invMass > 0 ? 1 / invMass : 0; this.springMass = 0; this.bias = 0; this.gamma = 0;
      if (this.frequencyHz > 0 && invMass > 0) {
        const C = this.dx * this.axx + this.dy * this.axy, mass = 1 / invMass, omega = U.TWO_PI * this.frequencyHz;
        const d = 2 * mass * this.dampingRatio * omega, k = mass * omega * omega, h = dt;
        this.gamma = h * (d + h * k); if (this.gamma > 0) this.gamma = 1 / this.gamma;
        this.bias = C * h * k * this.gamma;
        const sm = invMass + this.gamma; this.springMass = sm > 0 ? 1 / sm : 0;
      } else this.springImpulse = 0;
      const pm = mA + mB + iA * this.sAy * this.sAy + iB * this.sBy * this.sBy; this.perpMass = pm > 0 ? 1 / pm : 0;
      const ii = iA + iB; this.motorMass = ii > 0 ? 1 / ii : 0;
      if (!this.enableMotor) this.motorImpulse = 0;
      if (warm) {
        const Px = this.impulse * this.ayx + this.springImpulse * this.axx, Py = this.impulse * this.ayy + this.springImpulse * this.axy;
        const LA = this.impulse * this.sAy + this.springImpulse * this.sAx + this.motorImpulse, LB = this.impulse * this.sBy + this.springImpulse * this.sBx + this.motorImpulse;
        A.vx -= mA * Px; A.vy -= mA * Py; A.w -= iA * LA; B.vx += mB * Px; B.vy += mB * Py; B.w += iB * LB;
      } else this.impulse = this.motorImpulse = this.springImpulse = 0;
    }
    solveVelocity(dt) {
      const A = this.bodyA, B = this.bodyB, mA = this.mA, mB = this.mB, iA = this.iA, iB = this.iB;
      { const Cdot = this.axx * (B.vx - A.vx) + this.axy * (B.vy - A.vy) + this.sBx * B.w - this.sAx * A.w;
        const imp = -this.springMass * (Cdot + this.bias + this.gamma * this.springImpulse); this.springImpulse += imp;
        const Px = imp * this.axx, Py = imp * this.axy, LA = imp * this.sAx, LB = imp * this.sBx;
        A.vx -= mA * Px; A.vy -= mA * Py; A.w -= iA * LA; B.vx += mB * Px; B.vy += mB * Py; B.w += iB * LB; }
      if (this.enableMotor) {
        const Cdot = B.w - A.w - this.motorSpeed; let imp = -this.motorMass * Cdot; const old = this.motorImpulse, maxI = dt * this.maxMotorTorque;
        this.motorImpulse = clamp(old + imp, -maxI, maxI); imp = this.motorImpulse - old; A.w -= iA * imp; B.w += iB * imp;
      }
      { const Cdot = this.ayx * (B.vx - A.vx) + this.ayy * (B.vy - A.vy) + this.sBy * B.w - this.sAy * A.w;
        const imp = -this.perpMass * Cdot; this.impulse += imp;
        const Px = imp * this.ayx, Py = imp * this.ayy, LA = imp * this.sAy, LB = imp * this.sBy;
        A.vx -= mA * Px; A.vy -= mA * Py; A.w -= iA * LA; B.vx += mB * Px; B.vy += mB * Py; B.w += iB * LB; }
    }
    solvePosition() {
      const A = this.bodyA, B = this.bodyB; this._geom();
      const C = this.dx * this.ayx + this.dy * this.ayy, k = this.mA + this.mB + this.iA * this.sAy * this.sAy + this.iB * this.sBy * this.sBy;
      const imp = k !== 0 ? -C / k : 0, Px = imp * this.ayx, Py = imp * this.ayy, LA = imp * this.sAy, LB = imp * this.sBy;
      A.cx -= this.mA * Px; A.cy -= this.mA * Py; A.a -= this.iA * LA; B.cx += this.mB * Px; B.cy += this.mB * Py; B.a += this.iB * LB;
      return Math.abs(C) <= LIN_SLOP;
    }
    /** Current suspension travel along the axis (metres). */
    get translationValue() { this._geom(); return this.dx * this.axx + this.dy * this.axy; }
    reactionForce(invDt) { return { x: (this.impulse * this.ayx + this.springImpulse * this.axx) * invDt, y: (this.impulse * this.ayy + this.springImpulse * this.axy) * invDt }; }
  }

  // ======================================================================= pulley
  class PulleyJoint extends Joint {
    static get stateKeys() { return ['impulse']; }
    constructor(bodyA, bodyB, def) {
      super('pulley', bodyA, bodyB);
      this.groundA = { x: def.groundA.x, y: def.groundA.y }; this.groundB = { x: def.groundB.x, y: def.groundB.y };
      this.localAnchorA = bodyA.getLocalPoint(def.anchorA.x, def.anchorA.y); this.localAnchorB = bodyB.getLocalPoint(def.anchorB.x, def.anchorB.y);
      this.lengthA = Math.hypot(def.anchorA.x - def.groundA.x, def.anchorA.y - def.groundA.y);
      this.lengthB = Math.hypot(def.anchorB.x - def.groundB.x, def.anchorB.y - def.groundB.y);
      this.ratio = def.ratio || 1; this.constant = this.lengthA + this.ratio * this.lengthB;
      this.impulse = 0; this.collideConnected = true;
      this.uAx = this.uAy = this.uBx = this.uBy = 0;
    }
    init(dt, warm) {
      const A = this.bodyA, B = this.bodyB; lever(this);
      const mA = A.invMass, mB = B.invMass, iA = A.invI, iB = B.invI; this.mA = mA; this.mB = mB; this.iA = iA; this.iB = iB;
      let uAx = A.cx + this.rAx - this.groundA.x, uAy = A.cy + this.rAy - this.groundA.y, uBx = B.cx + this.rBx - this.groundB.x, uBy = B.cy + this.rBy - this.groundB.y;
      const lA = Math.sqrt(uAx * uAx + uAy * uAy), lB = Math.sqrt(uBx * uBx + uBy * uBy);
      if (lA > 10 * LIN_SLOP) { uAx /= lA; uAy /= lA; } else uAx = uAy = 0;
      if (lB > 10 * LIN_SLOP) { uBx /= lB; uBy /= lB; } else uBx = uBy = 0;
      this.uAx = uAx; this.uAy = uAy; this.uBx = uBx; this.uBy = uBy;
      const ruA = this.rAx * uAy - this.rAy * uAx, ruB = this.rBx * uBy - this.rBy * uBx;
      const mAe = mA + iA * ruA * ruA, mBe = mB + iB * ruB * ruB, m = mAe + this.ratio * this.ratio * mBe; this.mass = m > 0 ? 1 / m : 0;
      if (warm) {
        const PAx = -this.impulse * uAx, PAy = -this.impulse * uAy, PBx = -this.ratio * this.impulse * uBx, PBy = -this.ratio * this.impulse * uBy;
        A.vx += mA * PAx; A.vy += mA * PAy; A.w += iA * (this.rAx * PAy - this.rAy * PAx);
        B.vx += mB * PBx; B.vy += mB * PBy; B.w += iB * (this.rBx * PBy - this.rBy * PBx);
      } else this.impulse = 0;
    }
    solveVelocity() {
      const A = this.bodyA, B = this.bodyB;
      const vpAx = A.vx - A.w * this.rAy, vpAy = A.vy + A.w * this.rAx, vpBx = B.vx - B.w * this.rBy, vpBy = B.vy + B.w * this.rBx;
      const Cdot = -(this.uAx * vpAx + this.uAy * vpAy) - this.ratio * (this.uBx * vpBx + this.uBy * vpBy);
      const imp = -this.mass * Cdot; this.impulse += imp;
      const PAx = -imp * this.uAx, PAy = -imp * this.uAy, PBx = -this.ratio * imp * this.uBx, PBy = -this.ratio * imp * this.uBy;
      A.vx += this.mA * PAx; A.vy += this.mA * PAy; A.w += this.iA * (this.rAx * PAy - this.rAy * PAx);
      B.vx += this.mB * PBx; B.vy += this.mB * PBy; B.w += this.iB * (this.rBx * PBy - this.rBy * PBx);
    }
    solvePosition() {
      const A = this.bodyA, B = this.bodyB; lever(this);
      let uAx = A.cx + this.rAx - this.groundA.x, uAy = A.cy + this.rAy - this.groundA.y, uBx = B.cx + this.rBx - this.groundB.x, uBy = B.cy + this.rBy - this.groundB.y;
      const lA = Math.sqrt(uAx * uAx + uAy * uAy), lB = Math.sqrt(uBx * uBx + uBy * uBy);
      if (lA > 10 * LIN_SLOP) { uAx /= lA; uAy /= lA; } else uAx = uAy = 0;
      if (lB > 10 * LIN_SLOP) { uBx /= lB; uBy /= lB; } else uBx = uBy = 0;
      const ruA = this.rAx * uAy - this.rAy * uAx, ruB = this.rBx * uBy - this.rBy * uBx;
      const mAe = this.mA + this.iA * ruA * ruA, mBe = this.mB + this.iB * ruB * ruB, m = mAe + this.ratio * this.ratio * mBe, mass = m > 0 ? 1 / m : 0;
      const C = this.constant - lA - this.ratio * lB, imp = -mass * C;
      const PAx = -imp * uAx, PAy = -imp * uAy, PBx = -this.ratio * imp * uBx, PBy = -this.ratio * imp * uBy;
      A.cx += this.mA * PAx; A.cy += this.mA * PAy; A.a += this.iA * (this.rAx * PAy - this.rAy * PAx);
      B.cx += this.mB * PBx; B.cy += this.mB * PBy; B.a += this.iB * (this.rBx * PBy - this.rBy * PBx);
      return Math.abs(C) < LIN_SLOP;
    }
    /** Current rope lengths from each body to its ground anchor. */
    lengths() { const a = this.anchorA(), b = this.anchorB(); return [Math.hypot(a.x - this.groundA.x, a.y - this.groundA.y), Math.hypot(b.x - this.groundB.x, b.y - this.groundB.y)]; }
    reactionForce(invDt) { return { x: this.impulse * this.uBx * this.ratio * invDt, y: this.impulse * this.uBy * this.ratio * invDt }; }
  }

  // ======================================================================= gear (couples two angles: aA + ratio * aB = const)
  class GearJoint extends Joint {
    static get stateKeys() { return ['impulse']; }
    constructor(bodyA, bodyB, def) {
      super('gear', bodyA, bodyB);
      this.localAnchorA = { x: 0, y: 0 }; this.localAnchorB = { x: 0, y: 0 };
      this.ratio = def.ratio !== undefined ? def.ratio : -1; this.constant = bodyA.a + this.ratio * bodyB.a; this.impulse = 0;
      this.collideConnected = true;
    }
    init(dt, warm) {
      const A = this.bodyA, B = this.bodyB;
      this.iA = A.invI; this.iB = B.invI; const k = this.iA + this.ratio * this.ratio * this.iB; this.mass = k > 0 ? 1 / k : 0;
      if (warm) { A.w += this.iA * this.impulse; B.w += this.iB * this.ratio * this.impulse; } else this.impulse = 0;
    }
    solveVelocity() {
      const A = this.bodyA, B = this.bodyB, Cdot = A.w + this.ratio * B.w, imp = -this.mass * Cdot; this.impulse += imp;
      A.w += this.iA * imp; B.w += this.iB * this.ratio * imp;
    }
    solvePosition() {
      const A = this.bodyA, B = this.bodyB, C = A.a + this.ratio * B.a - this.constant, imp = -this.mass * C;
      A.a += this.iA * imp; B.a += this.iB * this.ratio * imp; return Math.abs(C) < ANG_SLOP;
    }
    reactionTorque(invDt) { return this.impulse * invDt; }
  }

  // ======================================================================= mouse (soft target pull on bodyB)
  class MouseJoint extends Joint {
    static get stateKeys() { return ['impulseX', 'impulseY', 'targetX', 'targetY']; }
    constructor(bodyA, bodyB, def) {
      super('mouse', bodyA, bodyB);
      this.targetX = def.target.x; this.targetY = def.target.y;
      this.localAnchorB = bodyB.getLocalPoint(def.target.x, def.target.y); this.localAnchorA = { x: 0, y: 0 };
      this.maxForce = def.maxForce || 1000 * bodyB.mass; this.frequencyHz = def.frequencyHz !== undefined ? def.frequencyHz : 5; this.dampingRatio = def.dampingRatio !== undefined ? def.dampingRatio : 0.7;
      this.impulseX = this.impulseY = 0; this.collideConnected = true;
    }
    setTarget(x, y) { this.targetX = x; this.targetY = y; }
    init(dt, warm) {
      const B = this.bodyB; lever2(this);
      const mass = B.mass, omega = U.TWO_PI * this.frequencyHz, d = 2 * mass * this.dampingRatio * omega, k = mass * omega * omega;
      let g = dt * (d + dt * k); this.gamma = g !== 0 ? 1 / g : 0; const beta = dt * k * this.gamma;
      this.invMassB = B.invMass; this.invIB = B.invI;
      const rBx = this.rBx, rBy = this.rBy;
      const k11 = B.invMass + B.invI * rBy * rBy + this.gamma, k12 = -B.invI * rBx * rBy, k22 = B.invMass + B.invI * rBx * rBx + this.gamma;
      const det = k11 * k22 - k12 * k12, id = det !== 0 ? 1 / det : 0;
      this.m11 = id * k22; this.m12 = -id * k12; this.m22 = id * k11;
      this.Cx = (B.cx + rBx - this.targetX) * beta; this.Cy = (B.cy + rBy - this.targetY) * beta;
      B.w *= 0.98;
      if (warm) { B.vx += B.invMass * this.impulseX; B.vy += B.invMass * this.impulseY; B.w += B.invI * (rBx * this.impulseY - rBy * this.impulseX); }
      else this.impulseX = this.impulseY = 0;
    }
    solveVelocity(dt) {
      const B = this.bodyB, rBx = this.rBx, rBy = this.rBy;
      const Cdx = B.vx - B.w * rBy, Cdy = B.vy + B.w * rBx;
      const bx = -(Cdx + this.Cx + this.gamma * this.impulseX), by = -(Cdy + this.Cy + this.gamma * this.impulseY);
      let ix = this.m11 * bx + this.m12 * by, iy = this.m12 * bx + this.m22 * by;
      const ox = this.impulseX, oy = this.impulseY; this.impulseX += ix; this.impulseY += iy;
      const maxI = dt * this.maxForce, l2 = this.impulseX * this.impulseX + this.impulseY * this.impulseY;
      if (l2 > maxI * maxI) { const s = maxI / Math.sqrt(l2); this.impulseX *= s; this.impulseY *= s; }
      ix = this.impulseX - ox; iy = this.impulseY - oy;
      B.vx += B.invMass * ix; B.vy += B.invMass * iy; B.w += B.invI * (rBx * iy - rBy * ix);
    }
    solvePosition() { return true; }
    anchorA() { return { x: this.targetX, y: this.targetY }; }
    reactionForce(invDt) { return { x: this.impulseX * invDt, y: this.impulseY * invDt }; }
  }
  function lever2(j) { const B = j.bodyB, c = Math.cos(B.a), s = Math.sin(B.a), x = j.localAnchorB.x - B.lcx, y = j.localAnchorB.y - B.lcy; j.rBx = c * x - s * y; j.rBy = s * x + c * y; }

  const TYPES = { revolute: RevoluteJoint, distance: DistanceJoint, rope: RopeJoint, prismatic: PrismaticJoint, weld: WeldJoint, wheel: WheelJoint, pulley: PulleyJoint, gear: GearJoint, mouse: MouseJoint };
  function create(type, bodyA, bodyB, def) {
    const C = TYPES[type]; if (!C) throw new Error('unknown joint type ' + type);
    return new C(bodyA, bodyB, def || {});
  }

  return { Joint, RevoluteJoint, DistanceJoint, RopeJoint, PrismaticJoint, WeldJoint, WheelJoint, PulleyJoint, GearJoint, MouseJoint, create, solve33, solve22 };
});
