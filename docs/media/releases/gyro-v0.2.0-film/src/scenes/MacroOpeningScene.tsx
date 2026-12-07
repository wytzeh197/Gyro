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
  EASE_WHIP,
  LightStudioBackdrop,
} from "../ui/camera";

/**
 * Act 1 — Macro Letterform Tracking & Brand Reveal (150 frames / 5.0s)
 * Light mode gallery alabaster.
 * 0..64  : Extreme 4.5x macro zoom onto the curve of 'G', tracking right across 'G -> y -> r -> o'.
 * 58..102: Exponential whip-pullout reveals 'Gyro [tile] 0.2' as the 4-blade mark locks in.
 * 118..150: Punches straight into the pure white Gyro tile until white fills the frame (match-cut to Act 2).
 */
export const MacroOpeningScene: React.FC = () => {
  const frame = useCurrentFrame();

  // Camera zoom: 4.5x macro -> slight breathe 3.7x -> whip pullout to 1.0x -> punch straight into tile (14x)
  const zoom =
    frame < 58
      ? interpolate(frame, [0, 58], [4.6, 3.65], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : frame < 116
        ? interpolate(frame, [58, 100], [3.65, 1.0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_WHIP,
          })
        : interpolate(frame, [118, 150], [1.0, 14.5], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_WHIP,
          });

  // Camera pan X: start zoomed dead-center onto 'G' (+510), track right across 'y -> r -> o' (+165), whip back to center (0)
  const panX =
    frame < 58
      ? interpolate(frame, [0, 58], [510, 165], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : frame < 116
        ? interpolate(frame, [58, 100], [165, 0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_WHIP,
          })
        : interpolate(frame, [118, 150], [0, -28], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_WHIP,
          });

  const panY =
    frame < 58
      ? interpolate(frame, [0, 58], [16, -6], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : interpolate(frame, [58, 100], [-6, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_WHIP,
        });

  const rotateZ =
    frame < 58
      ? interpolate(frame, [0, 58], [-2.4, 0.8], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : interpolate(frame, [58, 100], [0.8, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_WHIP,
        });

  // Optical velocity blur during whip-pullout and final dive
  const pulloutBlur = interpolate(frame, [62, 78, 96], [0, 4.5, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const diveBlur = interpolate(frame, [126, 146], [0, 8], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Letter rise entrance right at frame 0
  const textRiseY = interpolate(frame, [0, 26], [34, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });
  const textOpacity = interpolate(frame, [0, 14], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Center tile + "0.2" reveal smoothly as camera pulls out
  const tileReveal = interpolate(frame, [68, 96], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const bladeAssemble = interpolate(frame, [74, 108], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  // Fade the black mark inside the tile right before the white tile fills the viewport for a clean pure-white handoff
  const markFadeForMatch = interpolate(frame, [124, 140], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Pure white match-cut seal at the very last 6 frames
  const whiteSeal = interpolate(frame, [140, 149], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      name="Macro Opening Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={panX}
        parallaxY={panY}
        cobaltIntensity={0.09}
        coralIntensity={0.06}
      />

      <CameraRig
        zoom={zoom}
        panX={panX}
        panY={panY}
        rotateZ={rotateZ}
        blurPx={pulloutBlur + diveBlur}
      >
        <Interactive.Div
          name="Gyro 0.2 Hero Lockup"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 44,
            opacity: textOpacity,
            translate: `0px ${textRiseY.toFixed(1)}px`,
          }}
        >
          {/* Left Word: Gyro */}
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 184,
              fontWeight: 500,
              letterSpacing: "-0.056em",
              color: "#101114",
              lineHeight: 0.94,
            }}
          >
            Gyro
          </div>

          {/* Center Tactile Ceramic White Tile */}
          <div
            style={{
              width: 158,
              height: 158,
              borderRadius: 38,
              backgroundColor: "#FFFFFF",
              border: "1px solid rgba(16, 17, 20, 0.08)",
              boxShadow:
                "0 2px 6px rgba(16, 17, 20, 0.05), 0 28px 64px -14px rgba(32, 86, 238, 0.22), 0 18px 36px -12px rgba(16, 17, 20, 0.12)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              opacity: tileReveal,
              scale: `${(0.72 + 0.28 * tileReveal).toFixed(4)}`,
              position: "relative",
              overflow: "hidden",
            }}
          >
            {/* Subtle specular diagonal glass sheen */}
            <div
              style={{
                position: "absolute",
                inset: -40,
                background:
                  "linear-gradient(125deg, transparent 36%, rgba(32, 86, 238, 0.09) 50%, transparent 64%)",
                translate: `${interpolate(frame, [74, 118], [-180, 180], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                  easing: EASE_EXPO_OUT,
                }).toFixed(1)}px 0px`,
              }}
            />
            <div style={{ opacity: markFadeForMatch }}>
              <GyroMark
                size={96}
                color="#101114"
                assemble={bladeAssemble}
                spinDeg={interpolate(frame, [74, 110], [-28, 0], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                  easing: EASE_EXPO_OUT,
                })}
              />
            </div>
          </div>

          {/* Right Numeral: 0.2 */}
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 184,
              fontWeight: 500,
              letterSpacing: "-0.056em",
              color: "#101114",
              lineHeight: 0.94,
              opacity: tileReveal,
              translate: `${((1 - tileReveal) * 44).toFixed(1)}px 0px`,
            }}
          >
            0.2
          </div>
        </Interactive.Div>
      </CameraRig>

      {/* Seamless pure-white match-cut veil into Act 2 */}
      {whiteSeal > 0.01 && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            backgroundColor: "#FFFFFF",
            opacity: whiteSeal,
            pointerEvents: "none",
          }}
        />
      )}
    </AbsoluteFill>
  );
};
