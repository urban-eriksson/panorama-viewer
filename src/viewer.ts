import { HeadingSource, requestOrientationPermission, wrapDelta } from "./motion";

/**
 * How many degrees of the real world one image-height of panorama covers.
 * iPhone panos are stitched from portrait frames of the main camera, whose
 * vertical field of view (after the stitcher's crop) is around this. It sets
 * how far you have to turn to pan across the picture in motion mode.
 */
const DEGREES_PER_HEIGHT = 55;

/** Low-pass factor for motion mode; higher is snappier, lower is calmer. */
const MOTION_SMOOTHING = 0.22;

/**
 * Pinch/double-tap zoom limits. MAX_ZOOM is a multiple of the fit-to-height
 * size; MAX_UPSCALE caps how many CSS px one photo pixel may grow to, so a
 * low-res picture can't be blown up into mush indefinitely.
 */
const MAX_ZOOM = 12;
const MAX_UPSCALE = 4;
const DOUBLE_TAP_ZOOM = 2.5;
const DOUBLE_TAP_MS = 300;

function $<T extends Element>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as unknown as T;
}

export class Viewer {
  private root = $<HTMLElement>("viewer");
  private scroll = $<HTMLElement>("scroll");
  private img = $<HTMLImageElement>("pano");
  private overlay = $<HTMLElement>("overlay");
  private counter = $<HTMLElement>("counter");
  private closeBtn = $<HTMLButtonElement>("close");
  private motionBtn = $<HTMLButtonElement>("motion");
  private prevBtn = $<HTMLButtonElement>("prev");
  private nextBtn = $<HTMLButtonElement>("next");
  private minimap = $<HTMLElement>("minimap");
  private minimapImg = $<HTMLImageElement>("minimap-img");
  private minimapWin = $<HTMLElement>("minimap-win");
  private toastEl = $<HTMLElement>("toast");

  private files: File[] = [];
  private index = 0;
  private url: string | null = null;
  private toastTimer = 0;

  private heading = new HeadingSource();
  private motionOn = false;
  private refHeading: number | null = null;
  private baseScroll = 0;
  private targetScroll = 0;
  private currentScroll = 0;
  private lastWritten = -1;
  private touching = false;
  private raf = 0;

  private pinch: { dist0: number; h0: number; rx: number; ry: number } | null = null;
  private lastTap: { t: number; x: number; y: number } | null = null;
  private tapTimer = 0;
  private zoomAnim = 0;

  private onClose: () => void;

  constructor(onClose: () => void) {
    this.onClose = onClose;

    this.closeBtn.addEventListener("click", () => this.close());
    this.prevBtn.addEventListener("click", () => this.show(this.index - 1));
    this.nextBtn.addEventListener("click", () => this.show(this.index + 1));
    this.motionBtn.addEventListener("click", () => void this.toggleMotion());
    this.scroll.addEventListener("click", (e) => this.onTap(e.clientX, e.clientY));

    this.scroll.addEventListener("scroll", () => this.onScroll(), { passive: true });
    this.scroll.addEventListener("touchstart", (e) => this.onTouchStart(e), { passive: true });
    this.scroll.addEventListener("touchend", (e) => this.onTouchEnd(e), { passive: true });
    this.scroll.addEventListener("touchcancel", (e) => this.onTouchEnd(e), { passive: true });
    // Safari's own pinch handling; belt and braces alongside user-scalable=no.
    this.scroll.addEventListener("gesturestart", (e) => e.preventDefault());

    this.img.addEventListener("load", () => this.onImageLoad());
    this.img.addEventListener("error", () =>
      this.toast("Couldn't open that photo. Safari can show HEIC; other browsers may not."),
    );

    // Keep the same part of the picture in view when the phone rotates.
    let lastWidth = this.scroll.clientWidth;
    new ResizeObserver(() => {
      const w = this.scroll.clientWidth;
      if (w === lastWidth || !this.isOpen()) return;
      const frac = this.centerFraction();
      lastWidth = w;
      requestAnimationFrame(() => this.setCenterFraction(frac));
    }).observe(this.scroll);

    document.addEventListener("keydown", (e) => {
      if (!this.isOpen()) return;
      if (e.key === "Escape") this.close();
      else if (e.key === "ArrowLeft" && e.shiftKey) this.show(this.index - 1);
      else if (e.key === "ArrowRight" && e.shiftKey) this.show(this.index + 1);
      else if (e.key === "ArrowLeft") this.scroll.scrollBy({ left: -200, behavior: "smooth" });
      else if (e.key === "ArrowRight") this.scroll.scrollBy({ left: 200, behavior: "smooth" });
    });
  }

  isOpen() {
    return !this.root.hidden;
  }

