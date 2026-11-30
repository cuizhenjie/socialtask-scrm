"use client";

import {useEffect, useRef, useState} from "react";

/** Optional decoration. Never replaces or captures live DOM. */
export function TechnologyArt() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"fallback" | "ready">("fallback");

  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const desktop = window.matchMedia("(min-width: 851px) and (hover: hover) and (pointer: fine)");
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let version = 0;
    let release: (() => void) | undefined;
    let pause = 0;
    function mount() {
      const token = ++version;
      release?.();
      release = undefined;
      setState("fallback");
      if (!desktop.matches || motion.matches || !target) return;
      void import("./canvasui/wireframe-engine").then(({createWireframeObject}) => {
        if (token !== version) return;
        const instance = createWireframeObject({canvas: target}, {
          src: "/brand/workspace-mark.svg", lineColor: "#78a6ff", nodeColor: "#aad9ff",
          lineWidth: 1.1, opacity: 0.75, glow: 0.25, depth: 0.12, scale: 3.2,
          hiddenLines: 0.23, topology: 0, scan: 0, floatIntensity: 0, rotationIntensity: 0,
          orbit: false, zoom: false, autoRotate: false, renderOnDemand: true,
          onLoad: () => { if (token === version) setState("ready"); },
          onError: () => { if (token === version) setState("fallback"); },
        });
        if (instance) release = () => instance.destroy();
      }).catch(() => { if (token === version) setState("fallback"); });
    }
    function lost() { setState("fallback"); }
    pause = window.requestAnimationFrame(mount);
    target.addEventListener("webglcontextlost", lost);
    desktop.addEventListener("change", mount);
    motion.addEventListener("change", mount);
    return () => {
      version++;
      cancelAnimationFrame(pause);
      release?.();
      target.removeEventListener("webglcontextlost", lost);
      desktop.removeEventListener("change", mount);
      motion.removeEventListener("change", mount);
    };
  }, []);

  return <div className="technology-art" data-canvas-state={state} aria-hidden="true">
    <svg viewBox="0 0 540 380" fill="none" aria-hidden="true">
      <g stroke="#5687df" strokeWidth="1.4">
        <path d="M290 52 476 145v90l-186 93-186-93v-90z"/>
        <path d="m290 78 156 79v65l-156 79-156-79v-65z"/>
        <path d="m290 111 124 62v33l-124 62-124-62v-33z"/>
        <path d="m290 142 95 48-95 47-95-47z"/>
        <path d="M37 190h67m372 0h46M290 24v28m0 275v38" strokeDasharray="3 7"/>
      </g>
      <g fill="#8abaff">
        <circle cx="290" cy="52" r="4"/><circle cx="104" cy="190" r="4"/>
        <circle cx="476" cy="190" r="4"/><circle cx="290" cy="328" r="4"/>
      </g>
    </svg>
    <canvas ref={canvas}/>
  </div>;
}
