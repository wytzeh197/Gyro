import React from "react";
import { Easing } from "remotion";

export const EASE_WHIP = Easing.bezier(0.86, 0, 0.14, 1);
export const EASE_EXPO_OUT = Easing.bezier(0.12, 1, 0.24, 1);
export const EASE_SMOOTH = Easing.bezier(0.4, 0, 0.2, 1);
export const EASE_PUNCH = Easing.bezier(0.18, 0.92, 0.24, 1);

export type CameraRigProps = {
  zoom?: number;
  panX?: number;
  panY?: number;
  rotateX?: number;
  rotateY?: number;
  rotateZ?: number;
  perspective?: number;
  blurPx?: number;
  children: React.ReactNode;
};

/**
 * Virtual 3D Cinema Camera Rig for Remotion.
 * Applies perspective, 3D orbital tilt, perceptual macro zoom, lateral tracking,
 * and optional directional optical blur — keeping every scene alive with physical camera inertia.
 */
export const CameraRig: React.FC<CameraRigProps> = ({
  zoom = 1,
  panX = 0,
  panY = 0,
  rotateX = 0,
  rotateY = 0,
  rotateZ = 0,
  perspective = 1400,
  blurPx = 0,
  children,
}) => {
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        perspective: `${perspective}px`,
        perspectiveOrigin: "50% 50%",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "relative",
          width: 1920,
          height: 1080,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          transformStyle: "preserve-3d",
          transform: `scale(${zoom.toFixed(4)}) translate3d(${panX.toFixed(2)}px, ${panY.toFixed(2)}px, 0px) rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg) rotateZ(${rotateZ.toFixed(2)}deg)`,
          filter: blurPx > 0.08 ? `blur(${blurPx.toFixed(2)}px)` : undefined,
          willChange: "transform",
        }}
      >
        {children}
      </div>
    </div>
  );
};

/**
 * Ultra-subtle architectural light-mode gallery studio backdrop.
 * Shifts gently with camera parallax so macro tracking feels physically grounded.
 */
export const LightStudioBackdrop: React.FC<{
  parallaxX?: number;
  parallaxY?: number;
  tint?: string;
  cobaltIntensity?: number;
  coralIntensity?: number;
}> = ({
  parallaxX = 0,
  parallaxY = 0,
  tint = "#F7F7F5",
  cobaltIntensity = 0.09,
  coralIntensity = 0.06,
}) => {
  return (
    <div
      style={{
        position: "absolute",
        inset: -120,
        backgroundColor: tint,
        overflow: "hidden",
        pointerEvents: "none",
      }}
    >
      {/* Subtle architectural dot-grid for spatial parallax perception */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          backgroundImage:
            "radial-gradient(rgba(16, 17, 20, 0.075) 1.2px, transparent 1.2px)",
          backgroundSize: "44px 44px",
          transform: `translate3d(${(parallaxX * 0.14).toFixed(1)}px, ${(parallaxY * 0.14).toFixed(1)}px, 0px)`,
          opacity: 0.65,
        }}
      />

      {/* Top sunlit gallery vignette */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background:
            "radial-gradient(ellipse 90% 70% at 50% 0%, rgba(255, 255, 255, 0.92) 0%, transparent 72%)",
        }}
      />

      {/* Soft Gyro Cobalt & Coral studio bounce light */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: `radial-gradient(ellipse 58% 50% at 24% 38%, rgba(32, 86, 238, ${cobaltIntensity.toFixed(3)}) 0%, transparent 66%), radial-gradient(ellipse 52% 48% at 78% 62%, rgba(240, 90, 52, ${coralIntensity.toFixed(3)}) 0%, transparent 66%)`,
          transform: `translate3d(${(parallaxX * 0.08).toFixed(1)}px, ${(parallaxY * 0.08).toFixed(1)}px, 0px)`,
        }}
      />
    </div>
  );
};
