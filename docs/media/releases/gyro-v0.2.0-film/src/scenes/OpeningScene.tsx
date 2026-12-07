import React from "react";
import {
  AbsoluteFill,
  Easing,
  Interactive,
  interpolate,
  useCurrentFrame,
} from "remotion";
import { EASE_OUT, FONT_DISPLAY, FONT_MONO, GyroMark } from "../ui/brand";

/**
 * Scene 1 — Opening (165 frames / 5.5s)
 * Pure OLED obsidian stage. Gyro's 4 blades assemble into the emblem with
 * subtle cobalt-coral atmospheric glow, then kinetic typography resolves
 * from soft optical blur into crisp Geist Medium:
 *   "Gyro [mark] 0.2"  ->  "Built for multi-agent work."
 */
export const OpeningScene: React.FC = () => {
  const frame = useCurrentFrame();

  const bladeAssemble = interpolate(frame, [6, 46], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  const markSpin = interpolate(frame, [6, 54], [-38, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  const titleBlur = interpolate(frame, [20, 46], [18, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  const subtitleBlur = interpolate(frame, [96, 118], [14, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  return (
    <AbsoluteFill
      name="Opening Stage"
      style={{
        backgroundColor: "#060607",
        justifyContent: "center",
        alignItems: "center",
        overflow: "hidden",
      }}
    >
      {/* Subtle optical cobalt & coral ambient under-glow */}
      <Interactive.Div
        name="Ambient Glow"
        style={{
          position: "absolute",
          width: 920,
          height: 480,
          borderRadius: "50%",
          background:
            "radial-gradient(ellipse at 42% 48%, rgba(66, 92, 235, 0.26) 0%, rgba(143, 168, 255, 0.10) 42%, rgba(255, 113, 80, 0.08) 68%, transparent 82%)",
          filter: "blur(68px)",
          opacity: interpolate(frame, [0, 38, 125, 165], [0, 1, 0.9, 0.45], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
          scale: interpolate(frame, [0, 165], [0.82, 1.15], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            output: "perceptual-scale",
          }),
        }}
      />

      {/* Beat 1: "Gyro [mark] 0.2" lockup */}
      <Interactive.Div
        name="Hero Lockup"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 38,
          position: "absolute",
          opacity: interpolate(frame, [16, 40, 82, 102], [0, 1, 1, 0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: [EASE_OUT, Easing.linear, EASE_OUT],
          }),
          translate: interpolate(
            frame,
            [16, 48, 82, 104],
            ["0px 18px", "0px 0px", "0px 0px", "0px -28px"],
            {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_OUT,
            },
          ),
          scale: interpolate(frame, [16, 48, 82, 104], [0.92, 1, 1, 0.96], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
            output: "perceptual-scale",
          }),
        }}
      >
        <div
          style={{
            fontFamily: FONT_DISPLAY,
            fontSize: 138,
            fontWeight: 500,
            letterSpacing: "-0.048em",
            color: "#FFFFFF",
            lineHeight: 1,
            filter: `blur(${titleBlur.toFixed(2)}px)`,
          }}
        >
          Gyro
        </div>

        <div
          style={{
            width: 118,
            height: 118,
            borderRadius: 28,
            background:
              "linear-gradient(145deg, rgba(32, 32, 35, 0.96), rgba(16, 16, 18, 0.98))",
            border: "1px solid rgba(143, 168, 255, 0.34)",
            boxShadow:
              "0 0 60px rgba(66, 92, 235, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.14)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <GyroMark
            size={74}
            color="#FFFFFF"
            assemble={bladeAssemble}
            spinDeg={markSpin}
          />
        </div>

        <div
          style={{
            fontFamily: FONT_DISPLAY,
            fontSize: 138,
            fontWeight: 500,
            letterSpacing: "-0.048em",
            color: "#FFFFFF",
            lineHeight: 1,
            filter: `blur(${titleBlur.toFixed(2)}px)`,
          }}
        >
          0.2
        </div>
      </Interactive.Div>

      {/* Beat 2: Kinetic thesis line */}
      <Interactive.Div
        name="Opening Tagline"
        style={{
          position: "absolute",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 24,
          opacity: interpolate(frame, [94, 116, 150, 165], [0, 1, 1, 0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
          }),
          translate: interpolate(
            frame,
            [94, 118],
            ["0px 26px", "0px 0px"],
            {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_OUT,
            },
          ),
        }}
      >
        <div
          style={{
            fontFamily: FONT_MONO,
            fontSize: 22,
            fontWeight: 500,
            letterSpacing: "0.14em",
            textTransform: "uppercase",
            color: "#8FA8FF",
          }}
        >
          RELEASE 0.2.0 · MACOS
        </div>
        <div
          style={{
            fontFamily: FONT_DISPLAY,
            fontSize: 102,
            fontWeight: 500,
            letterSpacing: "-0.045em",
            color: "#FFFFFF",
            lineHeight: 1.06,
            textAlign: "center",
            filter: `blur(${subtitleBlur.toFixed(2)}px)`,
          }}
        >
          Built for multi-agent work.
        </div>
      </Interactive.Div>
    </AbsoluteFill>
  );
};