  open(files: File[]) {
    if (files.length === 0) return;
    this.files = files;
    this.root.hidden = false;
    this.overlay.classList.remove("is-hidden");
    this.show(0);
  }

  close() {
    this.setMotion(false);
    this.releaseUrl();
    this.img.removeAttribute("src");
    this.minimapImg.removeAttribute("src");
    this.root.hidden = true;
    this.files = [];
    this.onClose();
  }

  private show(i: number) {
    if (i < 0 || i >= this.files.length) return;
    this.index = i;
    const file = this.files[i]!;
    this.releaseUrl();
    this.url = URL.createObjectURL(file);
    this.img.style.height = "";
    this.img.src = this.url;
    this.minimapImg.src = this.url;

    this.counter.textContent = `${i + 1} / ${this.files.length}`;
    this.prevBtn.disabled = i === 0;
    this.nextBtn.disabled = i === this.files.length - 1;
    // A new picture gets a fresh anchor so it opens centred and turning starts from here.
    this.refHeading = null;
  }

  private releaseUrl() {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
  }

  private onImageLoad() {
    const fits = this.scroll.scrollWidth <= this.scroll.clientWidth + 1;
    this.minimap.hidden = fits;
    this.setCenterFraction(0.5);
    this.updateMinimap();
  }

  // ----- scroll bookkeeping -----

  private centerFraction() {
    const { scrollLeft, clientWidth, scrollWidth } = this.scroll;
    return scrollWidth ? (scrollLeft + clientWidth / 2) / scrollWidth : 0.5;
  }

  private setCenterFraction(frac: number) {
    const { clientWidth, scrollWidth } = this.scroll;
    const left = frac * scrollWidth - clientWidth / 2;
    this.scroll.scrollLeft = left;
    this.currentScroll = this.targetScroll = this.baseScroll = this.scroll.scrollLeft;
    this.lastWritten = this.scroll.scrollLeft;
    this.refHeading = null;
  }

  private onScroll() {
    this.updateMinimap();
    if (!this.motionOn) return;
    // Anything we didn't write ourselves is the user dragging: move the anchor with them.
    const now = this.scroll.scrollLeft;
    if (Math.abs(now - this.lastWritten) > 1) {
      this.baseScroll += now - this.lastWritten;
      this.currentScroll = this.targetScroll = now;
      this.lastWritten = now;
    }
  }

  // ----- touch: tap, double tap, pinch -----

  private onTap(x: number, y: number) {
    const now = performance.now();
    const last = this.lastTap;
    if (last && now - last.t < DOUBLE_TAP_MS && Math.hypot(x - last.x, y - last.y) < 40) {
      clearTimeout(this.tapTimer);
      this.lastTap = null;
      this.toggleZoomAt(x, y);
      return;
    }
    this.lastTap = { t: now, x, y };
    clearTimeout(this.tapTimer);
    // Wait long enough to know it wasn't the first half of a double tap.
    this.tapTimer = window.setTimeout(() => {
      this.overlay.classList.toggle("is-hidden");
    }, DOUBLE_TAP_MS);
  }

  private onTouchStart(e: TouchEvent) {
    this.touching = true;
    if (e.touches.length !== 2) return;
    const [a, b] = [e.touches[0]!, e.touches[1]!];
    const rect = this.img.getBoundingClientRect();
    const midX = (a.clientX + b.clientX) / 2;
    const midY = (a.clientY + b.clientY) / 2;
    this.pinch = {
      dist0: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      h0: rect.height,
      rx: (midX - rect.left) / rect.width,
      ry: (midY - rect.top) / rect.height,
    };
    cancelAnimationFrame(this.zoomAnim);
    // Non-passive, and only for the duration of the pinch so one-finger
    // scrolling never waits on us. A two-finger move is ours, not the browser's.
    this.scroll.addEventListener("touchmove", this.onPinchMove, { passive: false });
  }

  private onPinchMove = (e: TouchEvent) => this.onTouchMove(e);

