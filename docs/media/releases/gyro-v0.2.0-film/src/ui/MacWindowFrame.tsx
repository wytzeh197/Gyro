import React from "react";
import { Img, staticFile } from "remotion";

/**
 * Photorealistic macOS light-mode hardware window frame around REAL Gyro v0.2.0 screenshots.
 * Keeps pixel-perfect crispness with layered contact + ambient studio shadows and specular edge.
 */
export const MacWindowFrame: React.FC<{
  src: string;
  width?: number;
  height?: number;
  sheenX?: number;
}> = ({ src, width = 1220, height = 782, sheenX = -900 }) => {
  return (
    <div
      style={{
        width,
        height,
        borderRadius: 20,
        backgroundColor: "#FFFFFF",
        border: "1px solid rgba(16, 17, 20, 0.12)",
        boxShadow:
          "0 1px 2px rgba(16, 17, 20, 0.06), 0 18px 40px -10px rgba(16, 17, 20, 0.12), 0 48px 110px -22px rgba(16, 17, 20, 0.22)",
        position: "relative",
        overflow: "hidden",
      }}
    >
      {/* Real Gyro v0.2.0 UI Screenshot */}
      <Img
        src={staticFile(src)}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          display: "block",
        }}
      />

      {/* Native macOS traffic lights pinned accurately to Gyro's top-left titlebar chrome */}
      <div
        style={{
          position: "absolute",
          top: 15,
          left: 16,
          display: "flex",
          gap: 8,
          zIndex: 4,
          pointerEvents: "none",
        }}
      >
        <div
          style={{
            width: 12,
            height: 12,
            borderRadius: "50%",
            backgroundColor: "#FF5F57",
            border: "0.5px solid rgba(0, 0, 0, 0.12)",
          }}
        />
        <div
          style={{
            width: 12,
            height: 12,
            borderRadius: "50%",
            backgroundColor: "#FEBC2E",
            border: "0.5px solid rgba(0, 0, 0, 0.12)",
          }}
        />
        <div
          style={{
            width: 12,
            height: 12,
            borderRadius: "50%",
            backgroundColor: "#28C840",
            border: "0.5px solid rgba(0, 0, 0, 0.12)",
          }}
        />
      </div>

      {/* Subtle top-edge specular hairline highlight */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: 20,
          boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.85)",
          pointerEvents: "none",
          zIndex: 5,
        }}
      />

      {/* Subtle diagonal cinema glass sheen */}
      <div
        style={{
          position: "absolute",
          inset: -120,
          background:
            "linear-gradient(118deg, transparent 42%, rgba(255, 255, 255, 0.22) 50%, transparent 58%)",
          translate: `${sheenX.toFixed(1)}px 0px`,
          pointerEvents: "none",
          zIndex: 6,
        }}
      />
    </div>
  );
};
