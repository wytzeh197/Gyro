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
  LightStudioBackdrop,
} from "../ui/camera";

/**
 * Act 1 — Opening (135 frames / 4.5s)
 * 0..36   : Smooth macro tracking right across "Gyro" letterforms.
 * 36..74  : Clean pullout to dead-center "Gyro [tile] 0.2".
 * 66..120 : Crisp framing tagline below ("A major upgrade for multi-agent coding on Mac.").
 * 120..135: Clean breath out into Act 2 statement card.
 */
export const V4OpeningScene: React.FC = () => {
  const frame = useCurrentFrame();

  const zoom =
    frame < 36
      ? interpolate(frame, [0, 36], [3.4, 3.0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_SMOOTH,
        })
      : frame < 76
        ? interpolate(frame, [36, 74], [3.0, 1.0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          })
        : interpolate(frame, [74, 135], [1.0, 1.03], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          });

  const panX =
    frame < 36
      ? interpolate(frame, [0, 36], [420, 185], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_SMOOTH,
        })
      : interpolate(frame, [36, 74], [185, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const panY =
    frame < 36
      ? 22
      : interpolate(frame, [36, 74], [22, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const enterOpacity = interpolate(frame, [0, 12], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const exitOpacity = interpolate(frame, [120, 135], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const lockupReveal = interpolate(frame, [42, 70], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const bladeAssemble = interpolate(frame, [48, 80], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const subReveal = interpolate(frame, [66, 88], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  return (
    <AbsoluteFill
      name="V4 Opening Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={panX}
        parallaxY={panY}
        cobaltIntensity={0.09}
        coralIntensity={0.06}
      />

      <CameraRig zoom={zoom} panX={panX} panY={panY}>
        <Interactive.Div
          name="Gyro 0.2 Opening"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 38,
            opacity: enterOpacity * exitOpacity,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 38,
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
                spinDeg={interpolate(frame, [48, 80], [-22, 0], {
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
                translate: `${((1 - lockupReveal) * 28).toFixed(1)}px 0px`,
              }}
            >
              0.2
            </div>
          </div>

          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 42,
              fontWeight: 400,
              letterSpacing: "-0.025em",
              color: "#52525B",
              opacity: subReveal,
              translate: `0px ${((1 - subReveal) * 16).toFixed(1)}px`,
            }}
          >
            Built for multi-agent coding on Mac.
          </div>
        </Interactive.Div>
      </CameraRig>
    </AbsoluteFill>
  );
};
