import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { FONT_DISPLAY, FONT_MONO } from "../ui/brand";
import {
  CinemaCamera,
  EASE_DECISIVE,
  EASE_EXIT,
  EASE_GLIDE_IN,
  EASE_GLIDE_OUT,
  MinimalCursor,
  WarmLightCanvas,
} from "../ui/v5Stage";

type DiffLine = {
  n: number;
  code: string;
  kind?: "ctx" | "del" | "add";
};

const LEFT_LINES: DiffLine[] = [
  { n: 1, code: 'import { backoff, delay } from "./backoff";', kind: "ctx" },
  { n: 2, code: "", kind: "ctx" },
  { n: 3, code: "const MAX_ATTEMPTS = Infinity;", kind: "del" },
  { n: 4, code: "", kind: "ctx" },
  { n: 5, code: "export async function drain(queue: Queue) {", kind: "ctx" },
  { n: 6, code: "  while (queue.pending.length) {", kind: "del" },
  { n: 7, code: "    try {", kind: "ctx" },
  { n: 8, code: "      await queue.sendNext();", kind: "ctx" },
  { n: 9, code: "    } catch (error) {", kind: "ctx" },
  { n: 10, code: "      await delay(1000);", kind: "del" },
  { n: 11, code: "    }", kind: "ctx" },
  { n: 12, code: "  }", kind: "ctx" },
  { n: 13, code: "}", kind: "ctx" },
];

const RIGHT_LINES: DiffLine[] = [
  { n: 1, code: 'import { backoff, delay } from "./backoff";', kind: "ctx" },
  { n: 2, code: "", kind: "ctx" },
  { n: 3, code: "const MAX_ATTEMPTS = 5;", kind: "add" },
  { n: 4, code: "", kind: "ctx" },
  { n: 5, code: "export async function drain(queue: Queue) {", kind: "ctx" },
  { n: 6, code: "  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {", kind: "add" },
  { n: 7, code: "    try {", kind: "ctx" },
  { n: 8, code: "      await queue.sendNext();", kind: "ctx" },
  { n: 9, code: "    } catch (error) {", kind: "ctx" },
  { n: 10, code: "      if (attempt === MAX_ATTEMPTS - 1) throw error;", kind: "add" },
  { n: 11, code: "      await delay(backoff(attempt));", kind: "add" },
  { n: 12, code: "    }", kind: "ctx" },
  { n: 13, code: "  }", kind: "ctx" },
];

/**
 * Scene 4 — Clarity: Diff Review (0:17 - 0:22 | from 1020, 326f @ 60fps)
 * - Starts with a tight, angled macro close-up gliding smoothly across the changed code lines in src/sync.ts.
 * - Pulls back smoothly to full clarity as the cursor moves directly onto the "Approve" badge
 *   in the top right header and clicks it (f198) with a crisp green confirmation pulse.
 * - Pulls back downward cleanly over f292..326 into Scene 5.
 */
