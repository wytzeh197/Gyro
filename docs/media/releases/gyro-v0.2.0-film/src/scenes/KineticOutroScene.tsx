import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  useCurrentFrame,
} from "remotion";
import { FONT_DISPLAY, FONT_MONO, GyroMark } from "../ui/brand";
import {
  CameraRig,
  EASE_EXPO_OUT,
  EASE_PUNCH,
  LightStudioBackdrop,
} from "../ui/camera";

/**
 * Act 5 — Rapid Kinetic Typography Finale & Luminous Light-Mode Outro (150 frames / 5.0s)
 * 0..27  : "Local-first." (macro zoom settle)
 * 27..55 : "12 themes." (crisp pastel theme tint flashes: Cobalt Mist -> Lavender -> Coral Mist)
 * 55..80 : "Built for Mac." (macro zoom settle)
 * 80..150: Luminous sunlit Cobalt-to-Coral studio aura rises behind raised ceramic Gyro 0.2 tile
 *          and clean centered "usegyro.io" (holds unhurriedly to the end).
 */
export const KineticOutroScene: React.FC = () => {
  const frame = useCurrentFrame();

  const phase =
    frame < 27 ? 0 : frame < 55 ? 1 : frame < 80 ? 2 : 3;

  // Dynamic pastel studio wash during "12 themes." beat
  const bgTint =
    phase === 1
      ? frame < 36
        ? "#EEF2FF"
        : frame < 46
          ? "#F3EEFD"
          : "#FFF1EC"
      : "#F7F7F5";

  const phaseStart = phase === 0 ? 0 : phase === 1 ? 27 : phase === 2 ? 55 : 80;
  const local = frame - phaseStart;

  const zoom =
    phase < 3
      ? interpolate(local, [0, 18], [1.52, 1.0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_PUNCH,
        })
      : interpolate(local, [0, 34], [1.14, 1.0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const panX =
    phase === 0
      ? interpolate(local, [0, 20], [54, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : phase === 2
        ? interpolate(local, [0, 20], [-54, 0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          })
        : 0;

  const enterBlur =
    phase < 3
      ? interpolate(local, [0, 10], [8, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      : interpolate(local, [0, 18], [10, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const outroAuraOpacity = interpolate(frame, [78, 108], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const themeSwatches = [
    { color: "#2056EE", active: frame >= 27 && frame < 36 },
    { color: "#7C5CFF", active: frame >= 36 && frame < 46 },
    { color: "#F05A34", active: frame >= 46 && frame < 55 },
    { color: "#178A5B", active: false },
  ];

  return (
    <AbsoluteFill
      name="Kinetic Finale and Outro Stage"
      style={{ backgroundColor: bgTint, overflow: "hidden" }}
    >
      <LightStudioBackdrop
        tint={bgTint}
        parallaxX={panX}
        cobaltIntensity={phase === 3 ? 0.14 : 0.08}
        coralIntensity={phase === 3 ? 0.11 : 0.05}
      />

      {/* Luminous sunlit Cobalt -> Periwinkle -> Coral studio aura on the light finale */}
      {phase === 3 && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: "44%",
            width: 1180,
            height: 540,
            marginLeft: -590,
            marginTop: -270,
            borderRadius: "50%",
            background:
              "radial-gradient(ellipse at 36% 48%, rgba(32, 86, 238, 0.24) 0%, rgba(143, 168, 255, 0.16) 42%, rgba(240, 90, 52, 0.20) 74%, transparent 88%)",
            filter: "blur(72px)",
            opacity: outroAuraOpacity,
            pointerEvents: "none",
          }}
        />
      )}

      <CameraRig zoom={zoom} panX={panX} blurPx={enterBlur}>
        {phase === 0 && (
          <Interactive.Div
            name="Local-first Punch"
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 154,
              fontWeight: 500,
              letterSpacing: "-0.052em",
              color: "#101114",
              lineHeight: 0.96,
            }}
          >
            Local-first.
          </Interactive.Div>
        )}

        {phase === 1 && (
          <Interactive.Div
            name="12 Themes Punch"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 30,
            }}
          >
            <div style={{ display: "flex", gap: 16 }}>
              {themeSwatches.map((s, idx) => (
                <div
                  key={idx}
                  style={{
                    width: s.active ? 32 : 16,
                    height: 16,
                    borderRadius: 999,
                    backgroundColor: s.color,
                    opacity: s.active ? 1 : 0.32,
                    boxShadow: s.active ? `0 6px 18px ${s.color}66` : "none",
                  }}
                />
              ))}
            </div>
            <div
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 154,
                fontWeight: 500,
                letterSpacing: "-0.052em",
                color: "#101114",
                lineHeight: 0.96,
              }}
            >
              12 themes.
            </div>
          </Interactive.Div>
        )}

        {phase === 2 && (
          <Interactive.Div
            name="Built for Mac Punch"
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 154,
              fontWeight: 500,
              letterSpacing: "-0.052em",
              color: "#101114",
              lineHeight: 0.96,
            }}
          >
            Built for Mac.
          </Interactive.Div>
        )}

        {phase === 3 && (
          <Interactive.Div
            name="Gyro Light Outro"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 36,
            }}
          >
            {/* Raised tactile white Gyro 0.2 mark tile */}
            <div
              style={{
                width: 146,
                height: 146,
                borderRadius: 36,
                backgroundColor: "#FFFFFF",
                border: "1px solid rgba(16, 17, 20, 0.08)",
                boxShadow:
                  "0 2px 6px rgba(16, 17, 20, 0.05), 0 32px 72px -16px rgba(32, 86, 238, 0.24), 0 18px 40px -14px rgba(16, 17, 20, 0.12)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <GyroMark
                size={88}
                color="#101114"
                spinDeg={interpolate(local, [0, 70], [-14, 0], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                  easing: EASE_EXPO_OUT,
                })}
              />
            </div>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 14,
              }}
            >
              <div
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 96,
                  fontWeight: 500,
                  letterSpacing: "-0.044em",
                  color: "#101114",
                  lineHeight: 1.0,
                }}
              >
                usegyro.io
              </div>
              <div
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 22,
                  letterSpacing: "0.12em",
                  textTransform: "uppercase",
                  color: "#64646A",
                }}
              >
                GYRO v0.2.0 · MACOS 14+
              </div>
            </div>
          </Interactive.Div>
        )}
      </CameraRig>
    </AbsoluteFill>
  );
};
