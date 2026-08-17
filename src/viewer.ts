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

  private onClose: () => void;

  constructor(onClose: () => void) {
    this.onClose = onClose;

    this.closeBtn.addEventListener("click", () => this.close());
    this.prevBtn.addEventListener("click", () => this.show(this.index - 1));
    this.nextBtn.addEventListener("click", () => this.show(this.index + 1));
    this.motionBtn.addEventListener("click", () => void this.toggleMotion());
    this.scroll.addEventListener("click", () => this.overlay.classList.toggle("is-hidden"));

    this.scroll.addEventListener("scroll", () => this.onScroll(), { passive: true });
    this.scroll.addEventListener("touchstart", () => (this.touching = true), { passive: true });
    this.scroll.addEventListener("touchend", () => this.onTouchEnd(), { passive: true });
    this.scroll.addEventListener("touchcancel", () => this.onTouchEnd(), { passive: true });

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

  private onTouchEnd() {
    this.touching = false;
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
    const pxPerDeg = this.scroll.clientHeight / DEGREES_PER_HEIGHT;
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
