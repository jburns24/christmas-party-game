import React from "react";

const FLAKES = Array.from({ length: 18 }, (_, i) => ({
  id: i,
  left: `${(i * 5.7 + 2) % 98}%`,
  delay: `${(i * 1.1) % 9}s`,
  duration: `${10 + (i % 6) * 2.5}s`,
  size: `${10 + (i % 4) * 4}px`,
  opacity: 0.16 + (i % 4) * 0.08,
}));

export const Snowfall: React.FC = React.memo(() => (
  <div className="snowfall" aria-hidden="true">
    {FLAKES.map((f) => (
      <span
        key={f.id}
        className="snowflake"
        style={{
          left: f.left,
          animationDelay: f.delay,
          animationDuration: f.duration,
          fontSize: f.size,
          opacity: f.opacity,
        }}
      >
        ❄
      </span>
    ))}
  </div>
));
