import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  useCurrentFrame,
} from "remotion";
import { FONT_DISPLAY, GyroMark } from "../ui/brand";
import {
  CameraRig,
  EASE_EXPO_OUT,
  EASE_SMOOTH,
  EASE_WHIP,
  LightStudioBackdrop,
} from "../ui/camera";

/**
 * Act 1 — Macro Letterform Tracking -> Centered Gyro 0.2 Lockup (150 frames / 5.0s)
 * Clean, deliberate, dead-center choreography:
 * 0..42   : Macro 3.4x zoom tracking smoothly right across "G -> y -> r -> o"
 * 40..84  : Silky pullout (3.4x -> 1.0x) reveals dead-center "Gyro [tile] 0.2"
 *           plus clear one-line framing: "Your local Mac workspace for coding agents."
 * 84..132 : Calm readable hold with gentle 2% continuous cinema drift.
 * 132..150: Smooth zoom into the center white tile handing off into Act 2.
 */
export const V3OpeningScene: React.FC = () => {
  const frame = useCurrentFrame();

  const zoom =
    frame < 42
      ? interpolate(frame, [0, 42], [3.5, 3.1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_SMOOTH,
        })
      : frame < 86
        ? interpolate(frame, [42, 84], [3.1, 1.0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          })
        : frame < 130
          ? interpolate(frame, [84, 130], [1.0, 1.035], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            })
          : interpolate(frame, [130, 150], [1.035, 3.2], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_WHIP,
            });

  // Tracks cleanly right across the centered "Gyro" letters, then centers dead-on (0)
  const panX =
    frame < 42
      ? interpolate(frame, [0, 42], [435, 195], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_SMOOTH,
        })
      : interpolate(frame, [42, 84], [195, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const panY =
    frame < 42
      ? 24
      : interpolate(frame, [42, 84], [24, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const enterOpacity = interpolate(frame, [0, 14], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const lockupReveal = interpolate(frame, [48, 78], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const bladeAssemble = interpolate(frame, [54, 88], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const subtitleReveal = interpolate(frame, [74, 96], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const exitFade = interpolate(frame, [136, 150], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const exitBlur = interpolate(frame, [134, 150], [0, 8], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      name="V3 Opening Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={panX}
        parallaxY={panY}
        cobaltIntensity={0.09}
        coralIntensity={0.06}
      />

      <CameraRig zoom={zoom} panX={panX} panY={panY} blurPx={exitBlur}>
        <Interactive.Div
          name="Centered Gyro 0.2 Lockup"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 40,
            opacity: enterOpacity * exitFade,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 40,
            }}
          >
            <div
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 176,
                fontWeight: 500,
                letterSpacing: "-0.055em",
                color: "#101114",
                lineHeight: 0.94,
              }}
            >
              Gyro
            </div>

            <div
              style={{
                width: 150,
                height: 150,
                borderRadius: 36,
                backgroundColor: "#FFFFFF",
                border: "1px solid rgba(16, 17, 20, 0.08)",
                boxShadow:
                  "0 2px 6px rgba(16, 17, 20, 0.05), 0 28px 64px -16px rgba(32, 86, 238, 0.22), 0 18px 34px -12px rgba(16, 17, 20, 0.11)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                opacity: lockupReveal,
                scale: `${(0.76 + 0.24 * lockupReveal).toFixed(4)}`,
              }}
            >
              <GyroMark
                size={90}
                color="#101114"
                assemble={bladeAssemble}
                spinDeg={interpolate(frame, [54, 88], [-24, 0], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                  easing: EASE_EXPO_OUT,
                })}
              />
            </div>

            <div
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 176,
                fontWeight: 500,
                letterSpacing: "-0.055em",
                color: "#101114",
                lineHeight: 0.94,
                opacity: lockupReveal,
                translate: `${((1 - lockupReveal) * 32).toFixed(1)}px 0px`,
              }}
            >
              0.2
            </div>
          </div>

          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 40,
              fontWeight: 400,
              letterSpacing: "-0.024em",
              color: "#52525B",
              opacity: subtitleReveal,
              translate: `0px ${((1 - subtitleReveal) * 18).toFixed(1)}px`,
            }}
          >
            Your local Mac workspace for coding agents.
          </div>
        </Interactive.Div>
      </CameraRig>
    </AbsoluteFill>
  );
};
