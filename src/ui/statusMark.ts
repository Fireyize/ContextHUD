export type StatusMarkState = "pending" | "running" | "done" | "failed" | "cancelled";

export interface StatusMarkOptions {
  readonly status?: StatusMarkState;
  readonly progress?: number;
  readonly size?: number;
  readonly strokeWidth?: number;
  readonly dashes?: number;
  readonly spinDuration?: number;
  readonly arcLength?: number;
  readonly drawDuration?: number;
  readonly fillOpacity?: number;
  readonly color?: string;
  readonly doneColor?: string;
  readonly errorColor?: string;
}

const CHECK_PATH = "M7.5 12.25 10.5 15.25 16.75 8.75";
const CROSS_PATH = "M8.5 8.5 15.5 15.5M15.5 8.5 8.5 15.5";
const IDLE_DASH = 0.3;
const MORPH_MS = 300;
const UI_MS = 300;

const SPOKEN: Readonly<Record<StatusMarkState, string>> = {
  pending: "Pending",
  running: "In progress",
  done: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const sampleX = (u: number): number => ((1 - 3 * x2 + 3 * x1) * u + (3 * x2 - 6 * x1)) * u * u + 3 * x1 * u;
  const sampleY = (u: number): number => ((1 - 3 * y2 + 3 * y1) * u + (3 * y2 - 6 * y1)) * u * u + 3 * y1 * u;
  const slopeX = (u: number): number => 3 * (1 - 3 * x2 + 3 * x1) * u * u + 2 * (3 * x2 - 6 * x1) * u + 3 * x1;

  return (t: number): number => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let u = t;
    for (let i = 0; i < 6; i += 1) {
      const err = sampleX(u) - t;
      const d = slopeX(u);
      if (Math.abs(err) < 1e-5 || Math.abs(d) < 1e-6) break;
      u = clamp01(u - err / d);
    }
    return sampleY(u);
  };
}

const easeMorph = cubicBezier(0.77, 0, 0.175, 1);
const easeUi = cubicBezier(0.22, 1, 0.36, 1);

interface Tween {
  readonly from: number;
  readonly to: number;
  readonly startMs: number;
  readonly durationMs: number;
  readonly ease: (t: number) => number;
  readonly onComplete?: () => void;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

export function renderStatusMarkMarkup(options: StatusMarkOptions = {}): string {
  const status = options.status ?? "pending";
  const size = options.size ?? 20;
  const strokeWidth = options.strokeWidth ?? 2;
  const dashes = Math.max(1, options.dashes ?? 8);
  const arcLength = options.arcLength ?? 0.68;
  const drawDuration = options.drawDuration ?? 240;
  const fillOpacity = options.fillOpacity ?? 0.06;
  const r = 10 - strokeWidth / 2;
  const C = 2 * Math.PI * r;
  const P = C / dashes;

  const determinate = status === "running" && typeof options.progress === "number" && Number.isFinite(options.progress);
  const indeterminate = status === "running" && !determinate;
  const solid = status === "running" || status === "done" || status === "failed";
  const targetArc = indeterminate ? arcLength : determinate ? clamp01(options.progress!) : 1;
  const m = solid ? 1 : 0;
  const dash = Math.max(0, IDLE_DASH * P + (targetArc * C - IDLE_DASH * P) * m);
  const gap = Math.max(0, (1 - IDLE_DASH) * P + ((1 - targetArc) * C - (1 - IDLE_DASH) * P) * m);

  const spoken =
    SPOKEN[status] + (determinate ? `, ${Math.round(clamp01(options.progress!) * 100)}%` : "");

  const styleParts = [
    `--sm-size:${size}px`,
    `--sm-stroke:${strokeWidth}`,
    `--sm-fill:${fillOpacity}`,
    `--sm-draw:${drawDuration}ms`,
  ];
  if (options.color) styleParts.push(`--sm-color:${options.color}`);
  if (options.doneColor) styleParts.push(`--sm-done:${options.doneColor}`);
  if (options.errorColor) styleParts.push(`--sm-error:${options.errorColor}`);

  return `<span class="status-mark" data-status="${status}"${indeterminate ? ' data-indeterminate=""' : ""} style="${styleParts.join(";")}">
    <svg class="status-mark__glyph" viewBox="0 0 24 24" width="${size}" height="${size}" role="img" aria-label="${spoken}">
      <circle class="status-mark__track" cx="12" cy="12" r="${r}" transform="rotate(-90 12 12)" />
      <circle class="status-mark__ring" cx="12" cy="12" r="${r}" transform="rotate(-90 12 12)" stroke-dasharray="${dash} ${gap}" stroke-dashoffset="0" />
      <path class="status-mark__check" d="${CHECK_PATH}" pathLength="1" />
      <path class="status-mark__cross" d="${CROSS_PATH}" pathLength="1" />
    </svg>
  </span>`;
}

/**
 * Animates a Shadow DOM StatusMark SVG in place, matching the React Bits StatusMark
 * dash-to-arc morph, indeterminate spin, ring unwind, and check/cross draw timing.
 */
export class StatusMarkController {
  private readonly root: HTMLElement;
  private readonly ring: SVGCircleElement | null;
  private readonly svg: SVGSVGElement | null;
  private readonly C: number;
  private readonly P: number;
  private readonly spinDuration: number;
  private readonly arcLength: number;

