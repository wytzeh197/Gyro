import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  spring,
  useVideoConfig,
} from "remotion";
import { FONT_DISPLAY } from "../ui/brand";
import {
  CinemaCamera,
  EASE_DECISIVE,
  EASE_EXIT,
  WarmLightCanvas,
  usePacedFrame,
} from "../ui/v5Stage";

/**
 * Scene 1 — Opening: "introducing" -> "Gyro 0.2.0" -> Z-Push Through (0:00 - 0:04 | 266f @ 60fps)
 * Visual window 0..240f; pushes continuously forward through "Gyro 0.2.0" over f240..266 into Scene 2.
 */
export const V5OpeningScene: React.FC<{ standalone?: boolean }> = ({
  standalone = true,
}) => {
  const frame = usePacedFrame();
  const { fps } = useVideoConfig();

  // Continuous camera curve: macro sweep on "introducing" -> calm settle -> brisk forward Z-push THROUGH "Gyro 0.2.0"
  const camZoom =
    frame < 216
      ? interpolate(frame, [0, 74, 110, 158, 216], [1.9, 1.02, 0.94, 1.0, 1.06], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : interpolate(frame, [216, 254], [1.06, 2.85], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXIT,
        });

  const camPanX = interpolate(frame, [0, 74], [220, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  const camRotateX = interpolate(
    frame,
    [0, 74, 118, 166, 216, 266],
    [6.0, 0, -2.2, 0, 0.8, 4.5],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    },
  );

  const camRotateZ = interpolate(frame, [0, 74], [-1.4, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  // Subtle motion blur on the forward push-through handoff (f222..252)
  const handoffBlur = interpolate(frame, [222, 252], [0, 13], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });

  // Beat 1: "introducing" entrance & crisp spatial recession
  const introEnter = spring({
    frame: Math.max(0, frame - 6),
    fps,
    config: { mass: 1.0, stiffness: 185, damping: 26 },
  });

  const introRecede = interpolate(frame, [88, 134], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });

  const introOpacity =
    interpolate(frame, [6, 30], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    }) *
    (1 - introRecede);

  const introScale = (0.96 + 0.04 * introEnter) * (1 - 0.36 * introRecede);
  const introBlur = introRecede * 14;

  // Beat 2: "Gyro 0.2.0" crisp optical focus-in -> tight hold -> push-through fade
  const titleEnter = interpolate(frame, [112, 154], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  const titleExit = interpolate(frame, [228, 250], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });

  const titleBlur = (1 - titleEnter) * 13;

  return (
    <AbsoluteFill
      name="Opening — Introducing Gyro 0.2.0"
      style={{
        backgroundColor: standalone ? "#F8F8F6" : "transparent",
        overflow: "hidden",
      }}
    >
      {standalone && (
        <WarmLightCanvas
          phaseOffset={0}
          coolStrength={0.13}
          warmStrength={0.11}
          parallaxX={camPanX}
        />
      )}

      <CinemaCamera
        zoom={camZoom}
        panX={camPanX}
        rotateX={camRotateX}
        rotateZ={camRotateZ}
        blurPx={handoffBlur}
        driftPhase={0}
        driftAmount={0.85}
      >
        {/* Beat 1: "introducing" */}
        {introOpacity > 0.005 && (
          <Interactive.Div
            name="Introducing Title"
            style={{
              position: "absolute",
              fontFamily: FONT_DISPLAY,
              fontSize: 132,
              fontWeight: 600,
              letterSpacing: "-0.05em",
              color: "#111111",
              lineHeight: 1,
              opacity: introOpacity,
              scale: `${introScale.toFixed(4)}`,
              filter:
                introBlur > 0.1 ? `blur(${introBlur.toFixed(2)}px)` : undefined,
            }}
          >
            introducing
          </Interactive.Div>
        )}

        {/* Beat 2: "Gyro 0.2.0" */}
        {titleEnter > 0.005 && titleExit > 0.005 && (
          <Interactive.Div
            name="Gyro 0.2.0 Title"
            style={{
              position: "absolute",
              display: "flex",
              alignItems: "baseline",
              gap: 28,
              opacity: titleEnter * titleExit,
              scale: `${(1.12 - 0.12 * titleEnter).toFixed(4)}`,
              filter:
                titleBlur > 0.1 ? `blur(${titleBlur.toFixed(2)}px)` : undefined,
            }}
          >
            <span
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 148,
                fontWeight: 600,
                letterSpacing: "-0.055em",
                color: "#111111",
                lineHeight: 1,
              }}
            >
              Gyro
            </span>
            <span
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 148,
                fontWeight: 400,
                letterSpacing: "-0.045em",
                color: "#111111",
                lineHeight: 1,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              0.2.0
            </span>
          </Interactive.Div>
        )}
      </CinemaCamera>
    </AbsoluteFill>
  );
};
