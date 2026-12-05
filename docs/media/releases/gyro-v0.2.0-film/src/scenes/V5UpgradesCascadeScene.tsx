import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  spring,
  useVideoConfig,
} from "remotion";
import { FONT_DISPLAY, FONT_MONO } from "../ui/brand";
import {
  CinemaCamera,
  EASE_DECISIVE,
  EASE_EXIT,
  EASE_GLIDE_IN,
  EASE_GLIDE_OUT,
  WarmLightCanvas,
  usePacedFrame,
} from "../ui/v5Stage";

/** Easily editable modular upgrade pills */
export const UPGRADE_CHIPS: Array<{ label: string; accent: string }> = [
  { label: "Live Canvas", accent: "#2056EE" },
  { label: "Diff Review", accent: "#7C5CFF" },
  { label: "/advisor", accent: "#D95D39" },
  { label: "Local-first", accent: "#178A5B" },
];

/**
 * Scene 5 — And More Upgrades (0:22 - 0:26 | from 1320, 266f @ 60fps)
 * - No cursor hover! Clean editorial focus.
 * - Gentle continuous camera pull-back as "And more." lands and the 4 pill chips
 *   snap in with staggered 3D depth and tight rhythmic ticks (f52, f70, f88, f106).
 * - Parts smoothly outward over f232..266 revealing the centered Gyro icon in Scene 6.
 */
export const V5UpgradesCascadeScene: React.FC<{ standalone?: boolean }> = ({
  standalone = true,
}) => {
  const frame = usePacedFrame();
  const { fps } = useVideoConfig();

  const enterOpacity = interpolate(frame, [6, 22], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });
  const exitOpacity = interpolate(frame, [232, 248], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });
  const sceneOpacity = enterOpacity * exitOpacity;

  const titleSpring = spring({
    frame: Math.max(0, frame - 6),
    fps,
    config: { mass: 1.0, stiffness: 205, damping: 27 },
  });

  const titleLiftY = interpolate(frame, [42, 74], [42, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  // Tight rhythmic cascade starts (18f = 0.30s intervals)
  const chipStarts = [52, 70, 88, 106];

  // Subtle camera micro-kick on each pill lock
  let snapKick = 0;
  for (const st of chipStarts) {
    const imp = st + 12;
    if (frame >= imp && frame <= imp + 14) {
      const p = (frame - imp) / 14;
      snapKick += Math.sin(p * Math.PI) * (1 - p) * 0.013;
    }
  }

  // Gentle continuous camera pull-back (1.16 -> 0.95) then crisp forward scale-through exit (f226..252)
  const camZoom =
    (frame < 226
      ? interpolate(frame, [0, 32, 226], [1.16, 1.07, 0.95], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : interpolate(frame, [226, 252], [0.95, 2.25], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXIT,
        })) + snapKick;

  const camPanY = interpolate(frame, [0, 32], [-140, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });

  const camRotateX =
    frame < 230
      ? interpolate(frame, [0, 34, 230], [-4.5, 3.6, 0.4], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : interpolate(frame, [230, 266], [0.4, -4.5], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_OUT,
        });

  const transitionBlur =
    interpolate(frame, [0, 22], [7.5, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_GLIDE_IN,
    }) +
    interpolate(frame, [234, 266], [0, 10], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_GLIDE_OUT,
    });

  return (
    <AbsoluteFill
      name="And More Upgrades"
      style={{
        backgroundColor: standalone ? "#F8F8F6" : "transparent",
        overflow: "hidden",
      }}
    >
      {standalone && (
        <WarmLightCanvas
          phaseOffset={1320}
          coolStrength={0.12}
          warmStrength={0.1}
        />
      )}

      <CinemaCamera
        zoom={camZoom}
        panY={camPanY}
        rotateX={camRotateX}
        blurPx={transitionBlur}
        opacity={sceneOpacity}
        driftPhase={1320}
        driftAmount={0.85}
      >
        <Interactive.Div
          name="Upgrades Cascade Stack"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 54,
          }}
        >
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 108,
              fontWeight: 600,
              letterSpacing: "-0.05em",
              color: "#111111",
              lineHeight: 1,
              translate: `0px ${(titleLiftY + (1 - titleSpring) * 24).toFixed(1)}px`,
              scale: `${(0.96 + 0.04 * titleSpring).toFixed(4)}`,
            }}
          >
            And more.
          </div>

          {/* Staggered 3D-Depth Modular Pill Cascade */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 20,
              transformStyle: "preserve-3d",
            }}
          >
            {UPGRADE_CHIPS.map((chip, idx) => {
              const start = chipStarts[idx];
              const active = frame >= start;
              const s = spring({
                frame: Math.max(0, frame - start),
                fps,
                config: { mass: 0.96, stiffness: 265, damping: 27 },
              });
              const isMono = chip.label.startsWith("/");
              const depthBlur = Math.max(0, (1 - s) * 6.5);
              // Subtle staggered Z/vertical offset per pill for organic physical depth
              const depthY = (1 - s) * (46 + idx * 6);
              const depthScale = 0.8 + 0.2 * s;

              return (
                <div
                  key={chip.label}
                  style={{
                    padding: "20px 34px",
                    borderRadius: 999,
                    backgroundColor: "#FFFFFF",
                    border: "1px solid rgba(17, 17, 17, 0.09)",
                    boxShadow:
                      "0 1px 3px rgba(17, 17, 17, 0.05), 0 18px 40px -12px rgba(17, 17, 17, 0.11), inset 0 1px 0 rgba(255, 255, 255, 1)",
                    display: "flex",
                    alignItems: "center",
                    gap: 14,
                    opacity: active ? Math.min(1, s * 1.45) : 0,
                    translate: `0px ${depthY.toFixed(1)}px`,
                    scale: `${depthScale.toFixed(4)}`,
                    filter:
                      depthBlur > 0.15
                        ? `blur(${depthBlur.toFixed(2)}px)`
                        : undefined,
                  }}
                >
                  <div
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: "50%",
                      backgroundColor: chip.accent,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: isMono ? FONT_MONO : FONT_DISPLAY,
                      fontSize: isMono ? 27 : 29,
                      fontWeight: 500,
                      letterSpacing: isMono ? "-0.02em" : "-0.028em",
                      color: "#111111",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {chip.label}
                  </span>
                </div>
              );
            })}
          </div>
        </Interactive.Div>
      </CinemaCamera>
    </AbsoluteFill>
  );
};
