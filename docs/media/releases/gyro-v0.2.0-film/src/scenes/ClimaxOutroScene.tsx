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
 * Scene 6 — Atmospheric Horizon Climax & Clean Outro (210 frames / 7.0s)
 * Beat 1 (0..122): Sweeping dark planetary/architectural horizon arc beneath a
 *                  lush Gyro atmospheric aurora (Cobalt #2056EE -> Periwinkle #8FA8FF
 *                  -> Coral #FF7150). Gyro's luminous app tile floats at the crest.
 * Beat 2 (118..210): Recedes cleanly into pure OLED obsidian, holding unhurriedly
 *                    on centered "usegyro.io" + "v0.2.0 · macOS 14+".
 */
export const ClimaxOutroScene: React.FC = () => {
  const frame = useCurrentFrame();

  const horizonOpacity = interpolate(frame, [0, 26, 104, 128], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: [EASE_OUT, Easing.linear, EASE_OUT],
  });

  const outroOpacity = interpolate(frame, [122, 148], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  const outroBlur = interpolate(frame, [122, 148], [12, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  const markSpin = interpolate(frame, [0, 120], [-10, 6], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      name="Climax and Outro Stage"
      style={{
        backgroundColor: "#060607",
        justifyContent: "center",
        alignItems: "center",
        overflow: "hidden",
      }}
    >
      {/* Beat 1: Atmospheric Gyro Cobalt-to-Coral Horizon Payoff */}
      <Interactive.Div
        name="Gyro Atmospheric Horizon"
        style={{
          position: "absolute",
          inset: 0,
          opacity: horizonOpacity,
        }}
      >
        {/* Lush upper atmospheric aurora sky — 100% Gyro palette (Cobalt -> Periwinkle -> Coral -> Emerald hint) */}
        <div
          style={{
            position: "absolute",
            inset: 0,
            background:
              "radial-gradient(ellipse 95% 68% at 24% 34%, rgba(32, 86, 238, 0.85) 0%, transparent 62%), radial-gradient(ellipse 80% 62% at 52% 28%, rgba(143, 168, 255, 0.72) 0%, transparent 58%), radial-gradient(ellipse 75% 60% at 80% 36%, rgba(255, 113, 80, 0.78) 0%, transparent 60%), radial-gradient(ellipse 65% 48% at 62% 18%, rgba(94, 216, 164, 0.32) 0%, transparent 55%)",
            filter: "blur(42px)",
            scale: interpolate(frame, [0, 120], [1.08, 1.18], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              output: "perceptual-scale",
            }),
          }}
        />

        {/* Sweeping curved dark architectural horizon */}
        <div
          style={{
            position: "absolute",
            left: -420,
            right: -420,
            top: 472,
            height: 1500,
            borderRadius: "50% 50% 0 0",
            backgroundColor: "#0A0A0C",
            borderTop: "1.5px solid rgba(255, 255, 255, 0.16)",
            boxShadow:
              "0 -32px 110px rgba(143, 168, 255, 0.28), inset 0 18px 60px rgba(143, 168, 255, 0.08)",
            translate: interpolate(frame, [0, 34], ["0px 64px", "0px 0px"], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_OUT,
            }),
          }}
        />

        {/* Floating luminous Gyro App Tile centered on the horizon crest */}
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: 374,
            marginLeft: -96,
            width: 192,
            height: 192,
            borderRadius: 46,
            background:
              "linear-gradient(155deg, #212227 0%, #0E0E10 100%)",
            border: "1.5px solid rgba(255, 255, 255, 0.20)",
            boxShadow:
              "0 36px 96px rgba(0, 0, 0, 0.75), 0 0 80px rgba(143, 168, 255, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.20)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            scale: interpolate(frame, [6, 36], [0.84, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_OUT,
              output: "perceptual-scale",
            }),
          }}
        >
          <GyroMark size={116} color="#FFFFFF" spinDeg={markSpin} />
        </div>

        {/* Staggered kinetic climax copy below horizon */}
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 632,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 18,
          }}
        >
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 96,
              fontWeight: 500,
              letterSpacing: "-0.045em",
              color: "#FFFFFF",
              lineHeight: 1.02,
              opacity: interpolate(frame, [16, 40], [0, 1], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
                easing: EASE_OUT,
              }),
              translate: interpolate(frame, [16, 42], ["0px 26px", "0px 0px"], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
                easing: EASE_OUT,
              }),
            }}
          >
            Gyro 0.2 is here.
          </div>
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 36,
              fontWeight: 400,
              letterSpacing: "-0.02em",
              color: "#A1A1AA",
              opacity: interpolate(frame, [30, 54], [0, 1], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
                easing: EASE_OUT,
              }),
              translate: interpolate(frame, [30, 54], ["0px 18px", "0px 0px"], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
                easing: EASE_OUT,
              }),
            }}
          >
            Local-first. Open-source. Built for Mac.
          </div>
        </div>
      </Interactive.Div>

      {/* Beat 2: Unhurried pure-black URL Outro */}
      <Interactive.Div
        name="Outro URL"
        style={{
          position: "absolute",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 24,
          opacity: outroOpacity,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 22,
            filter: `blur(${outroBlur.toFixed(2)}px)`,
          }}
        >
          <GyroMark size={54} color="#FFFFFF" />
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 82,
              fontWeight: 400,
              letterSpacing: "-0.032em",
              color: "#FFFFFF",
              lineHeight: 1,
            }}
          >
            usegyro.io
          </div>
        </div>

        <div
          style={{
            fontFamily: FONT_MONO,
            fontSize: 22,
            letterSpacing: "0.10em",
            color: "#7E7E85",
            textTransform: "uppercase",
          }}
        >
          v0.2.0 · Download for macOS 14+
        </div>
      </Interactive.Div>
    </AbsoluteFill>
  );
};