export const V5DiffClarityScene: React.FC<{ standalone?: boolean }> = ({
  standalone = true,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const enterOpacity = interpolate(frame, [6, 20], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });
  const exitOpacity = interpolate(frame, [296, 314], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });
  const sceneOpacity = enterOpacity * exitOpacity;

  // Camera choreography:
  // 0..124: tight angled close-up gliding smoothly across green changed lines in src/sync.ts
  // 124..192: smooth pull-back revealing full diff + headline as cursor targets top-right "Approve"
  // 192..290: gentle calm drift during Approve click & confirmation read
  // 290..326: pull-back downward glide into Scene 5!
  const camZoom =
    frame < 290
      ? interpolate(frame, [0, 34, 124, 192, 290], [1.34, 1.44, 1.38, 0.98, 0.955], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : interpolate(frame, [290, 326], [0.955, 0.78], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_OUT,
        });

  const camPanX =
    frame < 38
      ? interpolate(frame, [6, 38], [1580, -145], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_IN,
        })
      : interpolate(frame, [38, 124, 192], [-145, -245, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        });

  const camPanY =
    frame < 290
      ? interpolate(frame, [0, 34, 124, 192], [50, 74, -54, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : interpolate(frame, [290, 326], [0, 260], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_OUT,
        });

  const camRotateX =
    frame < 290
      ? interpolate(frame, [0, 124, 192], [8.5, 6.2, 1.2], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : interpolate(frame, [290, 326], [1.2, 8.5], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_OUT,
        });

  const camRotateY =
    frame < 34
      ? interpolate(frame, [0, 34], [6.0, -9.0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_IN,
        })
      : interpolate(frame, [34, 124, 192], [-9.0, -5.2, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        });

  const transitionBlur =
    interpolate(frame, [0, 24], [8.5, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_GLIDE_IN,
    }) +
    interpolate(frame, [294, 326], [0, 9.5], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_GLIDE_OUT,
    });

  // Cursor moves smoothly onto top-right "Approve" pill (x≈1596, y≈342) and clicks at f198!
  const CLICK_FRAME = 198;
  const cursorOpacity = interpolate(frame, [142, 156, 252, 272], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const cursorX = interpolate(
    frame,
    [142, 194, 224, 272],
    [1310, 1598, 1612, 1740],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    },
  );
  const cursorY = interpolate(
    frame,
    [142, 194, 224, 272],
    [560, 344, 354, 430],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    },
  );
  const clickProgress = interpolate(frame, [CLICK_FRAME - 2, CLICK_FRAME + 28], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const approved = frame >= CLICK_FRAME + 2;
  const approveSpring = spring({
    frame: Math.max(0, frame - (CLICK_FRAME + 2)),
    fps,
    config: { mass: 0.9, stiffness: 270, damping: 26 },
  });

  // Subtle green confirmation pulse radiating out from the Approve badge + green diff sweep
  const confirmPulse =
    frame >= CLICK_FRAME + 2 && frame <= CLICK_FRAME + 36
      ? interpolate(frame, [CLICK_FRAME + 2, CLICK_FRAME + 36], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : 1;

  const lineShimmer =
    frame >= CLICK_FRAME + 2 && frame <= CLICK_FRAME + 42
      ? interpolate(
          frame,
          [CLICK_FRAME + 2, CLICK_FRAME + 14, CLICK_FRAME + 42],
          [0, 1, 0],
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
        )
      : 0;

  // Headline reveals cleanly as the camera pulls back from the macro close-up
  const headlineOpacity = interpolate(frame, [112, 156], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  const renderRow = (line: DiffLine, side: "left" | "right") => {
    const isDel = line.kind === "del";
    const isAdd = line.kind === "add";
    const bg = isAdd
      ? `rgba(23, 138, 91, ${(0.095 + 0.085 * lineShimmer).toFixed(3)})`
      : isDel
        ? "rgba(220, 56, 78, 0.085)"
        : "transparent";
    const sign = isDel ? "−" : isAdd ? "+" : " ";
    const signColor = isDel ? "#C42B44" : isAdd ? "#137B50" : "transparent";
    const codeColor = isDel ? "#8F1D30" : isAdd ? "#0F5B3B" : "#27272A";

    return (
      <div
        key={`${side}-${line.n}`}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          height: 36,
          padding: "0 20px",
          backgroundColor: bg,
          boxShadow:
            isAdd && approved
              ? `inset 2.5px 0 0 rgba(19, 123, 80, ${(0.45 + 0.45 * lineShimmer).toFixed(2)})`
              : undefined,
          fontFamily: FONT_MONO,
          fontSize: 16.5,
          lineHeight: 1,
          whiteSpace: "pre",
        }}
      >
        <span
          style={{
            width: 24,
            textAlign: "right",
            color: "#A1A1AA",
            fontVariantNumeric: "tabular-nums",
            flexShrink: 0,
            fontSize: 14,
          }}
        >
          {line.n}
        </span>
        <span
          style={{
            width: 14,
            color: signColor,
            fontWeight: 600,
            flexShrink: 0,
          }}
        >
          {sign}
        </span>
        <span
          style={{
            color: codeColor,
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {line.code}
        </span>
      </div>
    );
  };

  return (
    <AbsoluteFill
      name="Diff Review — Clarity"
      style={{
        backgroundColor: standalone ? "#F8F8F6" : "transparent",
        overflow: "hidden",
      }}
    >
      {standalone && (
        <WarmLightCanvas
          phaseOffset={1020}
          coolStrength={0.11}
          warmStrength={0.09}
          parallaxX={camPanX}
          parallaxY={camPanY}
        />
      )}

      <CinemaCamera
        zoom={camZoom}
        panX={camPanX}
        panY={camPanY}
        rotateX={camRotateX}
        rotateY={camRotateY}
        blurPx={transitionBlur}
        opacity={sceneOpacity}
        driftPhase={1020}
        driftAmount={0.85}
      >
        <Interactive.Div
          name="Diff Clarity Stage"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 40,
          }}
        >
          {/* Crisp editorial copy above */}
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 54,
              fontWeight: 500,
              letterSpacing: "-0.038em",
              color: "#111111",
              lineHeight: 1.08,
              opacity: headlineOpacity,
              translate: `0px ${((1 - headlineOpacity) * 14).toFixed(1)}px`,
            }}
          >
            See what changed. Ship what’s right.
          </div>

          {/* Focused, elevated light-mode side-by-side Diff Card */}
          <div
            style={{
              width: 1460,
              borderRadius: 24,
              backgroundColor: "#FFFFFF",
              border: approved
                ? `1.5px solid rgba(19, 123, 80, ${(0.24 + 0.32 * lineShimmer).toFixed(2)})`
                : "1px solid rgba(17, 17, 17, 0.09)",
              boxShadow: approved
                ? `0 2px 4px rgba(17, 17, 17, 0.04), 0 36px 96px -20px rgba(19, 123, 80, ${(0.12 + 0.14 * lineShimmer).toFixed(2)}), 0 28px 80px -22px rgba(17, 17, 17, 0.12), inset 0 1px 0 rgba(255, 255, 255, 1)`
                : "0 2px 4px rgba(17, 17, 17, 0.04), 0 36px 96px -22px rgba(17, 17, 17, 0.15), inset 0 1px 0 rgba(255, 255, 255, 1)",
              overflow: "hidden",
            }}
          >
            {/* Minimal file diff header with interactive top-right Approve badge */}
            <div
              style={{
                height: 56,
                padding: "0 24px",
                borderBottom: "1px solid rgba(17, 17, 17, 0.07)",
                backgroundColor: "#FBFBFA",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                <span
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: 16,
                    fontWeight: 600,
                    color: "#111111",
                  }}
                >
                  src/sync.ts
                </span>
                <span
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: 14,
                    color: "#8A8A8E",
                  }}
                >
                  HEAD ↔ Working tree
                </span>
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 16,
                  fontFamily: FONT_MONO,
                  fontSize: 15,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                <span style={{ color: "#137B50", fontWeight: 600 }}>+4</span>
                <span style={{ color: "#C42B44", fontWeight: 600 }}>−3</span>

                {/* Interactive Approve -> ✓ Approved Badge */}
                <div style={{ position: "relative" }}>
                  {/* Subtle expanding green confirmation pulse ring */}
                  {approved && confirmPulse < 0.99 && (
                    <div
                      style={{
                        position: "absolute",
                        inset: -6,
                        borderRadius: 999,
                        border: "2px solid #137B50",
                        scale: `${(0.95 + confirmPulse * 0.42).toFixed(3)}`,
                        opacity: (1 - confirmPulse) * 0.65,
                        pointerEvents: "none",
                      }}
                    />
                  )}
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 7,
                      minWidth: 118,
                      padding: "6px 16px",
                      borderRadius: 999,
                      fontFamily: FONT_DISPLAY,
                      fontSize: 14,
                      fontWeight: 600,
                      letterSpacing: "-0.01em",
                      backgroundColor: approved ? "#137B50" : "#FFFFFF",
                      color: approved ? "#FFFFFF" : "#111111",
                      border: approved
                        ? "1px solid #137B50"
                        : "1px solid rgba(17, 17, 17, 0.16)",
                      boxShadow: approved
                        ? `0 6px 20px -4px rgba(19, 123, 80, ${(0.42 + 0.25 * lineShimmer).toFixed(2)})`
                        : "0 1px 2px rgba(17, 17, 17, 0.06)",
                      scale: approved
                        ? `${(0.94 + 0.06 * approveSpring).toFixed(3)}`
                        : "1",
                    }}
                  >
                    {approved ? "✓ Approved" : "Approve"}
                  </div>
                </div>
              </div>
            </div>

            {/* Two clean side-by-side panes */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                padding: "16px 0",
              }}
            >
              <div style={{ borderRight: "1px solid rgba(17, 17, 17, 0.07)" }}>
                {LEFT_LINES.map((l) => renderRow(l, "left"))}
              </div>
              <div>{RIGHT_LINES.map((l) => renderRow(l, "right"))}</div>
            </div>
          </div>
        </Interactive.Div>
      </CinemaCamera>

      <MinimalCursor
        x={cursorX}
        y={cursorY}
        opacity={cursorOpacity * sceneOpacity}
        clickProgress={clickProgress}
        ringColor="#137B50"
      />
    </AbsoluteFill>
  );
};
