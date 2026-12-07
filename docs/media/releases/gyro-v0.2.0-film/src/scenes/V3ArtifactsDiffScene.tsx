import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  useCurrentFrame,
} from "remotion";
import { FONT_DISPLAY, FONT_MONO } from "../ui/brand";
import {
  CameraRig,
  EASE_EXPO_OUT,
  EASE_SMOOTH,
  LightStudioBackdrop,
} from "../ui/camera";
import { MacWindowFrame } from "../ui/MacWindowFrame";

/**
 * Act 5 — Real Gyro Artifacts Library & Built-In Split Git Diff (150 frames / 5.0s)
 * Uses REAL light-mode Gyro v0.2.0 screenshots (artifacts-populated.png & diff.png)
 * framed dead-center inside the native macOS bezel.
 *
 * 0..72   : Real Artifacts Library (Sync queue rollout · Revision 1 | Revision 2),
 *           smooth centered macro push onto the Revision tabs.
 * 72..150 : Clean cross-switch into Real Source Control & Monaco Split Diff (diff.png),
 *           pulling smoothly back to dead-center full window.
 */
export const V3ArtifactsDiffScene: React.FC = () => {
  const frame = useCurrentFrame();

  const showDiff = frame >= 76;

  const enterOpacity = interpolate(frame, [0, 16], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });
  const exitOpacity = interpolate(frame, [136, 150], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const zoom =
    frame < 72
      ? interpolate(frame, [0, 34, 72], [0.94, 1.0, 1.32], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_SMOOTH,
        })
      : interpolate(frame, [72, 108, 150], [1.32, 1.0, 1.04], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const panX =
    frame < 72
      ? interpolate(frame, [26, 72], [0, -100], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_SMOOTH,
        })
      : interpolate(frame, [72, 108], [-100, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const panY =
    frame < 72
      ? interpolate(frame, [26, 72], [0, 120], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_SMOOTH,
        })
      : interpolate(frame, [72, 108], [120, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const rotateY = interpolate(frame, [0, 72, 108, 150], [4, -4, 3, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const diffFade = interpolate(frame, [70, 86], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const sheenX = interpolate(frame, [6, 74, 82, 146], [-960, 960, -960, 960], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const captionOpacity =
    enterOpacity *
    exitOpacity *
    interpolate(frame, [38, 54, 84, 98], [1, 0, 0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });

  return (
    <AbsoluteFill
      name="V3 Artifacts and Diff Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={panX}
        parallaxY={panY}
        cobaltIntensity={0.08}
        coralIntensity={0.06}
      />

      {/* Crisp dead-center caption above real window */}
      <Interactive.Div
        name="Artifacts Diff Caption"
        style={{
          position: "absolute",
          top: 52,
          left: 0,
          right: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 8,
          opacity: captionOpacity,
          zIndex: 10,
        }}
      >
        <div
          style={{
            fontFamily: FONT_MONO,
            fontSize: 17,
            letterSpacing: "0.14em",
            textTransform: "uppercase",
            color: showDiff ? "#178A5B" : "#2056EE",
            fontWeight: 500,
          }}
        >
          {showDiff ? "SOURCE CONTROL & SPLIT DIFF" : "VERSIONED ARTIFACTS LIBRARY"}
        </div>
        <div
          style={{
            fontFamily: FONT_DISPLAY,
            fontSize: 48,
            fontWeight: 500,
            letterSpacing: "-0.036em",
            color: "#101114",
            lineHeight: 1.08,
          }}
        >
          {showDiff
            ? "Inspect every line before you commit."
            : "Every artifact, saved with full revision history."}
        </div>
      </Interactive.Div>

      <CameraRig zoom={zoom} panX={panX} panY={panY} rotateY={rotateY}>
        <Interactive.Div
          name="Real Gyro Artifacts & Diff Window"
          style={{
            position: "relative",
            marginTop: 108,
            opacity: enterOpacity * exitOpacity,
          }}
        >
          <MacWindowFrame
            src="screens/artifacts-populated.png"
            width={1260}
            height={808}
            sheenX={sheenX}
          />
          {diffFade > 0.01 && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                opacity: diffFade,
              }}
            >
              <MacWindowFrame
                src="screens/diff.png"
                width={1260}
                height={808}
                sheenX={sheenX}
              />
            </div>
          )}
        </Interactive.Div>
      </CameraRig>
    </AbsoluteFill>
  );
};
