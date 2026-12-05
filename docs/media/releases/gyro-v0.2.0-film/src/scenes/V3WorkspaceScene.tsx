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
 * Act 2 — Real Gyro v0.2.0 Workspace: Chat, Diff Review & Live Canvas (210 frames / 7.0s)
 * Uses REAL high-res light-mode Gyro screenshots (companion-review.png & companion-canvas.png)
 * framed inside a crisp macOS hardware bezel — zero fake mock UI!
 *
 * 0..36   : Smooth 3D tilt settle into dead-center full Gyro workspace (Chat + Review diff).
 * 36..118 : Smooth macro push (1.0x -> 1.48x) onto the real right-hand Review diff & Edited files,
 *           holding evenly so every changed line is crystal-clear.
 * 118..146: Pulls cleanly back to dead-center while switching right panel to live Canvas Preview.
 * 146..210: Gentle continuous 3D studio drift showing interactive Canvas beside Chat.
 */
export const V3WorkspaceScene: React.FC = () => {
  const frame = useCurrentFrame();

  const showCanvas = frame >= 124;

  const enterOpacity = interpolate(frame, [0, 16], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  const exitOpacity = interpolate(frame, [194, 210], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Smooth, balanced camera choreography — never jerky, always optically balanced
  const zoom =
    frame < 34
      ? interpolate(frame, [0, 34], [0.92, 1.0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : frame < 114
        ? interpolate(frame, [34, 72, 114], [1.0, 1.46, 1.50], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_SMOOTH,
          })
        : interpolate(frame, [114, 152, 210], [1.50, 1.0, 1.05], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          });

  // Focus gently onto the real Diff Review right half during macro zoom, then return to exact center (0)
  const panX =
    frame < 34
      ? 0
      : frame < 114
        ? interpolate(frame, [34, 72], [0, -210], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_SMOOTH,
          })
        : interpolate(frame, [114, 152], [-210, 0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          });

  const panY =
    frame < 34
      ? interpolate(frame, [0, 34], [28, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : frame < 114
        ? interpolate(frame, [34, 72], [0, 18], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_SMOOTH,
          })
        : interpolate(frame, [114, 152], [18, 0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          });

  const rotateX =
    frame < 34
      ? interpolate(frame, [0, 34], [9, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : interpolate(frame, [34, 72, 152, 210], [0, 3.5, 1.5, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });

  const rotateY = interpolate(frame, [34, 72, 152, 210], [0, -6, 3.5, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const canvasCrossfade = interpolate(frame, [120, 136], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const sheenX = interpolate(frame, [10, 100, 128, 200], [-960, 960, -960, 960], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Caption fades cleanly during macro zoom so it never overlaps the zoomed window
  const captionOpacity =
    enterOpacity *
    exitOpacity *
    interpolate(frame, [38, 52, 126, 144], [1, 0, 0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });

  return (
    <AbsoluteFill
      name="V3 Real Workspace Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={panX}
        parallaxY={panY}
        cobaltIntensity={0.08}
        coralIntensity={0.05}
      />

      {/* Crisp dead-center caption above the real macOS window */}
      <Interactive.Div
        name="Workspace Caption"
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
            color: "#2056EE",
            fontWeight: 500,
          }}
        >
          {showCanvas ? "LIVE INTERACTIVE CANVAS" : "CHAT · SUB-AGENTS · DIFF REVIEW"}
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
          {showCanvas
            ? "Preview live output right beside the chat."
            : "Review every change beside the conversation."}
        </div>
      </Interactive.Div>

      <CameraRig
        zoom={zoom}
        panX={panX}
        panY={panY}
        rotateX={rotateX}
        rotateY={rotateY}
      >
        <Interactive.Div
          name="Real Gyro macOS Window"
          style={{
            position: "relative",
            marginTop: 108,
            opacity: enterOpacity * exitOpacity,
          }}
        >
          <MacWindowFrame
            src="screens/companion-review.png"
            width={1260}
            height={808}
            sheenX={sheenX}
          />
          {canvasCrossfade > 0.01 && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                opacity: canvasCrossfade,
              }}
            >
              <MacWindowFrame
                src="screens/companion-canvas.png"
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
