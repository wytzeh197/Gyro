import React from "react";
import { Easing, interpolate, useCurrentFrame } from "remotion";

export const EASE_EDITORIAL = Easing.bezier(0.22, 1, 0.36, 1);
export const EASE_DECISIVE = Easing.bezier(0.16, 1, 0.3, 1);
export const EASE_EXIT = Easing.bezier(0.4, 0, 0.2, 1);
export const EASE_WHIP = Easing.bezier(0.76, 0, 0.24, 1);
export const EASE_GLIDE_IN = Easing.bezier(0.12, 0.92, 0.24, 1);
export const EASE_GLIDE_OUT = Easing.bezier(0.65, 0, 0.88, 0.28);

/**
 * Exact 8.33% pace slowdown (13/12) at native 60fps:
 * Every 12 design frames render across 13 true 60fps frames with exact integer scene boundaries.
 */
export const PACE_SCALE = 13 / 12;

export const usePacedFrame = (): number => {
  return useCurrentFrame() / PACE_SCALE;
};

/**
 * Shared warm off-white light-mode canvas (#F8F8F6) rendered ONCE continuously
 * at the master composition level so ambient light washes and fine parallax dot grid
 * glide unbroken across every scene transition with zero hard resets.
 */
export const WarmLightCanvas: React.FC<{
  phaseOffset?: number;
  coolStrength?: number;
  warmStrength?: number;
  parallaxX?: number;
  parallaxY?: number;
  zoomParallax?: number;
}> = ({
  phaseOffset = 0,
  coolStrength = 0.125,
  warmStrength = 0.11,
  parallaxX = 0,
  parallaxY = 0,
  zoomParallax = 1,
}) => {
  const frame = usePacedFrame();
  const t = (frame + phaseOffset) / 60;

  const coolX = 24 + Math.sin(t * 0.32) * 7 + parallaxX * 0.012;
  const coolY = 29 + Math.cos(t * 0.26) * 6 + parallaxY * 0.012;
  const warmX = 76 + Math.cos(t * 0.29) * 7 - parallaxX * 0.01;
  const warmY = 67 + Math.sin(t * 0.24) * 6 - parallaxY * 0.01;

  // Modular dot-grid wrap so huge directional glides never run out of dots
  const dotX = ((parallaxX * 0.22) % 48 + 48) % 48;
  const dotY = ((parallaxY * 0.22) % 48 + 48) % 48;

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        backgroundColor: "#F8F8F6",
        overflow: "hidden",
        pointerEvents: "none",
        zIndex: 0,
      }}
    >
      {/* Ultra-whisper fine studio dot grid so continuous camera pans feel physically grounded */}
      <div
        style={{
          position: "absolute",
          inset: -96,
          backgroundImage:
            "radial-gradient(rgba(17, 17, 17, 0.052) 1.1px, transparent 1.1px)",
          backgroundSize: "48px 48px",
          transform: `scale(${(0.98 + 0.02 * zoomParallax).toFixed(4)}) translate3d(${dotX.toFixed(1)}px, ${dotY.toFixed(1)}px, 0px)`,
          opacity: 0.72,
        }}
      />

      {/* Subtle cool blue / soft lavender diffused radial wash */}
      <div
        style={{
          position: "absolute",
          inset: -160,
          background: `radial-gradient(ellipse 58% 54% at ${coolX.toFixed(2)}% ${coolY.toFixed(2)}%, rgba(126, 152, 248, ${coolStrength.toFixed(3)}) 0%, rgba(176, 162, 248, ${(coolStrength * 0.55).toFixed(3)}) 38%, transparent 72%)`,
        }}
      />

      {/* Subtle warm peach / coral diffused radial wash */}
      <div
        style={{
          position: "absolute",
          inset: -160,
          background: `radial-gradient(ellipse 56% 52% at ${warmX.toFixed(2)}% ${warmY.toFixed(2)}%, rgba(252, 164, 132, ${warmStrength.toFixed(3)}) 0%, rgba(248, 198, 172, ${(warmStrength * 0.52).toFixed(3)}) 40%, transparent 74%)`,
        }}
      />

      {/* Top gallery light lift */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background:
            "radial-gradient(ellipse 85% 58% at 50% 0%, rgba(255, 255, 255, 0.72) 0%, transparent 70%)",
        }}
      />
    </div>
  );
};

/**
 * Weighted 3D Cinema Camera layer positioned cleanly above WarmLightCanvas (zIndex: 2).
 * Includes whisper-subtle continuous stabilized gimbal drift so no frame ever feels frozen.
 */
