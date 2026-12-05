import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  useCurrentFrame,
} from "remotion";
import {
  FONT_DISPLAY,
  FONT_MONO,
  FONT_TEXT,
  GyroMark,
} from "../ui/brand";
import {
  CameraRig,
  EASE_EXPO_OUT,
  EASE_SMOOTH,
  LightStudioBackdrop,
} from "../ui/camera";

const REPLY_TEXT =
  "Done. drain() now caps at 5 attempts with exponential backoff and full test coverage.";

/**
 * Act 3 — Performance: Statement First -> Live 116 ms vs 26 ms UI Proof (225 frames / 7.5s)
 * Step A (0..56f): Clean, dead-center statement card:
 *   "Up to 10 agents at once."
 *   "4.5× faster to first visible reply."
 * Step B (56..225f): Live side-by-side Before (v0.1.6 · 116 ms) vs After (v0.2.0 · 26 ms)
 *   visual latency race + live streaming reply appearing immediately in v0.2.0 while Before waits!
 *   Verified Apple Silicon M1 8GB benchmark numbers (-77.6% latency, -26.9% App CPU).
 */
export const V4PerformanceScene: React.FC = () => {
  const frame = useCurrentFrame();

  const inStatement = frame < 56;

  // Step A: Statement card (0..56f)
  const stmtOpacity = interpolate(frame, [0, 14, 42, 56], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });
  const stmtZoom = interpolate(frame, [0, 22, 56], [1.12, 1.0, 0.96], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  // Step B: Side-by-side live timing race (56..225f)
  const local = Math.max(0, frame - 56);
  const proofOpacity = interpolate(local, [0, 16, 152, 169], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const proofZoom = interpolate(local, [0, 26, 169], [0.95, 1.0, 1.035], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  // Race starts at local=24 (0.8s into proof so viewer reads the two headers first!)
  // Simulated 120 ms timeline mapped cleanly across 72 frames (local 24..96) so the 4.5x difference is unmistakable:
  //   - v0.2.0 reaches 26 ms at local=24 + (26/116)*72 ≈ local=40!
  //   - v0.1.6 reaches 116 ms at local=96!
  const elapsedMs = interpolate(local, [24, 96], [0, 116], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const v020Ms = Math.min(26, Math.round(elapsedMs));
  const v020Done = elapsedMs >= 26;
  const v020BarPct = Math.min(100, (v020Ms / 116) * 100);

  const v016Ms = Math.min(116, Math.round(elapsedMs));
  const v016Done = elapsedMs >= 116;
  const v016BarPct = Math.min(100, (v016Ms / 116) * 100);

  // Live streaming text chars appear as soon as each version hits first visible reply!
  const v020Chars = v020Done
    ? Math.min(REPLY_TEXT.length, Math.floor((local - 40) * 2.2))
    : 0;
  const v016Chars = v016Done
    ? Math.min(REPLY_TEXT.length, Math.floor((local - 96) * 1.4))
    : 0;

  // Summary metrics bar fades in cleanly once the race finishes
  const summaryReveal = interpolate(local, [100, 118], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  return (
    <AbsoluteFill
      name="V4 Performance Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        cobaltIntensity={0.07}
        coralIntensity={0.04}
      />

      {inStatement ? (
        <CameraRig zoom={stmtZoom}>
          <Interactive.Div
            name="Performance Statement Card"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 20,
              opacity: stmtOpacity,
            }}
          >
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 20,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: "#178A5B",
                fontWeight: 500,
              }}
            >
              NATIVE MAC ENGINE · 10 STREAMS
            </div>
            <div
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 96,
                fontWeight: 500,
                letterSpacing: "-0.048em",
                color: "#101114",
                lineHeight: 1.04,
                textAlign: "center",
              }}
            >
              Up to 10 agents at once.
            </div>
            <div
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 44,
                fontWeight: 400,
                letterSpacing: "-0.025em",
                color: "#52525B",
              }}
            >
              4.5× faster to first visible reply.
            </div>
          </Interactive.Div>
        </CameraRig>
      ) : (
        <CameraRig zoom={proofZoom}>
          <Interactive.Div
            name="Before After Latency Proof"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 34,
              opacity: proofOpacity,
            }}
          >
            {/* Clean centered label telling viewer exactly what is racing */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 14,
                fontFamily: FONT_MONO,
                fontSize: 18,
                letterSpacing: "0.10em",
                textTransform: "uppercase",
                color: "#64646A",
              }}
            >
              <span>FIRST VISIBLE REPLY · 10 CONCURRENT AGENTS</span>
              <span style={{ color: "rgba(16,17,20,0.22)" }}>•</span>
              <span
                style={{
                  color: "#101114",
                  fontVariantNumeric: "tabular-nums",
                  minWidth: 82,
                }}
              >
                {Math.round(elapsedMs)} ms
              </span>
            </div>

            {/* Two symmetrical side-by-side live UI response cards */}
            <div style={{ display: "flex", gap: 36, alignItems: "stretch" }}>
              {/* LEFT: Before (v0.1.6 · 116 ms) */}
              <div
                style={{
                  width: 610,
                  padding: "36px 38px",
                  borderRadius: 28,
                  backgroundColor: "#FFFFFF",
                  border: "1px solid rgba(16, 17, 20, 0.09)",
                  boxShadow:
                    "0 2px 6px rgba(16, 17, 20, 0.04), 0 22px 50px -16px rgba(16, 17, 20, 0.09)",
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
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 16,
                        letterSpacing: "0.09em",
                        textTransform: "uppercase",
                        color: "#71717A",
                      }}
                    >
                      BEFORE · BASELINE
                    </span>
                    <span
                      style={{
                        fontFamily: FONT_DISPLAY,
                        fontSize: 30,
                        fontWeight: 500,
                        color: "#52525B",
                      }}
                    >
                      Gyro v0.1.6
                    </span>
                  </div>
                  <div
                    style={{
                      fontFamily: FONT_DISPLAY,
                      fontSize: 64,
                      fontWeight: 500,
                      letterSpacing: "-0.045em",
                      color: v016Done ? "#71717A" : "#A1A1AA",
                      fontVariantNumeric: "tabular-nums",
                      lineHeight: 1,
                    }}
                  >
                    {v016Ms}
                    <span style={{ fontSize: 30, marginLeft: 4 }}>ms</span>
                  </div>
                </div>

                {/* Latency bar */}
                <div
                  style={{
                    height: 12,
                    borderRadius: 999,
                    backgroundColor: "#EFEFF2",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${v016BarPct.toFixed(1)}%`,
                      height: "100%",
                      borderRadius: 999,
                      backgroundColor: "#A1A1AA",
                    }}
                  />
                </div>

                {/* Live Gyro reply box */}
                <div
                  style={{
                    minHeight: 132,
                    padding: "20px 22px",
                    borderRadius: 18,
                    backgroundColor: "#F7F7F8",
                    border: "1px solid rgba(16, 17, 20, 0.06)",
                    fontFamily: FONT_TEXT,
                    fontSize: 21,
                    lineHeight: 1.48,
                    color: v016Done ? "#52525B" : "#A1A1AA",
                  }}
                >
                  {local < 24
                    ? "Ready…"
                    : !v016Done
                      ? "Waiting for main thread…"
                      : REPLY_TEXT.slice(0, v016Chars)}
                </div>
              </div>

              {/* RIGHT: After (v0.2.0 · 26 ms) */}
              <div
                style={{
                  width: 610,
                  padding: "36px 38px",
                  borderRadius: 28,
                  backgroundColor: "#FFFFFF",
                  border: v020Done
                    ? "1.5px solid rgba(23, 138, 91, 0.48)"
                    : "1px solid rgba(16, 17, 20, 0.09)",
                  boxShadow: v020Done
                    ? "0 4px 12px rgba(16, 17, 20, 0.05), 0 34px 80px -18px rgba(23, 138, 91, 0.24), 0 18px 36px -14px rgba(16, 17, 20, 0.10)"
                    : "0 2px 6px rgba(16, 17, 20, 0.04), 0 22px 50px -16px rgba(16, 17, 20, 0.09)",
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
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 16,
                        letterSpacing: "0.09em",
                        textTransform: "uppercase",
                        color: "#178A5B",
                        fontWeight: 600,
                      }}
                    >
                      AFTER · NEW ENGINE
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <GyroMark size={24} color="#101114" />
                      <span
                        style={{
                          fontFamily: FONT_DISPLAY,
                          fontSize: 30,
                          fontWeight: 500,
                          color: "#101114",
                        }}
                      >
                        Gyro v0.2.0
                      </span>
                    </div>
                  </div>
                  <div
                    style={{
                      fontFamily: FONT_DISPLAY,
                      fontSize: 64,
                      fontWeight: 500,
                      letterSpacing: "-0.045em",
                      color: v020Done ? "#178A5B" : "#101114",
                      fontVariantNumeric: "tabular-nums",
                      lineHeight: 1,
                    }}
                  >
                    {v020Ms}
                    <span style={{ fontSize: 30, marginLeft: 4 }}>ms</span>
                  </div>
                </div>

                {/* Latency bar (stops crisply at 22.4% of the 116ms track = visual 4.5x proof!) */}
                <div
                  style={{
                    height: 12,
                    borderRadius: 999,
                    backgroundColor: "#EAF5EF",
                    overflow: "hidden",
                    position: "relative",
                  }}
                >
                  <div
                    style={{
                      width: `${v020BarPct.toFixed(1)}%`,
                      height: "100%",
                      borderRadius: 999,
                      background: "linear-gradient(90deg, #2056EE, #178A5B)",
                    }}
                  />
                </div>

                {/* Live Gyro reply box — streams immediately at 26 ms! */}
                <div
                  style={{
                    minHeight: 132,
                    padding: "20px 22px",
                    borderRadius: 18,
                    backgroundColor: v020Done ? "#F4FBF7" : "#F7F7F8",
                    border: v020Done
                      ? "1px solid rgba(23, 138, 91, 0.22)"
                      : "1px solid rgba(16, 17, 20, 0.06)",
                    fontFamily: FONT_TEXT,
                    fontSize: 21,
                    lineHeight: 1.48,
                    color: v020Done ? "#101114" : "#A1A1AA",
                  }}
                >
                  {local < 24
                    ? "Ready…"
                    : !v020Done
                      ? "Connecting…"
                      : (
                          <>
                            {REPLY_TEXT.slice(0, v020Chars)}
                            {v020Chars < REPLY_TEXT.length && (
                              <span
                                style={{
                                  display: "inline-block",
                                  width: 2.5,
                                  height: 20,
                                  backgroundColor: "#178A5B",
                                  marginLeft: 3,
                                  verticalAlign: "middle",
                                }}
                              />
                            )}
                          </>
                        )}
                </div>
              </div>
            </div>

            {/* Verified Apple Silicon summary bar underneath */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 28,
                padding: "16px 32px",
                borderRadius: 999,
                backgroundColor: "#FFFFFF",
                border: "1px solid rgba(16, 17, 20, 0.08)",
                boxShadow:
                  "0 2px 6px rgba(16, 17, 20, 0.04), 0 16px 36px -12px rgba(16, 17, 20, 0.08)",
                fontFamily: FONT_MONO,
                fontSize: 19,
                opacity: summaryReveal,
                translate: `0px ${((1 - summaryReveal) * 14).toFixed(1)}px`,
              }}
            >
              <span style={{ color: "#178A5B", fontWeight: 600 }}>
                116 ms → 26 ms (−77.6%)
              </span>
              <span style={{ color: "rgba(16,17,20,0.18)" }}>|</span>
              <span style={{ color: "#2056EE", fontWeight: 600 }}>
                −26.9% App CPU
              </span>
              <span style={{ color: "rgba(16,17,20,0.18)" }}>|</span>
              <span style={{ color: "#52525B" }}>Apple Silicon M1 · 10 streams</span>
            </div>
          </Interactive.Div>
        </CameraRig>
      )}
    </AbsoluteFill>
  );
};