  private status: StatusMarkState;
  private progress: number | undefined;
  private modeValue: number;
  private arcValue: number;
  private travelValue = 0;

  private modeTween: Tween | null = null;
  private arcTween: Tween | null = null;
  private travelTween: Tween | null = null;
  private spinning = false;
  private spinOriginMs = 0;
  private spinOriginTravel = 0;
  private rafId: number | null = null;
  private gen = 0;

  constructor(root: HTMLElement, options: StatusMarkOptions = {}) {
    this.root = root;
    this.svg = root.querySelector<SVGSVGElement>(".status-mark__glyph");
    this.ring = root.querySelector<SVGCircleElement>(".status-mark__ring");
    const strokeWidth = options.strokeWidth ?? 2;
    const dashes = Math.max(1, options.dashes ?? 8);
    const r = 10 - strokeWidth / 2;
    this.C = 2 * Math.PI * r;
    this.P = this.C / dashes;
    this.spinDuration = options.spinDuration ?? 1100;
    this.arcLength = options.arcLength ?? 0.68;

    this.status = options.status ?? ((root.getAttribute("data-status") as StatusMarkState | null) ?? "pending");
    this.progress = options.progress;

    const { determinate, solid, targetArc, indeterminate } = this.computeTargets(this.status, this.progress);
    this.root.setAttribute("data-status", this.status);
    if (indeterminate) {
      this.root.setAttribute("data-indeterminate", "");
    } else {
      this.root.removeAttribute("data-indeterminate");
    }
    if (this.svg) {
      const spoken =
        SPOKEN[this.status] + (determinate ? `, ${Math.round(clamp01(this.progress!) * 100)}%` : "");
      this.svg.setAttribute("aria-label", spoken);
    }
    this.modeValue = solid ? 1 : 0;
    this.arcValue = targetArc;
    this.writeRing();

    if (indeterminate && !prefersReducedMotion()) {
      this.startSpin(performance.now());
    }
  }

  get element(): HTMLElement {
    return this.root;
  }

  get currentStatus(): StatusMarkState {
    return this.status;
  }

