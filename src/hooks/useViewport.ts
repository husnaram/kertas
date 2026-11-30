import { useEffect, useState } from "react";

const FALLBACK_VIEWPORT = { width: 1280, height: 800 };

function readViewport() {
  if (typeof window === "undefined") return FALLBACK_VIEWPORT;
  return { width: window.innerWidth, height: window.innerHeight };
}

/** Tracks `window.innerWidth` and `window.innerHeight` across resizes. */
export function useViewport() {
  const [size, setSize] = useState(readViewport);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let frame = 0;

    function onResize() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const next = readViewport();
        setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
      });
    }

    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return size;
}
