import React from "react";
import {
  AbsoluteFill,
  Easing,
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

/**
 * Scene 3 — Proof Under the Hood: Dynamic Tracking Speed Lines (0:11 - 0:17 | from 660, 386f @ 60fps)
 * - Enters directly from Scene 2's rightward glide into the left launch gate.
 * - Camera actively tracks left-to-right with Gyro v0.2.0 as it streaks to 26 ms (f120).
 * - Whip-pans & pulls back cleanly as "4.5× faster" punches into the top right.
 * - Transitions out cleanly over f344..386 WHILE Gyro v0.1.6 is still visibly trailing (~82%)!
 */
export const V5SpeedLinesScene: React.FC<{ standalone?: boolean }> = ({
  standalone = true,
}) => {
  const frame = usePacedFrame();
  const { fps } = useVideoConfig();

  const enterOpacity = interpolate(frame, [6, 20], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });
  const exitOpacity = interpolate(frame, [354, 372], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });
  const sceneOpacity = enterOpacity * exitOpacity;

  const LAUNCH = 48;
  const V020_DUR = 72; // finishes at f120 (1.20s)
  const V016_DUR = 360; // 4.5x+ slower -> still visibly trailing at ~84% when scene transitions out!

  const v020Progress = interpolate(
    frame,
    [LAUNCH, LAUNCH + V020_DUR],
    [0, 1],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: Easing.bezier(0.24, 0.9, 0.34, 1),
    },
  );

  const v016Progress = interpolate(
    frame,
    [LAUNCH, LAUNCH + V016_DUR],
    [0, 1],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: Easing.bezier(0.32, 0.08, 0.65, 0.92),
    },
  );

  const v020Done = frame >= LAUNCH + V020_DUR;

  // Dynamic tracking camera:
  // 0..48: glides in from right -> frames left start gate
  // 48..120: actively tracks Gyro v0.2.0 left-to-right (zoom 1.18 -> 1.32, panX +220 -> -230)
  // 120..166: whip-pan pullout as "4.5× faster" punches top right (zoom 1.32 -> 0.99, panX -230 -> 0)
  // 166..344: gentle continuous living push-drift (0.99 -> 1.04) while v0.1.6 crawls behind
  // 344..386: accelerates rightward/forward into Scene 4's macro diff view!
  const camZoom =
    frame < LAUNCH
      ? interpolate(frame, [6, LAUNCH], [1.02, 1.09], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_IN,
        })
      : frame < LAUNCH + V020_DUR
        ? interpolate(frame, [LAUNCH, LAUNCH + V020_DUR], [1.09, 1.19], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          })
        : frame < 342
          ? interpolate(
              frame,
              [LAUNCH + V020_DUR, LAUNCH + V020_DUR + 44, 342],
              [1.19, 0.99, 1.045],
              {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
                easing: EASE_DECISIVE,
              },
            )
          : interpolate(frame, [342, 374], [1.045, 1.24], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_EXIT,
            });

  const camPanX =
    frame < LAUNCH
      ? interpolate(frame, [6, 36, LAUNCH], [1860, 132, 140], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_IN,
        })
      : frame < LAUNCH + V020_DUR
        ? interpolate(frame, [LAUNCH, LAUNCH + V020_DUR], [140, -135], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: Easing.bezier(0.24, 0.88, 0.34, 1),
          })
        : frame < 342
          ? interpolate(
              frame,
              [LAUNCH + V020_DUR, LAUNCH + V020_DUR + 44, 342],
              [-135, 0, -24],
              {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
                easing: EASE_DECISIVE,
              },
            )
          : interpolate(frame, [342, 374], [-24, -1920], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_EXIT,
            });

  const camPanY =
    frame < LAUNCH + V020_DUR
      ? interpolate(frame, [LAUNCH, LAUNCH + V020_DUR], [14, -18], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : interpolate(
          frame,
          [LAUNCH + V020_DUR, LAUNCH + V020_DUR + 44],
          [-18, 0],
          {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          },
        );

  const camRotateY =
    frame < LAUNCH
      ? interpolate(frame, [0, 34, LAUNCH], [10.5, -4.2, -4.8], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_IN,
        })
      : frame < LAUNCH + V020_DUR
        ? interpolate(frame, [LAUNCH, LAUNCH + V020_DUR], [-4.8, 5.8], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          })
        : frame < 344
          ? interpolate(
              frame,
              [LAUNCH + V020_DUR, LAUNCH + V020_DUR + 44],
              [5.8, 0],
              {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
                easing: EASE_DECISIVE,
              },
            )
          : interpolate(frame, [344, 386], [0, -10], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_GLIDE_OUT,
            });

  // Motion blur during entry glide, whip-pullout peak (f120..146), and exit glide
  const entryBlur = interpolate(frame, [0, 26], [9.5, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });
  const whipBlur =
    frame >= LAUNCH + V020_DUR && frame <= LAUNCH + V020_DUR + 28
      ? interpolate(
          frame,
          [LAUNCH + V020_DUR, LAUNCH + V020_DUR + 10, LAUNCH + V020_DUR + 28],
          [0, 2.2, 0],
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
        )
      : 0;
  const exitBlur = interpolate(frame, [348, 386], [0, 10], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_OUT,
  });

  // Start pulse ring at left origin when both launch at f48
  const startPulse =
    frame >= LAUNCH && frame <= LAUNCH + 26
      ? interpolate(frame, [LAUNCH, LAUNCH + 26], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : 1;

  // Completion snap tick ring at right end of Gyro v0.2.0 line
  const snapPulse =
    frame >= LAUNCH + V020_DUR
      ? interpolate(
          frame,
          [LAUNCH + V020_DUR, LAUNCH + V020_DUR + 28],
          [0, 1],
          {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          },
        )
      : 0;

  // "4.5× faster" punches cleanly into TOP RIGHT at exact finish millisecond (f120)
  const statSpring = spring({
    frame: Math.max(0, frame - (LAUNCH + V020_DUR)),
    fps,
    config: { mass: 0.92, stiffness: 265, damping: 27 },
  });
  const statVisible = frame >= LAUNCH + V020_DUR;

  // Carry the "4.5× faster" stat cleanly out with the rightward exit whip-glide
  const statExitX = interpolate(frame, [342, 374], [0, -1620], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });

  return (
    <AbsoluteFill
      name="Speed Comparison — 4.5x Faster"
      style={{
        backgroundColor: standalone ? "#F8F8F6" : "transparent",
        overflow: "hidden",
      }}
    >
      {standalone && (
        <WarmLightCanvas
          phaseOffset={660}
          coolStrength={0.11}
          warmStrength={0.09}
          parallaxX={camPanX}
        />
      )}

      {/* Top-Right "4.5× faster" anchored crisply in viewport safe area */}
      {statVisible && (
        <Interactive.Div
          name="4.5x Faster Stat"
          style={{
            position: "absolute",
            top: 112,
            right: 170,
            zIndex: 10,
            display: "flex",
            alignItems: "baseline",
            gap: 20,
            opacity: Math.min(1, statSpring * 1.4) * sceneOpacity,
            translate: `${statExitX.toFixed(1)}px ${((1 - statSpring) * 26).toFixed(1)}px`,
            scale: `${(0.92 + 0.08 * statSpring).toFixed(4)}`,
            filter:
              exitBlur > 0.1 ? `blur(${exitBlur.toFixed(2)}px)` : undefined,
          }}
        >
          <span
            style={{
              fontFamily: FONT_MONO,
              fontSize: 124,
              fontWeight: 600,
              letterSpacing: "-0.055em",
              color: "#111111",
              lineHeight: 0.92,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            4.5×
          </span>
          <span
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 44,
              fontWeight: 400,
              letterSpacing: "-0.03em",
              color: "#8A8A8E",
              lineHeight: 1,
            }}
          >
            faster
          </span>
        </Interactive.Div>
      )}

      {/* Dynamic Cinema Camera tracking the 2 minimal speed lines */}
      <CinemaCamera
        zoom={camZoom}
        panX={camPanX}
        panY={camPanY}
        rotateY={camRotateY}
        blurPx={entryBlur + whipBlur + exitBlur}
        opacity={sceneOpacity}
        driftPhase={660}
        driftAmount={0.95}
      >
        <Interactive.Div
          name="Minimal Speed Lines"
          style={{
            position: "relative",
            width: 1580,
            padding: "0 170px",
            marginTop: 72,
            display: "flex",
            flexDirection: "column",
            gap: 108,
          }}
        >
          {/* TOP LINE: Gyro v0.2.0 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <span
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 22,
                  fontWeight: 600,
                  letterSpacing: "-0.01em",
                  color: "#111111",
                }}
              >
                Gyro v0.2.0
              </span>
              {v020Done && (
                <span
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: 18,
                    fontWeight: 500,
                    color: "#111111",
                    opacity: Math.min(1, statSpring * 1.4),
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  26 ms
                </span>
              )}
            </div>

            <div
              style={{
                position: "relative",
                width: "100%",
                height: 5,
                borderRadius: 999,
                backgroundColor: "rgba(17, 17, 17, 0.08)",
              }}
            >
              {/* Subtle left start trigger pulse */}
              {startPulse < 0.99 && frame >= LAUNCH && (
                <div
                  style={{
                    position: "absolute",
                    left: -14,
                    top: -12,
                    width: 28,
                    height: 28,
                    borderRadius: "50%",
                    border: "1.5px solid rgba(17, 17, 17, 0.35)",
                    scale: `${(0.35 + startPulse * 1.35).toFixed(3)}`,
                    opacity: 1 - startPulse,
                  }}
                />
              )}

              <div
                style={{
                  width: `${(v020Progress * 100).toFixed(3)}%`,
                  height: "100%",
                  borderRadius: 999,
                  backgroundColor: "#111111",
                }}
              />

              {/* Crisp completion tick node at right end */}
              {v020Done && (
                <>
                  <div
                    style={{
                      position: "absolute",
                      right: -6,
                      top: -4.5,
                      width: 14,
                      height: 14,
                      borderRadius: "50%",
                      backgroundColor: "#111111",
                      scale: `${(0.5 + 0.5 * Math.min(1, statSpring)).toFixed(3)}`,
                    }}
                  />
                  {snapPulse < 0.99 && (
                    <div
                      style={{
                        position: "absolute",
                        right: -18,
                        top: -16.5,
                        width: 38,
                        height: 38,
                        borderRadius: "50%",
                        border: "1.5px solid rgba(17, 17, 17, 0.35)",
                        scale: `${(0.4 + snapPulse * 1.6).toFixed(3)}`,
                        opacity: 1 - snapPulse,
                      }}
                    />
                  )}
                </>
              )}
            </div>
          </div>

          {/* BOTTOM LINE: Gyro v0.1.6 (visibly trailing as we transition out) */}
          <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <span
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 22,
                  fontWeight: 400,
                  letterSpacing: "-0.01em",
                  color: "#8A8A8E",
                }}
              >
                Gyro v0.1.6
              </span>
            </div>

            <div
              style={{
                position: "relative",
                width: "100%",
                height: 5,
                borderRadius: 999,
                backgroundColor: "rgba(17, 17, 17, 0.06)",
              }}
            >
              <div
                style={{
                  width: `${(v016Progress * 100).toFixed(3)}%`,
                  height: "100%",
                  borderRadius: 999,
                  backgroundColor: "#A8A8AE",
                }}
              />
            </div>
          </div>
        </Interactive.Div>
      </CinemaCamera>
    </AbsoluteFill>
  );
};
