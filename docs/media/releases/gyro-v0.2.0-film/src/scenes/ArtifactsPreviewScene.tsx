import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  useCurrentFrame,
} from "remotion";
import {
  EASE_IN_OUT,
  EASE_OUT,
  FONT_DISPLAY,
  FONT_MONO,
  FONT_TEXT,
  StudioCursor,
} from "../ui/brand";

/**
 * Scene 4 — Artifacts Library & Native App Preview (240 frames / 8.0s)
 * Beat 1 (0..118): Macro-isolated Artifacts Library card where cursor clicks
 *                  Revision 1 -> Revision 2, live document updates cleanly.
 * Beat 2 (110..240): Smooth stage glide reveals Native iPhone 17 Pro App Preview
 *                    in crisp light mode with coral Annotation crop & Compare wipe!
 */
export const ArtifactsPreviewScene: React.FC = () => {
  const frame = useCurrentFrame();

  // Revision 2 clicked around local frame 58
  const rev2 = frame >= 60;

  // Stage pans smoothly left to bring iPhone 17 Pro preview center-right (frames 110..146)
  const stageShift = interpolate(frame, [108, 146], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_IN_OUT,
  });

  // Before / After compare wipe inside the iPhone preview (frames 162..204)
  const comparePct = interpolate(frame, [162, 206], [18, 86], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_IN_OUT,
  });

  const cursorX = interpolate(frame, [30, 56, 84, 102], [1220, 1444, 1444, 1520], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_IN_OUT,
  });
  const cursorY = interpolate(frame, [30, 56, 84, 102], [580, 338, 338, 420], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_IN_OUT,
  });
  const cursorOpacity = interpolate(frame, [26, 36, 88, 102], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const clickProgress = interpolate(frame, [56, 74], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      name="Artifacts and Preview Stage"
      style={{
        backgroundColor: "#060607",
        justifyContent: "center",
        alignItems: "center",
        overflow: "hidden",
      }}
    >
      {/* Ambient studio lighting shifting from cobalt (Artifacts) to coral/blue (Device Preview) */}
      <Interactive.Div
        name="Artifacts Ambient Glow"
        style={{
          position: "absolute",
          width: 1220,
          height: 600,
          borderRadius: "50%",
          background:
            stageShift > 0.5
              ? "radial-gradient(ellipse at 64% 52%, rgba(255, 113, 80, 0.22) 0%, rgba(143, 168, 255, 0.18) 48%, transparent 78%)"
              : "radial-gradient(ellipse at 48% 50%, rgba(143, 168, 255, 0.22) 0%, rgba(94, 216, 164, 0.10) 52%, transparent 78%)",
          filter: "blur(76px)",
          opacity: interpolate(frame, [0, 24], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      />

      {/* Dynamic top headline */}
      <Interactive.Div
        name="Artifacts Headline"
        style={{
          position: "absolute",
          top: 86,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 12,
          opacity: interpolate(frame, [0, 20], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
          }),
        }}
      >
        <div
          style={{
            fontFamily: FONT_MONO,
            fontSize: 20,
            letterSpacing: "0.14em",
            textTransform: "uppercase",
            color: stageShift > 0.5 ? "#FF7150" : "#8FA8FF",
          }}
        >
          {stageShift > 0.5
            ? "NATIVE DEVICE & SIMULATOR PREVIEW"
            : "ARTIFACTS LIBRARY · VERSIONED"}
        </div>
        <div
          style={{
            fontFamily: FONT_DISPLAY,
            fontSize: 62,
            fontWeight: 500,
            letterSpacing: "-0.038em",
            color: "#FFFFFF",
          }}
        >
          {stageShift > 0.5
            ? "Inspect, annotate, and compare native apps."
            : "Every artifact, versioned and ready."}
        </div>
      </Interactive.Div>

      {/* Artifacts Library Card (slides smoothly left when iPhone preview enters) */}
      <Interactive.Div
        name="Artifacts Library Card"
        style={{
          position: "absolute",
          top: 266,
          left: 360,
          width: 1200,
          height: 670,
          borderRadius: 28,
          backgroundColor: "#131315",
          border: "1px solid rgba(255, 255, 255, 0.13)",
          boxShadow:
            "0 36px 96px rgba(0, 0, 0, 0.78), inset 0 1px 0 rgba(255, 255, 255, 0.08)",
          display: "flex",
          overflow: "hidden",
          opacity: interpolate(frame, [8, 30], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
          }),
          translate: `${(-stageShift * 265).toFixed(1)}px 0px`,
          scale: `${(1 - stageShift * 0.11).toFixed(4)}`,
        }}
      >
        {/* Left artifacts list column */}
        <div
          style={{
            width: 340,
            backgroundColor: "#18181A",
            borderRight: "1px solid rgba(255, 255, 255, 0.08)",
            padding: "26px 20px",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "0 8px 10px",
            }}
          >
            <span
              style={{
                fontFamily: FONT_TEXT,
                fontSize: 24,
                fontWeight: 600,
                color: "#FFFFFF",
              }}
            >
              Artifacts
            </span>
            <span
              style={{
                fontFamily: FONT_MONO,
                fontSize: 15,
                color: "#8E8E93",
              }}
            >
              aurora
            </span>
          </div>

          {[
            {
              title: "Sync queue rollout",
              meta: "Document · rev 2",
              active: true,
              tag: "Markdown",
            },
            {
              title: "Retry state machine",
              meta: "Diagram · rev 1",
              active: false,
              tag: "Mermaid",
            },
            {
              title: "Checkout summary UI",
              meta: "Interactive · rev 3",
              active: false,
              tag: "HTML",
            },
          ].map((item) => (
            <div
              key={item.title}
              style={{
                padding: "16px 18px",
                borderRadius: 16,
                backgroundColor: item.active ? "#26272B" : "transparent",
                border: item.active
                  ? "1px solid rgba(143, 168, 255, 0.35)"
                  : "1px solid transparent",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div
                style={{
                  fontFamily: FONT_TEXT,
                  fontSize: 21,
                  fontWeight: 500,
                  color: item.active ? "#FFFFFF" : "#A1A1A6",
                }}
              >
                {item.title}
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontFamily: FONT_MONO,
                  fontSize: 15,
                  color: "#7E7E85",
                }}
              >
                <span>{item.meta}</span>
                <span style={{ color: item.active ? "#8FA8FF" : "#6E6E73" }}>
                  {item.tag}
                </span>
              </div>
            </div>
          ))}
        </div>

        {/* Right artifact canvas + revision switcher */}
        <div
          style={{
            flex: 1,
            padding: "32px 38px",
            display: "flex",
            flexDirection: "column",
            gap: 24,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 34,
                  fontWeight: 600,
                  color: "#FFFFFF",
                  letterSpacing: "-0.025em",
                }}
              >
                Sync queue rollout
              </div>
              <div
                style={{
                  fontFamily: FONT_TEXT,
                  fontSize: 19,
                  color: "#8E8E93",
                }}
              >
                Document · {rev2 ? "Revision 2 · Backoff verified" : "Revision 1 · Draft"}
              </div>
            </div>

            {/* Revision pills */}
            <div
              style={{
                display: "flex",
                gap: 8,
                padding: 5,
                borderRadius: 14,
                backgroundColor: "#1D1D20",
                border: "1px solid rgba(255, 255, 255, 0.09)",
              }}
            >
              <div
                style={{
                  padding: "9px 18px",
                  borderRadius: 10,
                  fontFamily: FONT_TEXT,
                  fontSize: 19,
                  fontWeight: 500,
                  backgroundColor: !rev2 ? "#323338" : "transparent",
                  color: !rev2 ? "#FFFFFF" : "#8E8E93",
                }}
              >
                Revision 1
              </div>
              <div
                style={{
                  padding: "9px 18px",
                  borderRadius: 10,
                  fontFamily: FONT_TEXT,
                  fontSize: 19,
                  fontWeight: 500,
                  backgroundColor: rev2 ? "#8FA8FF" : "transparent",
                  color: rev2 ? "#0A0C14" : "#A1A1A6",
                  boxShadow: rev2
                    ? "0 0 24px rgba(143, 168, 255, 0.45)"
                    : "none",
                }}
              >
                Revision 2
              </div>
            </div>
          </div>

          <div
            style={{
              height: 1,
              backgroundColor: "rgba(255, 255, 255, 0.08)",
            }}
          />

          {/* Document body morphing between Revision 1 and Revision 2 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div
              style={{
                fontFamily: FONT_TEXT,
                fontSize: 24,
                color: "#E5E5EA",
                lineHeight: 1.5,
              }}
            >
              {rev2
                ? "Bounded retries cap at 5 attempts with exponential backoff and full jitter coverage."
                : "Verify the bounded retry behavior in staging before rollout."}
            </div>

            {/* Code snippet card inside Artifact */}
            <div
              style={{
                padding: "22px 26px",
                borderRadius: 18,
                backgroundColor: "#0B0B0D",
                border: rev2
                  ? "1px solid rgba(94, 216, 164, 0.32)"
                  : "1px solid rgba(255, 255, 255, 0.09)",
                fontFamily: FONT_MONO,
                fontSize: 20,
                lineHeight: 1.7,
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              <div style={{ color: "#7E7E85" }}>{"// src/sync.ts"}</div>
              {rev2 ? (
                <>
                  <div
                    style={{
                      color: "#FF8995",
                      backgroundColor: "rgba(255, 137, 149, 0.10)",
                      padding: "2px 10px",
                      borderRadius: 6,
                    }}
                  >
                    {"- const MAX_ATTEMPTS = Infinity;"}
                  </div>
                  <div
                    style={{
                      color: "#5ED8A4",
                      backgroundColor: "rgba(94, 216, 164, 0.12)",
                      padding: "2px 10px",
                      borderRadius: 6,
                    }}
                  >
                    {"+ const MAX_ATTEMPTS = 5;"}
                  </div>
                  <div
                    style={{
                      color: "#5ED8A4",
                      backgroundColor: "rgba(94, 216, 164, 0.12)",
                      padding: "2px 10px",
                      borderRadius: 6,
                    }}
                  >
                    {"+ await delay(backoff(attempt, { jitter: true }));"}
                  </div>
                </>
              ) : (
                <>
                  <div style={{ color: "#E5E5EA", padding: "2px 10px" }}>
                    {"const MAX_ATTEMPTS = 5;"}
                  </div>
                  <div style={{ color: "#8FA8FF", padding: "2px 10px" }}>
                    {"await delay(backoff(attempt));"}
                  </div>
                </>
              )}
            </div>

            <div style={{ display: "flex", gap: 12, marginTop: 6 }}>
              <div
                style={{
                  padding: "10px 18px",
                  borderRadius: 12,
                  backgroundColor: "rgba(255, 255, 255, 0.07)",
                  fontFamily: FONT_TEXT,
                  fontSize: 18,
                  color: "#D4D4D8",
                }}
              >
                Pinned to aurora
              </div>
              <div
                style={{
                  padding: "10px 18px",
                  borderRadius: 12,
                  backgroundColor: rev2
                    ? "rgba(94, 216, 164, 0.14)"
                    : "rgba(143, 168, 255, 0.12)",
                  fontFamily: FONT_MONO,
                  fontSize: 18,
                  color: rev2 ? "#5ED8A4" : "#8FA8FF",
                }}
              >
                {rev2 ? "✓ 12/12 tests passing" : "Restore revision"}
              </div>
            </div>
          </div>
        </div>
      </Interactive.Div>

      {/* Native iPhone 17 Pro App Preview Panel (glides in smoothly from right on Beat 2) */}
      <Interactive.Div
        name="Native iPhone Preview"
        style={{
          position: "absolute",
          top: 236,
          right: 128,
          width: 470,
          height: 750,
          borderRadius: 34,
          backgroundColor: "#141416",
          border: "1px solid rgba(255, 113, 80, 0.34)",
          boxShadow:
            "0 40px 100px rgba(0, 0, 0, 0.84), 0 0 60px rgba(255, 113, 80, 0.16)",
          padding: "20px 24px 24px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 16,
          opacity: stageShift,
          translate: `${((1 - stageShift) * 260).toFixed(1)}px 0px`,
          scale: `${(0.92 + 0.08 * stageShift).toFixed(4)}`,
        }}
      >
        {/* Preview toolbar */}
        <div
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div
              style={{
                width: 9,
                height: 9,
                borderRadius: "50%",
                backgroundColor: "#5ED8A4",
              }}
            />
            <span
              style={{
                fontFamily: FONT_TEXT,
                fontSize: 19,
                fontWeight: 500,
                color: "#FFFFFF",
              }}
            >
              iPhone 17 Pro
            </span>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <span
              style={{
                fontFamily: FONT_MONO,
                fontSize: 14,
                color: "#FF7150",
                backgroundColor: "rgba(255, 113, 80, 0.14)",
                padding: "5px 11px",
                borderRadius: 8,
              }}
            >
              Compare
            </span>
            <span
              style={{
                fontFamily: FONT_MONO,
                fontSize: 14,
                color: "#C6C6CA",
                backgroundColor: "rgba(255, 255, 255, 0.08)",
                padding: "5px 11px",
                borderRadius: 8,
              }}
            >
              Annotate
            </span>
          </div>
        </div>

        {/* Realistic iPhone 17 Pro Hardware Bezel */}
        <div
          style={{
            width: 312,
            height: 640,
            borderRadius: 50,
            backgroundColor: "#0A0A0B",
            border: "5px solid #35353A",
            boxShadow:
              "0 24px 60px rgba(0, 0, 0, 0.72), inset 0 0 0 2px rgba(255, 255, 255, 0.08)",
            padding: 11,
            position: "relative",
            overflow: "hidden",
          }}
        >
          {/* Inner high-contrast light iOS screen */}
          <div
            style={{
              width: "100%",
              height: "100%",
              borderRadius: 40,
              backgroundColor: "#FAF9F7",
              position: "relative",
              overflow: "hidden",
            }}
          >
            {/* Dynamic Island */}
            <div
              style={{
                position: "absolute",
                top: 12,
                left: "50%",
                marginLeft: -42,
                width: 84,
                height: 24,
                borderRadius: 999,
                backgroundColor: "#0A0A0B",
                zIndex: 10,
              }}
            />

            {/* "AFTER" polished light screen (underneath, revealed left of compare line) */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                padding: "56px 22px 24px",
                display: "flex",
                flexDirection: "column",
                gap: 16,
                backgroundColor: "#FAF9F7",
              }}
            >
              <div
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 12,
                  color: "#315BCA",
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                }}
              >
                AURORA SYNC · LIVE
              </div>
              <div
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 28,
                  fontWeight: 600,
                  color: "#111214",
                  letterSpacing: "-0.03em",
                  lineHeight: 1.12,
                }}
              >
                Queue healthy
              </div>
              <div
                style={{
                  padding: "16px 18px",
                  borderRadius: 18,
                  backgroundColor: "#FFFFFF",
                  border: "1px solid rgba(16, 20, 42, 0.09)",
                  boxShadow: "0 8px 24px rgba(16, 20, 42, 0.06)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontFamily: FONT_TEXT,
                    fontSize: 15,
                    color: "#52525B",
                  }}
                >
                  <span>Retry cap</span>
                  <strong style={{ color: "#111214" }}>5 attempts</strong>
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontFamily: FONT_TEXT,
                    fontSize: 15,
                    color: "#52525B",
                  }}
                >
                  <span>Backoff</span>
                  <strong style={{ color: "#20764D" }}>Exponential</strong>
                </div>
                <div
                  style={{
                    height: 8,
                    borderRadius: 999,
                    backgroundColor: "#ECEEF5",
                    overflow: "hidden",
                    marginTop: 4,
                  }}
                >
                  <div
                    style={{
                      width: "92%",
                      height: "100%",
                      borderRadius: 999,
                      background: "linear-gradient(90deg, #315BCA, #20764D)",
                    }}
                  />
                </div>
              </div>

              {/* Coral annotation callout box */}
              <div
                style={{
                  padding: "14px 16px",
                  borderRadius: 14,
                  backgroundColor: "#315BCA",
                  color: "#FFFFFF",
                  fontFamily: FONT_TEXT,
                  fontSize: 16,
                  fontWeight: 500,
                  textAlign: "center",
                  boxShadow: "0 10px 24px rgba(49, 91, 202, 0.30)",
                  marginTop: 4,
                }}
              >
                Flush queue now
              </div>

              <div
                style={{
                  marginTop: "auto",
                  padding: "12px 14px",
                  borderRadius: 14,
                  backgroundColor: "rgba(32, 118, 77, 0.10)",
                  fontFamily: FONT_MONO,
                  fontSize: 13,
                  color: "#20764D",
                  textAlign: "center",
                }}
              >
                After · Rebuild verified
              </div>
            </div>

            {/* "BEFORE" clipped overlay on right side of Compare line */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                clipPath: `inset(0 0 0 ${comparePct.toFixed(1)}%)`,
                backgroundColor: "#EFEEF0",
                padding: "56px 22px 24px",
                display: "flex",
                flexDirection: "column",
                gap: 16,
              }}
            >
              <div
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 12,
                  color: "#8E8E93",
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                }}
              >
                AURORA SYNC · BEFORE
              </div>
              <div
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 28,
                  fontWeight: 600,
                  color: "#7A7A80",
                  letterSpacing: "-0.03em",
                  lineHeight: 1.12,
                }}
              >
                Retrying…
              </div>
              <div
                style={{
                  padding: "16px 18px",
                  borderRadius: 12,
                  backgroundColor: "#FFFFFF",
                  border: "1px dashed #D4D4D8",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontFamily: FONT_TEXT,
                    fontSize: 15,
                    color: "#71717A",
                  }}
                >
                  <span>Retry cap</span>
                  <strong style={{ color: "#A6314B" }}>∞ Unbounded</strong>
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontFamily: FONT_TEXT,
                    fontSize: 15,
                    color: "#71717A",
                  }}
                >
                  <span>Backoff</span>
                  <strong>None</strong>
                </div>
              </div>
            </div>

            {/* Vertical Compare divider handle */}
            <div
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: `${comparePct.toFixed(1)}%`,
                width: 2.5,
                backgroundColor: "#FF7150",
                boxShadow: "0 0 14px rgba(255, 113, 80, 0.85)",
                zIndex: 8,
              }}
            >
              <div
                style={{
                  position: "absolute",
                  top: "52%",
                  left: -13,
                  width: 28,
                  height: 28,
                  borderRadius: "50%",
                  backgroundColor: "#FF7150",
                  border: "2.5px solid #FFFFFF",
                  boxShadow: "0 4px 14px rgba(0,0,0,0.35)",
                }}
              />
            </div>
          </div>
        </div>
      </Interactive.Div>

      <StudioCursor
        x={cursorX}
        y={cursorY}
        opacity={cursorOpacity}
        clickProgress={clickProgress}
      />
    </AbsoluteFill>
  );
};
