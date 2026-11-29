/* LOOM - view.js : the infinite canvas camera. Screen = world * z + (x, y). Zoom is eased towards a target so the wheel feels smooth,
 * and always keeps the world point under the cursor fixed. */
(function () {
  'use strict';
  const L = (window.Loom = window.Loom || {});
  const MIN = 0.02, MAX = 64;
  const view = {
    x: 0, y: 0, z: 1, tz: 1, ax: 0, ay: 0, w: 800, h: 600, dirty: true, anim: false,
    clampZ: (z) => Math.min(MAX, Math.max(MIN, z)),
    toWorld(sx, sy) { return { x: (sx - this.x) / this.z, y: (sy - this.y) / this.z }; },
    toScreen(wx, wy) { return { x: wx * this.z + this.x, y: wy * this.z + this.y }; },
    visible() { return { x: -this.x / this.z, y: -this.y / this.z, w: this.w / this.z, h: this.h / this.z }; },
    resize(w, h) { this.w = w; this.h = h; this.touch(); },
    touch() { this.dirty = true; if (this.onchange) this.onchange(); },
    panBy(dx, dy) { this.x += dx; this.y += dy; this.touch(); },
    /** zoom by a factor about a screen point (eased) */
    zoomAt(sx, sy, factor) { this.tz = this.clampZ(this.tz * factor); this.ax = sx; this.ay = sy; this.anim = true; this.touch(); },
    /** set zoom immediately about a screen point (pinch) */
    zoomNow(sx, sy, z) {
      z = this.clampZ(z); const wp = this.toWorld(sx, sy);
      this.z = this.tz = z; this.x = sx - wp.x * z; this.y = sy - wp.y * z; this.anim = false; this.touch();
    },
    /** advance the easing; returns true while still moving */
    step() {
      if (!this.anim) return false;
      const wp = this.toWorld(this.ax, this.ay), d = this.tz - this.z;
      if (Math.abs(d) < this.tz * 0.0008) this.z = this.tz, this.anim = false; else this.z += d * 0.28;
      this.x = this.ax - wp.x * this.z; this.y = this.ay - wp.y * this.z; this.dirty = true;
      return this.anim;
    },
    /** frame a world box with padding (px); animate=true eases there */
    fit(box, pad, animate) {
      if (!box || !(box.w > 0 || box.h > 0)) return;
      pad = pad === undefined ? 80 : pad;
      const z = this.clampZ(Math.min((this.w - pad * 2) / Math.max(box.w, 1), (this.h - pad * 2) / Math.max(box.h, 1), 8));
      const tx = this.w / 2 - (box.x + box.w / 2) * z, ty = this.h / 2 - (box.y + box.h / 2) * z;
      if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { this.z = this.tz = z; this.x = tx; this.y = ty; this.anim = false; this.touch(); return; }
      const z0 = this.z, x0 = this.x, y0 = this.y, t0 = performance.now(); this.anim = false;
      const tick = (now) => {
        const k = Math.min(1, (now - t0) / 380), e = 1 - Math.pow(1 - k, 3);
        this.z = this.tz = z0 + (z - z0) * e; this.x = x0 + (tx - x0) * e; this.y = y0 + (ty - y0) * e; this.touch();
        if (k < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    zoomTo(z, animate) { this.zoomAt(this.w / 2, this.h / 2, z / this.tz); if (!animate) { this.z = this.tz; this.anim = false; this.touch(); } },
  };
  L.view = view;
})();
