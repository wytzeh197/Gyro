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
  LightStudioBackdrop,
} from "../ui/camera";

/**
 * Act 6 — Clean Luminous Light-Mode Outro (105 frames / 3.5s)
 * Calm, dead-center, unhurried brand payoff with soft Cobalt-to-Coral sunlit studio aura.
 */
export const V3OutroScene: React.FC = () => {
  const frame = useCurrentFrame();

  const enterOpacity = interpolate(frame, [0, 22], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const zoom = interpolate(frame, [0, 34, 105], [1.1, 1.0, 1.02], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const enterBlur = interpolate(frame, [0, 18], [8, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const auraOpacity = interpolate(frame, [0, 34], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  return (
    <AbsoluteFill
      name="V3 Outro Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop cobaltIntensity={0.13} coralIntensity={0.10} />

      {/* Luminous Cobalt -> Periwinkle -> Coral sunlit aura centered behind the mark */}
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
            "radial-gradient(ellipse at 36% 48%, rgba(32, 86, 238, 0.24) 0%, rgba(143, 168, 255, 0.16) 44%, rgba(240, 90, 52, 0.20) 76%, transparent 90%)",
          filter: "blur(72px)",
          opacity: auraOpacity,
          pointerEvents: "none",
        }}
      />

      <CameraRig zoom={zoom} blurPx={enterBlur}>
        <Interactive.Div
          name="Centered Gyro Outro"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 34,
            opacity: enterOpacity,
          }}
        >
          <div
            style={{
              width: 148,
              height: 148,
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
              spinDeg={interpolate(frame, [0, 48], [-16, 0], {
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
                letterSpacing: "0.11em",
                textTransform: "uppercase",
                color: "#52525B",
              }}
            >
              GYRO v0.2.0 · LOCAL-FIRST · MACOS 14+
            </div>
          </div>
        </Interactive.Div>
      </CameraRig>
    </AbsoluteFill>
  );
};
