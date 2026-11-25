"use client";

import { forwardRef, useImperativeHandle, useRef } from "react";
import styles from "./Clock.module.css";

export type ClockHandle = {
  /** Show `seconds`. A running clock shows tenths; a landed one shows whole seconds, as block timestamps
   *  are, unless the clock was made with `tenths` (times counted in Base's 200 ms blocks). */
  show(seconds: number, landed: boolean): void;
};

/**
 * The stadium clock. It is written to directly, once per frame, instead of through React state,
 * so sixty updates a second cost nothing else on the page.
 */
export const Clock = forwardRef<ClockHandle, { label: string; tenths?: boolean }>(function Clock({ label, tenths }, ref) {
  const root = useRef<HTMLSpanElement>(null);
  const cells = useRef<(HTMLSpanElement | null)[]>([]);

  useImperativeHandle(ref, () => ({
    show(seconds, landed) {
      // in whole tenths, so 1.2 never shows as 1.1 from floating point
      const total = landed ? Math.round(seconds * 10) : Math.floor(seconds * 10 + 1e-6);
      const whole = Math.floor(total / 10);
      const text = [Math.floor(whole / 60), Math.floor((whole % 60) / 10), whole % 10, total % 10];
      [0, 2, 3, 5].forEach((cell, i) => {
        const el = cells.current[cell];
        if (el && el.textContent !== String(text[i])) el.textContent = String(text[i]);
      });
      if (root.current) root.current.dataset.landed = String(landed);
    },
  }));

  const cell = (i: number) => (el: HTMLSpanElement | null) => {
    cells.current[i] = el;
  };

  return (
    <span className={styles.clock} ref={root} role="timer" aria-label={label} data-landed="false" data-tenths-kept={tenths || undefined}>
      <span ref={cell(0)}>0</span>
      <span data-sep>:</span>
      <span ref={cell(2)}>0</span>
      <span ref={cell(3)}>0</span>
      <span data-sep data-tenths>
        .
      </span>
      <span ref={cell(5)} data-tenths>
        0
      </span>
    </span>
  );
});
