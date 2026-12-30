import { useEffect, useState } from "react";

export type ViewportMode = "mobile" | "tablet" | "desktop";

export function useViewportMode(): ViewportMode {
  const [mode, setMode] = useState<ViewportMode>("desktop");

  useEffect(() => {
    const update = () => {
      if (window.innerWidth >= 1280) {
        setMode("desktop");
      } else if (window.innerWidth >= 768) {
        setMode("tablet");
      } else {
        setMode("mobile");
      }
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  return mode;
}