  setState(nextStatus: StatusMarkState, progress?: number): void {
    if (nextStatus === this.status && progress === this.progress) return;
    this.status = nextStatus;
    this.progress = progress;
    this.gen += 1;
    const currentGen = this.gen;

    const { determinate, indeterminate, solid, targetArc } = this.computeTargets(nextStatus, progress);
    this.root.setAttribute("data-status", nextStatus);
    if (indeterminate) {
      this.root.setAttribute("data-indeterminate", "");
    } else {
      this.root.removeAttribute("data-indeterminate");
    }
    if (this.svg) {
      const spoken =
        SPOKEN[nextStatus] + (determinate ? `, ${Math.round(clamp01(progress!) * 100)}%` : "");
      this.svg.setAttribute("aria-label", spoken);
    }

    if (prefersReducedMotion()) {
      this.stopRaf();
      this.spinning = false;
      this.modeTween = null;
      this.arcTween = null;
      this.travelTween = null;
      this.modeValue = solid ? 1 : 0;
      this.arcValue = targetArc;
      this.travelValue = 0;
      this.writeRing();
      return;
    }

    const now = performance.now();
    if (this.modeValue === 0) {
      this.arcValue = targetArc;
      this.arcTween = null;
    } else {
      this.arcTween = {
        from: this.arcValue,
        to: targetArc,
        startMs: now,
        durationMs: UI_MS,
        ease: easeUi,
      };
    }

    this.modeTween = {
      from: this.modeValue,
      to: solid ? 1 : 0,
      startMs: now,
      durationMs: MORPH_MS,
      ease: easeMorph,
    };

    if (indeterminate) {
      this.travelTween = null;
      this.startSpin(now);
    } else {
      this.spinning = false;
      const unit = determinate ? this.C : this.P;
      const to = Math.floor(this.travelValue / unit) * unit;
      this.travelTween = {
        from: this.travelValue,
        to,
        startMs: now,
        durationMs: UI_MS,
        ease: easeUi,
        onComplete: () => {
          if (this.gen === currentGen) {
            this.travelValue = 0;
            this.writeRing();
          }
        },
      };
    }

    this.ensureRaf();
  }

  destroy(): void {
    this.stopRaf();
    this.spinning = false;
    this.modeTween = null;
    this.arcTween = null;
    this.travelTween = null;
  }

  private computeTargets(status: StatusMarkState, progress?: number) {
    const determinate = status === "running" && typeof progress === "number" && Number.isFinite(progress);
    const indeterminate = status === "running" && !determinate;
    const solid = status === "running" || status === "done" || status === "failed";
    const targetArc = indeterminate ? this.arcLength : determinate ? clamp01(progress!) : 1;
    return { determinate, indeterminate, solid, targetArc };
  }

  private startSpin(now: number): void {
    this.spinning = true;
    this.spinOriginMs = now;
    this.spinOriginTravel = this.travelValue;
    this.ensureRaf();
  }

  private ensureRaf(): void {
    if (this.rafId !== null || typeof window === "undefined") return;
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  private stopRaf(): void {
    if (this.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private readonly tick = (now: number): void => {
    this.rafId = null;
    let active = false;

    if (this.modeTween) {
      const t = clamp01((now - this.modeTween.startMs) / this.modeTween.durationMs);
      this.modeValue = this.modeTween.from + (this.modeTween.to - this.modeTween.from) * this.modeTween.ease(t);
      if (t >= 1) {
        const done = this.modeTween.onComplete;
        this.modeTween = null;
        done?.();
      } else {
        active = true;
      }
    }

    if (this.arcTween) {
      const t = clamp01((now - this.arcTween.startMs) / this.arcTween.durationMs);
      this.arcValue = this.arcTween.from + (this.arcTween.to - this.arcTween.from) * this.arcTween.ease(t);
      if (t >= 1) {
        const done = this.arcTween.onComplete;
        this.arcTween = null;
        done?.();
      } else {
        active = true;
      }
    }

    if (this.spinning) {
      const elapsed = Math.max(0, now - this.spinOriginMs);
      this.travelValue = this.spinOriginTravel - (elapsed / this.spinDuration) * this.C;
      active = true;
    } else if (this.travelTween) {
      const t = clamp01((now - this.travelTween.startMs) / this.travelTween.durationMs);
      this.travelValue =
        this.travelTween.from + (this.travelTween.to - this.travelTween.from) * this.travelTween.ease(t);
      if (t >= 1) {
        const done = this.travelTween.onComplete;
        this.travelTween = null;
        done?.();
      } else {
        active = true;
      }
    }

    this.writeRing();

    if (active && this.root.isConnected) {
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  };

  private writeRing(): void {
    if (!this.ring) return;
    const m = this.modeValue;
    const a = this.arcValue;
    const dash = IDLE_DASH * this.P + (a * this.C - IDLE_DASH * this.P) * m;
    const gap = (1 - IDLE_DASH) * this.P + ((1 - a) * this.C - (1 - IDLE_DASH) * this.P) * m;
    this.ring.setAttribute("stroke-dasharray", `${Math.max(0, dash)} ${Math.max(0, gap)}`);
    this.ring.setAttribute("stroke-dashoffset", String(this.travelValue));
  }
}