  private onTouchMove(e: TouchEvent) {
    if (!this.pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const [a, b] = [e.touches[0]!, e.touches[1]!];
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const midX = (a.clientX + b.clientX) / 2;
    const midY = (a.clientY + b.clientY) / 2;
    this.setZoom(
      this.pinch.h0 * (dist / this.pinch.dist0),
      this.pinch.rx,
      this.pinch.ry,
      midX,
      midY,
    );
  }

  private onTouchEnd(e: TouchEvent) {
    if (e.touches.length < 2 && this.pinch) {
      this.pinch = null;
      this.scroll.removeEventListener("touchmove", this.onPinchMove);
    }
    if (e.touches.length === 0) this.touching = false;
  }

  private fitHeight() {
    return this.scroll.clientHeight;
  }

  private maxHeight() {
    const fit = this.fitHeight();
    const native = this.img.naturalHeight * MAX_UPSCALE || fit * MAX_ZOOM;
    return Math.max(fit, Math.min(fit * MAX_ZOOM, native));
  }

  /**
   * Resize the picture to `height` CSS px, keeping image point (rx, ry) — as
   * fractions of its size — under viewport point (vx, vy).
   */
  private setZoom(height: number, rx: number, ry: number, vx: number, vy: number) {
    const fit = this.fitHeight();
    const h = Math.min(this.maxHeight(), Math.max(fit, height));
    this.img.style.height = h <= fit + 0.5 ? "" : `${h}px`;
    const box = this.scroll.getBoundingClientRect();
    // Reading offsetWidth forces layout so the new size is in effect.
    const w = this.img.offsetWidth;
    const hh = this.img.offsetHeight;
    this.scroll.scrollLeft = this.img.offsetLeft + rx * w - (vx - box.left);
    this.scroll.scrollTop = this.img.offsetTop + ry * hh - (vy - box.top);
    // The horizontal anchor moved with the picture; motion continues from here.
    this.currentScroll = this.targetScroll = this.baseScroll = this.scroll.scrollLeft;
    this.lastWritten = this.scroll.scrollLeft;
    this.refHeading = null;
    this.updateMinimap();
  }

  private toggleZoomAt(vx: number, vy: number) {
    const rect = this.img.getBoundingClientRect();
    const rx = (vx - rect.left) / rect.width;
    const ry = (vy - rect.top) / rect.height;
    const fit = this.fitHeight();
    const from = rect.height;
    const to = from > fit + 0.5 ? fit : Math.min(this.maxHeight(), fit * DOUBLE_TAP_ZOOM);
    const start = performance.now();
    const duration = 180;
    cancelAnimationFrame(this.zoomAnim);
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - t) * (1 - t);
      this.setZoom(from + (to - from) * eased, rx, ry, vx, vy);
      if (t < 1) this.zoomAnim = requestAnimationFrame(step);
    };
    this.zoomAnim = requestAnimationFrame(step);
  }

  private minimapRaf = 0;
  private updateMinimap() {
    if (this.minimapRaf) return;
    this.minimapRaf = requestAnimationFrame(() => {
      this.minimapRaf = 0;
      const { scrollLeft, clientWidth, scrollWidth } = this.scroll;
      const w = this.minimapImg.clientWidth;
      if (!scrollWidth || !w) return;
      const winW = (clientWidth / scrollWidth) * w;
      const winX = (scrollLeft / scrollWidth) * w;
      this.minimapWin.style.width = `${winW}px`;
      this.minimapWin.style.transform = `translateX(${winX}px)`;
    });
  }

  // ----- motion mode -----

  private async toggleMotion() {
    if (this.motionOn) {
      this.setMotion(false);
      return;
    }
    const perm = await requestOrientationPermission();
    if (perm === "unsupported") {
      this.toast("This device doesn't report orientation, so motion isn't available.");
      return;
    }
    if (perm === "denied") {
      this.toast(
        "Motion needs access to the phone's orientation. Reload the page to be asked again.",
      );
      return;
    }
    this.setMotion(true);
  }

  private setMotion(on: boolean) {
    if (on === this.motionOn) return;
    this.motionOn = on;
    this.motionBtn.setAttribute("aria-pressed", String(on));
    if (on) {
      this.refHeading = null;
      this.baseScroll = this.currentScroll = this.targetScroll = this.scroll.scrollLeft;
      this.lastWritten = this.scroll.scrollLeft;
      this.heading.start((h) => this.onHeading(h));
      this.raf = requestAnimationFrame(() => this.tick());
    } else {
      this.heading.stop();
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private onHeading(h: number) {
    if (this.refHeading == null) {
      this.refHeading = h;
      this.baseScroll = this.scroll.scrollLeft;
      return;
    }
    // Scales with zoom so a turn still covers the same slice of the picture.
    const pxPerDeg = this.img.offsetHeight / DEGREES_PER_HEIGHT;
    const max = this.scroll.scrollWidth - this.scroll.clientWidth;
    const target = this.baseScroll + wrapDelta(h, this.refHeading) * pxPerDeg;
    this.targetScroll = Math.min(max, Math.max(0, target));
  }

  private tick() {
    this.raf = requestAnimationFrame(() => this.tick());
    if (this.touching) return;
    const diff = this.targetScroll - this.currentScroll;
    if (Math.abs(diff) < 0.05) return;
    this.currentScroll += diff * MOTION_SMOOTHING;
    this.scroll.scrollLeft = this.currentScroll;
    this.lastWritten = this.scroll.scrollLeft;
  }

  // ----- feedback -----

  private toast(msg: string) {
    this.toastEl.textContent = msg;
    this.toastEl.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toastEl.hidden = true), 4000);
  }
}
