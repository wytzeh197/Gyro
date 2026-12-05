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
 * Act 4 — Real Gyro UI: Diff Review & Live Canvas (195 frames / 6.5s)
 * Step A (0..48f): Clean statement card: "Review code and live previews side by side."
 * Step B (48..195f): Unobstructed dead-center real Gyro macOS window (no competing text above!)
 *   showing companion-review.png -> gentle zoom on the real diff -> clean switch to companion-canvas.png.
 */
export const V4WorkspaceScene: React.FC = () => {
  const frame = useCurrentFrame();

  const inStatement = frame < 48;

  // Step A: Statement card (0..48f)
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

  // Step B: Pure unobstructed real Gyro UI (48..195f, local 0..147)
  const local = Math.max(0, frame - 48);
  const proofOpacity = interpolate(local, [0, 16, 132, 147], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const zoom =
    local < 24
      ? interpolate(local, [0, 24], [0.94, 1.0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : local < 80
        ? interpolate(local, [24, 56, 80], [1.0, 1.38, 1.42], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_SMOOTH,
          })
        : interpolate(local, [80, 112, 147], [1.42, 1.0, 1.04], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          });

  const panX =
    local < 24
      ? 0
      : local < 80
        ? interpolate(local, [24, 56], [0, -185], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_SMOOTH,
          })
        : interpolate(local, [80, 112], [-185, 0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          });

  const rotateY = interpolate(local, [24, 56, 112, 147], [0, -5, 3, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const rotateX = interpolate(local, [0, 24, 56, 112], [7, 0, 2.5, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const canvasFade = interpolate(local, [82, 98], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const sheenX = interpolate(local, [4, 72, 86, 144], [-960, 960, -960, 960], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      name="V4 Workspace Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={inStatement ? 0 : panX}
        cobaltIntensity={0.08}
        coralIntensity={0.05}
      />

      {inStatement ? (
        <CameraRig zoom={stmtZoom}>
          <Interactive.Div
            name="Workspace Statement Card"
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
              DIFF REVIEW &amp; LIVE CANVAS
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
              Review code and live previews
              <br />
              side by side.
            </div>
          </Interactive.Div>
        </CameraRig>
      ) : (
        <CameraRig zoom={zoom} panX={panX} rotateX={rotateX} rotateY={rotateY}>
          <Interactive.Div
            name="Real Gyro Review and Canvas"
            style={{
              position: "relative",
              opacity: proofOpacity,
            }}
          >
            <MacWindowFrame
              src="screens/companion-review.png"
              width={1420}
              height={910}
              sheenX={sheenX}
            />
            {canvasFade > 0.01 && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  opacity: canvasFade,
                }}
              >
                <MacWindowFrame
                  src="screens/companion-canvas.png"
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