export const CinemaCamera: React.FC<{
  zoom?: number;
  panX?: number;
  panY?: number;
  rotateX?: number;
  rotateY?: number;
  rotateZ?: number;
  perspective?: number;
  blurPx?: number;
  driftPhase?: number;
  driftAmount?: number;
  opacity?: number;
  children: React.ReactNode;
}> = ({
  zoom = 1,
  panX = 0,
  panY = 0,
  rotateX = 0,
  rotateY = 0,
  rotateZ = 0,
  perspective = 1500,
  blurPx = 0,
  driftPhase = 0,
  driftAmount = 1,
  opacity = 1,
  children,
}) => {
  const frame = usePacedFrame();
  const t = (frame + driftPhase) / 60;

  // Whisper-subtle continuous studio gimbal micro-drift (keeps every frame alive)
  const dX = Math.sin(t * 0.85) * 3.0 * driftAmount;
  const dY = Math.cos(t * 0.68) * 2.0 * driftAmount;
  const dRx = Math.sin(t * 0.55) * 0.35 * driftAmount;
  const dRy = Math.cos(t * 0.62) * 0.42 * driftAmount;

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 2,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        perspective: `${perspective}px`,
        perspectiveOrigin: "50% 50%",
        overflow: "hidden",
        opacity,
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
          transform: `scale(${zoom.toFixed(4)}) translate3d(${(panX + dX).toFixed(2)}px, ${(panY + dY).toFixed(2)}px, 0px) rotateX(${(rotateX + dRx).toFixed(2)}deg) rotateY(${(rotateY + dRy).toFixed(2)}deg) rotateZ(${rotateZ.toFixed(2)}deg)`,
          filter: blurPx > 0.08 ? `blur(${blurPx.toFixed(2)}px)` : undefined,
        }}
      >
        {children}
      </div>
    </div>
  );
};

/**
 * Editorial Light-Mode Tactile Pointer + Clicker Ring.
 * Crisp matte obsidian pointer (#111111) with pure white halo stroke,
 * weighted press compression, and dual-ring tactile click pulse.
 */
export const MinimalCursor: React.FC<{
  x: number;
  y: number;
  opacity?: number;
  clickProgress?: number; // 0 -> 1 over ~28 frames at 60fps
  ringColor?: string;
  tiltDeg?: number;
}> = ({
  x,
  y,
  opacity = 1,
  clickProgress = 0,
  ringColor = "#111111",
  tiltDeg = 0,
}) => {
  const activeClick = clickProgress > 0 && clickProgress < 1;

  const pressScale = activeClick
    ? interpolate(clickProgress, [0, 0.22, 0.58, 1], [1, 0.82, 1.03, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      })
    : 1;

  const ring1Scale = activeClick
    ? interpolate(clickProgress, [0, 1], [0.25, 2.45], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_DECISIVE,
      })
    : 0;
  const ring1Opacity = activeClick
    ? interpolate(clickProgress, [0, 0.14, 1], [0, 0.58, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      })
    : 0;

  const ring2Scale = activeClick
    ? interpolate(clickProgress, [0.08, 1], [0.2, 1.7], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_DECISIVE,
      })
    : 0;
  const ring2Opacity = activeClick
    ? interpolate(clickProgress, [0.08, 0.24, 1], [0, 0.3, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      })
    : 0;

  if (opacity <= 0.01) return null;

  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        translate: `${x.toFixed(1)}px ${y.toFixed(1)}px`,
        opacity,
        pointerEvents: "none",
        zIndex: 60,
      }}
    >
      {/* Primary tactile click ring */}
      {ring1Opacity > 0.01 && (
        <div
          style={{
            position: "absolute",
            left: -24,
            top: -24,
            width: 48,
            height: 48,
            borderRadius: "50%",
            border: `2px solid ${ringColor}`,
            scale: `${ring1Scale.toFixed(3)}`,
            opacity: ring1Opacity,
          }}
        />
      )}
      {/* Secondary soft echo ring */}
      {ring2Opacity > 0.01 && (
        <div
          style={{
            position: "absolute",
            left: -24,
            top: -24,
            width: 48,
            height: 48,
            borderRadius: "50%",
            backgroundColor: `${ringColor}18`,
            scale: `${ring2Scale.toFixed(3)}`,
            opacity: ring2Opacity,
          }}
        />
      )}
      {/* Minimalist macOS-inspired sculpted vector pointer */}
      <svg
        width="40"
        height="40"
        viewBox="0 0 36 36"
        style={{
          scale: `${pressScale.toFixed(3)}`,
          rotate: `${tiltDeg.toFixed(1)}deg`,
          transformOrigin: "4px 4px",
          filter: "drop-shadow(0 8px 16px rgba(17, 17, 17, 0.22))",
        }}
      >
        <path
          d="M4.5 3.5 L28.5 14.2 L18.2 17.8 L14.4 28.5 Z"
          fill="#111111"
          stroke="#FFFFFF"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
};
