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
 * Act 5 — Real Gyro Artifacts Library & Split Diff (180 frames / 6.0s)
 * Step A (0..48f): Clean statement card: "Save every artifact. Inspect every diff."
 * Step B (48..180f): Unobstructed dead-center real Gyro macOS window (no text competing above!)
 *   showing real artifacts-populated.png -> clean transition into real diff.png.
 */
export const V4ArtifactsDiffScene: React.FC = () => {
  const frame = useCurrentFrame();

  const inStatement = frame < 48;

  const stmtOpacity = interpolate(frame, [0, 14, 34, 48], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });
  const stmtZoom = interpolate(frame, [0, 20, 48], [1.12, 1.0, 0.96], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  // Step B (48..180f, local 0..132)
  const local = Math.max(0, frame - 48);
  const proofOpacity = interpolate(local, [0, 16, 118, 132], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const zoom =
    local < 64
      ? interpolate(local, [0, 26, 64], [0.95, 1.0, 1.24], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_SMOOTH,
        })
      : interpolate(local, [64, 96, 132], [1.24, 1.0, 1.04], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const panY =
    local < 64
      ? interpolate(local, [22, 64], [0, 115], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_SMOOTH,
        })
      : interpolate(local, [64, 96], [115, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        });

  const rotateY = interpolate(local, [0, 64, 96, 132], [3.5, -3.5, 2.5, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const diffFade = interpolate(local, [62, 78], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const sheenX = interpolate(local, [4, 62, 74, 130], [-960, 960, -960, 960], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      name="V4 Artifacts Diff Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxY={inStatement ? 0 : panY}
        cobaltIntensity={0.08}
        coralIntensity={0.05}
      />

      {inStatement ? (
        <CameraRig zoom={stmtZoom}>
          <Interactive.Div
            name="Artifacts Diff Statement"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 20,
              opacity: stmtOpacity,
              padding: "0 120px",
            }}
          >
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 20,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: "#2056EE",
                fontWeight: 500,
              }}
            >
              ARTIFACTS &amp; GIT WORKFLOW
            </div>
            <div
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 88,
                fontWeight: 500,
                letterSpacing: "-0.045em",
                color: "#101114",
                lineHeight: 1.06,
                textAlign: "center",
              }}
            >
              Save every artifact.
              <br />
              Inspect every diff.
            </div>
          </Interactive.Div>
        </CameraRig>
      ) : (
        <CameraRig zoom={zoom} panY={panY} rotateY={rotateY}>
          <Interactive.Div
            name="Real Gyro Artifacts and Split Diff"
            style={{
              position: "relative",
              opacity: proofOpacity,
            }}
          >
            <MacWindowFrame
              src="screens/artifacts-populated.png"
              width={1420}
              height={910}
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
                  width={1420}
                  height={910}
                  sheenX={sheenX}
                />
              </div>
            )}
          </Interactive.Div>
        </CameraRig>
      )}
    </AbsoluteFill>
  );
};
