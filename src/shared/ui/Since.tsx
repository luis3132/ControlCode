import { useEffect, useState } from "react";

/** El tiempo desde `at`, que avanza solo mientras se muestra. `format` recibe los ms. */
export function Since({ at, format }: { at: number; format: (ms: number) => string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return <>{format(Math.max(0, now - at))}</>;
}
