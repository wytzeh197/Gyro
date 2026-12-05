import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  spring,
  useVideoConfig,
} from "remotion";
import { FONT_DISPLAY, GyroMark } from "../ui/brand";
import {
  CinemaCamera,
  EASE_DECISIVE,
  EASE_GLIDE_IN,
  WarmLightCanvas,
  usePacedFrame,
} from "../ui/v5Stage";

/**
 * Scene 6 — Closing Card: Logo Alone -> Slide Left + "Gyro" Reveal -> "version 0.2.0" Below
 * (0:26 - 0:30 | from 1560, 240f @ 60fps)
 * - Beat 1 (f0..66): Sculpted ceramic Gyro logo tile enters & holds alone, dead-center.
 * - Beat 2 (f66..126): Logo glides smoothly left while "Gyro" emerges cleanly out to its right.
 * - Beat 3 (f116..162): "version 0.2.0" fades softly into place centered below as pure text.
 */
export const V5ClosingScene: React.FC<{ standalone?: boolean }> = ({
  standalone = true,
}) => {
  const frame = usePacedFrame();
  const { fps } = useVideoConfig();

  const enterSpring = spring({
    frame: Math.max(0, frame - 6),
    fps,
    config: { mass: 1.05, stiffness: 165, damping: 26 },
  });

  const opacity = interpolate(frame, [8, 30], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });

  // Smooth continuous push-in settle (never frozen)
  const camZoom = interpolate(frame, [6, 76, 240], [0.78, 1.0, 1.055], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  const camRotateX = interpolate(frame, [0, 86, 240], [5.2, 0.3, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  const entryBlur = interpolate(frame, [0, 26], [8, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });

  // Diagonal specular sheen sweeping across the logo tile right after arrival
  const tileSheenX = interpolate(frame, [20, 108], [-180, 220], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  // Beat 2: Logo glides cleanly left while "Gyro" title emerges out to its right (starts f66)
  const revealSpring = spring({
    frame: Math.max(0, frame - 66),
    fps,
    config: { mass: 1.08, stiffness: 155, damping: 25 },
  });

  // Horizontal geometry (optically centered when reveal = 1):
  // Tile = 132px, gap = 32px, "Gyro" (112px semibold) ≈ 246px -> total ≈ 410px
  // At reveal = 0: tile sits dead-center (translateX = 0).
  // At reveal = 1: tile shifts left by -139px, "Gyro" sits cleanly to its right so lockup center = 960px.
  const logoShiftX = -139 * revealSpring;
  const titleOpacity = interpolate(frame, [70, 96], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });
  const titleSlideX = (1 - revealSpring) * -84;

  // Beat 3: "version 0.2.0" fades & rises softly below as pure text (starts f116)
  const versionSpring = spring({
    frame: Math.max(0, frame - 116),
    fps,
    config: { mass: 1.0, stiffness: 150, damping: 26 },
  });
  const versionOpacity = interpolate(frame, [116, 148], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  // Subtle upward optical lift of the row as version text appears below so the vertical center stays balanced
  const stackShiftY = interpolate(versionSpring, [0, 1], [0, -18]);

  return (
    <AbsoluteFill
      name="Closing Card — Gyro 0.2.0"
      style={{
        backgroundColor: standalone ? "#F8F8F6" : "transparent",
        overflow: "hidden",
      }}
    >
      {standalone && (
        <WarmLightCanvas
          phaseOffset={1560}
          coolStrength={0.16}
          warmStrength={0.14}
        />
      )}

      <CinemaCamera
        zoom={camZoom}
        rotateX={camRotateX}
        blurPx={entryBlur}
        opacity={opacity}
        driftPhase={1560}
        driftAmount={0.7}
      >
        <Interactive.Div
          name="Closing Lockup"
          style={{
            position: "relative",
            width: 960,
            height: 300,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            scale: `${(0.95 + 0.05 * enterSpring).toFixed(4)}`,
            translate: `0px ${stackShiftY.toFixed(1)}px`,
          }}
        >
          {/* Centered Horizontal Anchor for Logo -> Slide Left + "Gyro" Emerge Right */}
          <div
            style={{
              position: "relative",
              width: 560,
              height: 140,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {/* Clipped Reveal Track positioned cleanly to the right of the sliding logo */}
            <div
              style={{
                position: "absolute",
                left: `calc(50% + ${(logoShiftX + 66).toFixed(1)}px)`,
                top: 0,
                bottom: 0,
                width: 340,
                paddingLeft: 32,
                overflow: "hidden",
                display: "flex",
                alignItems: "center",
                pointerEvents: "none",
              }}
            >
              <span
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 112,
                  fontWeight: 600,
                  letterSpacing: "-0.052em",
                  color: "#111111",
                  lineHeight: 1,
                  opacity: titleOpacity,
                  translate: `${titleSlideX.toFixed(1)}px 0px`,
                  whiteSpace: "nowrap",
                }}
              >
                Gyro
              </span>
            </div>

            {/* Tactile Ceramic Gyro Logo Tile (starts alone dead-center, glides smoothly left) */}
            <div
              style={{
                position: "relative",
                zIndex: 2,
                width: 132,
                height: 132,
                borderRadius: 32,
                backgroundColor: "#FFFFFF",
                border: "1px solid rgba(17, 17, 17, 0.08)",
                boxShadow:
                  "0 2px 6px rgba(17, 17, 17, 0.05), 0 30px 72px -16px rgba(17, 17, 17, 0.14), inset 0 1px 0 rgba(255, 255, 255, 1)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
                translate: `${logoShiftX.toFixed(1)}px 0px`,
              }}
            >
              <div
                style={{
                  position: "absolute",
                  inset: -40,
                  background:
                    "linear-gradient(120deg, transparent 36%, rgba(32, 86, 238, 0.11) 50%, transparent 64%)",
                  translate: `${tileSheenX.toFixed(1)}px 0px`,
                  pointerEvents: "none",
                }}
              />
              <GyroMark
                size={76}
                color="#111111"
                spinDeg={interpolate(frame, [6, 72], [-18, 0], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                  easing: EASE_DECISIVE,
                })}
              />
            </div>
          </div>

          {/* Below: "version 0.2.0" — pure, clean editorial text */}
          <div
            style={{
              position: "absolute",
              top: 238,
              fontFamily: FONT_DISPLAY,
              fontSize: 30,
              fontWeight: 400,
              letterSpacing: "-0.015em",
              color: "#6E6E73",
              lineHeight: 1,
              fontVariantNumeric: "tabular-nums",
              opacity: versionOpacity,
              translate: `0px ${((1 - versionSpring) * 18).toFixed(1)}px`,
            }}
          >
            version 0.2.0
          </div>
        </Interactive.Div>
      </CinemaCamera>
    </AbsoluteFill>
  );
};
